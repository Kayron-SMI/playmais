import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, query, tx } from '../db';
import { audit } from '../lib/audit';
import { requireAuth } from '../lib/auth';
import { badRequest, notFound } from '../lib/errors';
import { cleanText, idParams, parse, requiredText, uuid } from '../lib/validate';
import { deviceHub, notifyPlaylistDevices } from '../services/deviceHub';

const playlistBody = z.object({
  name: requiredText(120),
  description: cleanText(500).optional().default(''),
  items: z.array(uuid).max(500, 'máximo de 500 itens por playlist'),
});

const SELECT_PLAYLIST = `
  SELECT p.id, p.name, p.description, p.created_at AS "createdAt", p.updated_at AS "updatedAt",
         (SELECT count(*)::int FROM playlist_items pi WHERE pi.playlist_id = p.id) AS "itemCount",
         (SELECT COALESCE(sum(v.duration_sec), 0)::float FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
           WHERE pi.playlist_id = p.id) AS "totalDuration",
         (SELECT COALESCE(sum(v.size_bytes), 0)::bigint FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
           WHERE pi.playlist_id = p.id) AS "totalBytes",
         (SELECT count(*)::int FROM device_groups g WHERE g.playlist_id = p.id) AS "groupCount",
         (SELECT count(*)::int FROM devices d WHERE d.playlist_id = p.id) AS "deviceCount",
         (SELECT pi.video_id FROM playlist_items pi WHERE pi.playlist_id = p.id ORDER BY pi.position LIMIT 1) AS "coverVideoId"
    FROM playlists p`;

async function validateVideos(ids: string[]) {
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  const rows = await query<{ id: string }>(`SELECT id FROM videos WHERE id = ANY($1::uuid[]) AND status = 'ready'`, [unique]);
  if (rows.length !== unique.length) throw badRequest('A playlist contém vídeos inexistentes ou ainda não processados');
}

async function writeItems(client: any, playlistId: string, items: string[]) {
  await client.query('DELETE FROM playlist_items WHERE playlist_id = $1', [playlistId]);
  if (!items.length) return;
  await client.query(
    `INSERT INTO playlist_items (playlist_id, video_id, position)
     SELECT $1, vid, ord::int FROM unnest($2::uuid[]) WITH ORDINALITY AS t(vid, ord)`,
    [playlistId, items],
  );
}

export default async function playlistRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());

  app.get('/api/playlists', async () => query(`${SELECT_PLAYLIST} ORDER BY p.name`));

  app.get('/api/playlists/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const playlist = await one(`${SELECT_PLAYLIST} WHERE p.id = $1`, [id]);
    if (!playlist) throw notFound('Playlist não encontrada');
    const items = await query(
      `SELECT pi.id, pi.position, v.id AS "videoId", v.title, v.status, v.duration_sec AS "durationSec",
              v.width, v.height, v.size_bytes AS "sizeBytes", v.has_thumbnail AS "hasThumbnail"
         FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
        WHERE pi.playlist_id = $1 ORDER BY pi.position, pi.created_at`,
      [id],
    );
    const groups = await query('SELECT id, name FROM device_groups WHERE playlist_id = $1 ORDER BY name', [id]);
    const devices = await query('SELECT id, name FROM devices WHERE playlist_id = $1 ORDER BY name', [id]);
    return { ...playlist, items, groups, devices };
  });

  app.post('/api/playlists', async (req, reply) => {
    const body = parse(playlistBody, req.body);
    await validateVideos(body.items);
    const id = await tx(async (c) => {
      const row = await one<{ id: string }>(
        'INSERT INTO playlists (name, description, created_by) VALUES ($1, $2, $3) RETURNING id',
        [body.name, body.description, req.user!.id],
        c,
      );
      await writeItems(c, row!.id, body.items);
      return row!.id;
    });
    await audit(req, 'playlist.create', 'playlist', id, { name: body.name, items: body.items.length });
    reply.code(201);
    return one(`${SELECT_PLAYLIST} WHERE p.id = $1`, [id]);
  });

  app.put('/api/playlists/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(playlistBody, req.body);
    await validateVideos(body.items);
    await tx(async (c) => {
      const row = await one(
        'UPDATE playlists SET name = $2, description = $3, updated_at = now() WHERE id = $1 RETURNING id',
        [id, body.name, body.description],
        c,
      );
      if (!row) throw notFound('Playlist não encontrada');
      await writeItems(c, id, body.items);
    });
    await notifyPlaylistDevices(id);
    await audit(req, 'playlist.update', 'playlist', id, { name: body.name, items: body.items.length });
    return one(`${SELECT_PLAYLIST} WHERE p.id = $1`, [id]);
  });

  app.post('/api/playlists/:id/duplicate', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const newId = await tx(async (c) => {
      const src = await one<{ name: string; description: string }>('SELECT name, description FROM playlists WHERE id = $1', [id], c);
      if (!src) throw notFound('Playlist não encontrada');
      const row = await one<{ id: string }>(
        'INSERT INTO playlists (name, description, created_by) VALUES ($1, $2, $3) RETURNING id',
        [`${src.name} (cópia)`.slice(0, 120), src.description, req.user!.id],
        c,
      );
      await c.query(
        `INSERT INTO playlist_items (playlist_id, video_id, position)
         SELECT $2, video_id, position FROM playlist_items WHERE playlist_id = $1`,
        [id, row!.id],
      );
      return row!.id;
    });
    await audit(req, 'playlist.duplicate', 'playlist', newId, { from: id });
    reply.code(201);
    return one(`${SELECT_PLAYLIST} WHERE p.id = $1`, [newId]);
  });

  /** "Colocar em play": define esta playlist para grupos e/ou dispositivos. */
  app.post('/api/playlists/:id/assign', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(
      z.object({ groupIds: z.array(uuid).max(1000).default([]), deviceIds: z.array(uuid).max(5000).default([]) }),
      req.body,
    );
    const exists = await one('SELECT 1 FROM playlists WHERE id = $1', [id]);
    if (!exists) throw notFound('Playlist não encontrada');
    await tx(async (c) => {
      if (body.groupIds.length) {
        await c.query('UPDATE device_groups SET playlist_id = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [id, body.groupIds]);
      }
      if (body.deviceIds.length) {
        await c.query('UPDATE devices SET playlist_id = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [id, body.deviceIds]);
      }
    });
    const affected = await query<{ id: string }>(
      'SELECT id FROM devices WHERE id = ANY($1::uuid[]) OR group_id = ANY($2::uuid[])',
      [body.deviceIds, body.groupIds],
    );
    deviceHub.notify(affected.map((r) => r.id));
    await audit(req, 'playlist.assign', 'playlist', id, body);
    return { ok: true, affectedDevices: affected.length };
  });

  app.delete('/api/playlists/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const affected = await query<{ id: string }>(
      `SELECT d.id FROM devices d LEFT JOIN device_groups g ON g.id = d.group_id
        WHERE d.playlist_id = $1 OR g.playlist_id = $1`,
      [id],
    );
    const row = await one<{ name: string }>('DELETE FROM playlists WHERE id = $1 RETURNING name', [id]);
    if (!row) throw notFound('Playlist não encontrada');
    deviceHub.notify(affected.map((r) => r.id));
    await audit(req, 'playlist.delete', 'playlist', id, { name: row.name });
    return { ok: true };
  });
}
