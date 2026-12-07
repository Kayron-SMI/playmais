import crypto from 'node:crypto';
import fs from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { one, query } from '../db';
import { audit } from '../lib/audit';
import { requireAuth, requireRole } from '../lib/auth';
import { badRequest, conflict, notFound } from '../lib/errors';
import { sendFile } from '../lib/sendFile';
import { cleanText, idParams, parse, requiredText } from '../lib/validate';
import { deviceHub } from '../services/deviceHub';
import { paths, removeQuietly } from '../services/media';

export default async function appReleaseRoutes(app: FastifyInstance) {
  app.addContentTypeParser('application/vnd.android.package-archive', (_req, _payload, done) => done(null));

  /** Download público do APK mais recente (para instalar nos TV Box pelo navegador/Downloader). */
  app.get('/apk', async (req, reply) => {
    if (!config.publicApkDownload) throw notFound();
    const r = await one<{ id: string; version_name: string; sha256: string }>(
      'SELECT id, version_name, sha256 FROM app_releases ORDER BY version_code DESC LIMIT 1',
    );
    if (!r) throw notFound('Nenhuma versão do app publicada ainda');
    return sendFile(req, reply, paths.apk(r.id), {
      contentType: 'application/vnd.android.package-archive',
      etag: r.sha256,
      downloadName: `playplus-${r.version_name}.apk`,
    });
  });

  app.register(async (admin) => {
    admin.addHook('preHandler', requireAuth());
    admin.addHook('preHandler', requireRole('admin'));

    admin.get('/api/app-releases', async () => {
      const releases = await query(
        `SELECT r.id, r.version_code AS "versionCode", r.version_name AS "versionName", r.notes,
                r.size_bytes AS "sizeBytes", r.sha256, r.created_at AS "createdAt", u.name AS "createdByName",
                (SELECT count(*)::int FROM devices d WHERE d.app_version_code = r.version_code) AS "deviceCount"
           FROM app_releases r LEFT JOIN users u ON u.id = r.created_by
          ORDER BY r.version_code DESC`,
      );
      const versions = await query(
        `SELECT app_version_code AS "versionCode", app_version_name AS "versionName", count(*)::int AS count
           FROM devices WHERE status = 'approved' GROUP BY 1, 2 ORDER BY 1 DESC NULLS LAST`,
      );
      return { releases, versions, publicDownload: config.publicApkDownload };
    });

    // Corpo = bytes do APK; metadados na query string.
    admin.post('/api/app-releases', async (req, reply) => {
      const q = parse(
        z.object({
          versionCode: z.coerce.number().int().positive().max(2_100_000_000),
          versionName: requiredText(40),
          notes: cleanText(1000).optional().default(''),
        }),
        req.query,
      );
      const ct = req.headers['content-type'] ?? '';
      if (!ct.startsWith('application/vnd.android.package-archive')) throw badRequest('Envie o arquivo .apk');
      if (await one('SELECT 1 FROM app_releases WHERE version_code = $1', [q.versionCode])) {
        throw conflict('Já existe uma versão com este versionCode');
      }

      const id = crypto.randomUUID();
      const file = paths.apk(id);
      const hash = crypto.createHash('sha256');
      let size = 0;
      let header = Buffer.alloc(0);
      const guard = new Transform({
        transform(chunk: Buffer, _e, cb) {
          size += chunk.length;
          if (size > config.upload.apkMaxBytes) return cb(badRequest('APK muito grande'));
          if (header.length < 4) header = Buffer.concat([header, chunk]).subarray(0, 4);
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(req.raw, guard, fs.createWriteStream(file));
        // Todo APK é um arquivo ZIP: assinatura "PK\x03\x04".
        if (!header.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw badRequest('O arquivo enviado não é um APK válido');
        if (size < 1024) throw badRequest('Arquivo muito pequeno');
      } catch (err) {
        await removeQuietly(file);
        throw err;
      }
      const sha256 = hash.digest('hex');
      await query(
        `INSERT INTO app_releases (id, version_code, version_name, notes, size_bytes, sha256, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, q.versionCode, q.versionName, q.notes, size, sha256, req.user!.id],
      );
      deviceHub.notifyAll();
      await audit(req, 'app_release.create', 'app_release', id, { versionCode: q.versionCode, versionName: q.versionName });
      reply.code(201);
      return { id, versionCode: q.versionCode, versionName: q.versionName, sha256, sizeBytes: size };
    });

    admin.delete('/api/app-releases/:id', async (req) => {
      const { id } = parse(idParams, req.params);
      const r = await one<{ version_code: number }>('DELETE FROM app_releases WHERE id = $1 RETURNING version_code', [id]);
      if (!r) throw notFound('Versão não encontrada');
      await removeQuietly(paths.apk(id));
      await audit(req, 'app_release.delete', 'app_release', id, { versionCode: r.version_code });
      return { ok: true };
    });
  });
}
