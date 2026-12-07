import fs from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { notFound } from './errors';

/**
 * Envia um arquivo com suporte a HTTP Range (necessário para retomar downloads
 * nos TV Box e para o player do navegador avançar no vídeo).
 */
export async function sendFile(
  req: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
  opts: { contentType: string; etag?: string; downloadName?: string; cacheControl?: string },
) {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw notFound('Arquivo não encontrado');
  }
  if (!stat.isFile()) throw notFound('Arquivo não encontrado');

  const size = stat.size;
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Content-Type', opts.contentType);
  reply.header('Cache-Control', opts.cacheControl ?? 'private, no-cache');
  reply.header('X-Content-Type-Options', 'nosniff');
  if (opts.etag) reply.header('ETag', `"${opts.etag}"`);
  if (opts.downloadName) {
    reply.header('Content-Disposition', `attachment; filename="${opts.downloadName.replace(/[^\w.\-]/g, '_')}"`);
  }

  if (opts.etag && req.headers['if-none-match'] === `"${opts.etag}"` && !req.headers.range) {
    return reply.code(304).send();
  }

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      reply.header('Content-Range', `bytes */${size}`);
      return reply.code(416).send();
    }
    let start: number;
    let end: number;
    if (m[1] === '') {
      // sufixo: últimos N bytes
      const suffix = Number(m[2]);
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      reply.header('Content-Range', `bytes */${size}`);
      return reply.code(416).send();
    }
    reply.code(206);
    reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
    reply.header('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return reply.send();
    return reply.send(fs.createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 }));
  }

  reply.header('Content-Length', String(size));
  if (req.method === 'HEAD') return reply.send();
  return reply.send(fs.createReadStream(filePath, { highWaterMark: 256 * 1024 }));
}
