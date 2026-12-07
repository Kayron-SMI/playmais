import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { one, query } from '../db';
import { audit } from '../lib/audit';
import { requireAuth } from '../lib/auth';
import { badRequest, conflict, notFound } from '../lib/errors';
import { sendFile } from '../lib/sendFile';
import { idParams, parse, requiredText } from '../lib/validate';
import { deviceHub } from '../services/deviceHub';
import { mediaQueue, paths, removeQuietly } from '../services/media';

const ALLOWED_EXT = new Set([
  '.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.mts', '.m2ts', '.3gp',
]);

const SELECT_VIDEO = `
  SELECT v.id, v.title, v.original_name AS "originalName", v.status, v.error,
         v.processing_progress AS "processingProgress", v.upload_size AS "uploadSize",
         v.upload_received AS "uploadReceived", v.size_bytes AS "sizeBytes", v.duration_sec AS "durationSec",
         v.width, v.height, v.video_codec AS "videoCodec", v.transcoded, v.has_thumbnail AS "hasThumbnail",
         v.created_at AS "createdAt", v.updated_at AS "updatedAt", u.name AS "createdByName",
         (SELECT count(DISTINCT pi.playlist_id)::int FROM playlist_items pi WHERE pi.video_id = v.id) AS "playlistCount"
    FROM videos v LEFT JOIN users u ON u.id = v.created_by`;

// Evita duas requisições escrevendo no mesmo upload ao mesmo tempo.
const writing = new Set<string>();

export default async function videoRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());

  // Corpo binário dos pedaços do upload: o stream é consumido diretamente na rota.
  app.addContentTypeParser('application/octet-stream', (_req, _payload, done) => done(null));

  app.get('/api/videos', async () => query(`${SELECT_VIDEO} ORDER BY v.created_at DESC`));

  app.get('/api/videos/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const video = await one(`${SELECT_VIDEO} WHERE v.id = $1`, [id]);
    if (!video) throw notFound('Vídeo não encontrado');
    const playlists = await query(
      `SELECT DISTINCT p.id, p.name FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id
        WHERE pi.video_id = $1 ORDER BY p.name`,
      [id],
    );
    return { ...video, playlists };
  });

  // 1) inicia o upload
  app.post('/api/videos/uploads', async (req, reply) => {
    const body = parse(
      z.object({
        title: requiredText(200),
        fileName: requiredText(255),
        size: z.number().int().positive().max(config.upload.maxBytes, `arquivo maior que ${config.upload.maxBytes / 1024 / 1024} MB`),
      }),
      req.body,
    );
    const ext = path.extname(body.fileName).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) throw badRequest(`Formato ${ext || 'desconhecido'} não suportado`);

    const free = await fs.promises.statfs(config.dataDir).then((s) => s.bavail * s.bsize).catch(() => Infinity);
    // precisa de espaço para o original + versão otimizada + margem
    if (free < body.size * 2.2 + 512 * 1024 * 1024) throw badRequest('Espaço em disco insuficiente no servidor');

    const row = await one<{ id: string }>(
      `INSERT INTO videos (title, original_name, status, upload_size, created_by)
       VALUES ($1, $2, 'uploading', $3, $4) RETURNING id`,
      [body.title, body.fileName, body.size, req.user!.id],
    );
    await fs.promises.writeFile(paths.upload(row!.id), Buffer.alloc(0));
    reply.code(201);
    return { id: row!.id, chunkSize: config.upload.chunkBytes, received: 0 };
  });

  // 2) consulta o estado (para retomar)
  app.get('/api/videos/uploads/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const v = await one<{ status: string; upload_received: number; upload_size: number }>(
      'SELECT status, upload_received, upload_size FROM videos WHERE id = $1',
      [id],
    );
    if (!v) throw notFound('Upload não encontrado');
    return { status: v.status, received: v.upload_received, size: v.upload_size, chunkSize: config.upload.chunkBytes };
  });

  // 3) envia um pedaço
  app.put('/api/videos/uploads/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const offset = Number(req.headers['upload-offset']);
    if (!Number.isSafeInteger(offset) || offset < 0) throw badRequest('Cabeçalho Upload-Offset inválido');
    if (writing.has(id)) throw conflict('Este upload já está recebendo dados', 'UPLOAD_BUSY');

    const v = await one<{ status: string; upload_size: number }>('SELECT status, upload_size FROM videos WHERE id = $1', [id]);
    if (!v) throw notFound('Upload não encontrado');
    if (v.status !== 'uploading') throw conflict('Este upload já foi finalizado');

    const file = paths.upload(id);
    writing.add(id);
    try {
      const current = await fs.promises.stat(file).then((s) => s.size).catch(() => 0);
      if (current !== offset) {
        throw conflict(`Posição divergente: o servidor tem ${current} bytes`, 'OFFSET_MISMATCH');
      }
      const limit = Math.min(config.upload.maxChunkBytes, v.upload_size - offset);
      let count = 0;
      const guard = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          count += chunk.length;
          if (count > limit) cb(badRequest('Pedaço maior que o permitido'));
          else cb(null, chunk);
        },
      });
      try {
        await pipeline(req.raw, guard, fs.createWriteStream(file, { flags: 'a' }));
      } finally {
        // O tamanho real em disco é a fonte da verdade (permite retomar após falhas).
        const size = await fs.promises.stat(file).then((s) => s.size).catch(() => 0);
        await query('UPDATE videos SET upload_received = $2, updated_at = now() WHERE id = $1', [id, size]);
      }
      const size = await fs.promises.stat(file).then((s) => s.size);
      return { received: size };
    } finally {
      writing.delete(id);
    }
  });

  // 4) finaliza e manda para processamento
  app.post('/api/videos/uploads/:id/complete', async (req) => {
    const { id } = parse(idParams, req.params);
    const v = await one<{ status: string; upload_size: number; title: string }>(
      'SELECT status, upload_size, title FROM videos WHERE id = $1',
      [id],
    );
    if (!v) throw notFound('Upload não encontrado');
    if (v.status !== 'uploading') throw conflict('Este upload já foi finalizado');
    const size = await fs.promises.stat(paths.upload(id)).then((s) => s.size).catch(() => -1);
    if (size !== v.upload_size) throw badRequest(`Upload incompleto (${size} de ${v.upload_size} bytes)`);
    await query(`UPDATE videos SET status = 'processing', updated_at = now() WHERE id = $1`, [id]);
    mediaQueue.enqueue(id);
    await audit(req, 'video.upload', 'video', id, { title: v.title, size });
    return { ok: true };
  });

  app.patch('/api/videos/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(z.object({ title: requiredText(200) }), req.body);
    const rows = await query('UPDATE videos SET title = $2, updated_at = now() WHERE id = $1 RETURNING id', [id, body.title]);
    if (!rows.length) throw notFound('Vídeo não encontrado');
    await audit(req, 'video.update', 'video', id, body);
    return one(`${SELECT_VIDEO} WHERE v.id = $1`, [id]);
  });

  app.post('/api/videos/:id/retry', async (req) => {
    const { id } = parse(idParams, req.params);
    const v = await one<{ status: string }>('SELECT status FROM videos WHERE id = $1', [id]);
    if (!v) throw notFound('Vídeo não encontrado');
    if (v.status !== 'failed') throw badRequest('Só é possível reprocessar vídeos com falha');
    const exists = await fs.promises.stat(paths.upload(id)).then(() => true).catch(() => false);
    if (!exists) throw badRequest('O arquivo original não está mais disponível. Envie o vídeo novamente.');
    await query(`UPDATE videos SET status = 'processing', error = NULL, processing_progress = 0 WHERE id = $1`, [id]);
    mediaQueue.enqueue(id);
    return { ok: true };
  });

  app.delete('/api/videos/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    if (writing.has(id)) throw conflict('Upload em andamento; tente novamente em instantes');
    const v = await one<{ title: string; status: string }>('SELECT title, status FROM videos WHERE id = $1', [id]);
    if (!v) throw notFound('Vídeo não encontrado');
    if (v.status === 'processing') throw conflict('Aguarde o fim do processamento para excluir');
    const affected = await query<{ id: string }>(
      `SELECT DISTINCT d.id FROM devices d LEFT JOIN device_groups g ON g.id = d.group_id
         JOIN playlist_items pi ON pi.playlist_id = COALESCE(d.playlist_id, g.playlist_id)
        WHERE pi.video_id = $1`,
      [id],
    );
    await query('DELETE FROM videos WHERE id = $1', [id]);
    await removeQuietly(paths.upload(id), paths.media(id), paths.mediaTmp(id), paths.thumb(id));
    deviceHub.notify(affected.map((r) => r.id));
    await audit(req, 'video.delete', 'video', id, { title: v.title });
    return { ok: true };
  });

  app.get('/api/videos/:id/file', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const v = await one<{ sha256: string }>(`SELECT sha256 FROM videos WHERE id = $1 AND status = 'ready'`, [id]);
    if (!v) throw notFound('Vídeo não encontrado');
    return sendFile(req, reply, paths.media(id), { contentType: 'video/mp4', etag: v.sha256 });
  });

  app.get('/api/videos/:id/thumbnail', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const v = await one<{ has_thumbnail: boolean; updated_at: Date }>(
      'SELECT has_thumbnail, updated_at FROM videos WHERE id = $1',
      [id],
    );
    if (!v?.has_thumbnail) throw notFound('Miniatura indisponível');
    return sendFile(req, reply, paths.thumb(id), {
      contentType: 'image/jpeg',
      etag: `${id}-${v.updated_at.getTime()}`,
      cacheControl: 'private, max-age=86400',
    });
  });
}
