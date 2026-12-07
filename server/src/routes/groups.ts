import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, query, tx } from '../db';
import { audit } from '../lib/audit';
import { requireAuth } from '../lib/auth';
import { onlineWindowSec } from '../config';
import { badRequest, conflict, notFound } from '../lib/errors';
import { cleanText, idParams, parse, requiredText, uuid } from '../lib/validate';
import { assertCommandAllowed, commandBody, queueCommand } from '../services/commands';
import { deviceHub, notifyGroupDevices } from '../services/deviceHub';

const SELECT_GROUP = `
  SELECT g.id, g.name, g.description, g.playlist_id AS "playlistId", p.name AS "playlistName",
         g.created_at AS "createdAt", g.updated_at AS "updatedAt",
         (SELECT count(*)::int FROM devices d WHERE d.group_id = g.id) AS "deviceCount",
         COALESCE((SELECT json_agg(json_build_object('id', d.id, 'name', d.name, 'lastSeenAt', d.last_seen_at,
                                                    'status', d.status) ORDER BY d.name)
                     FROM devices d WHERE d.group_id = g.id), '[]'::json) AS devices
    FROM device_groups g LEFT JOIN playlists p ON p.id = g.playlist_id`;

export default async function groupRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());

  app.get('/api/groups', async () => query(`${SELECT_GROUP} ORDER BY g.name`));

  app.get('/api/groups/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const g = await one(`${SELECT_GROUP} WHERE g.id = $1`, [id]);
    if (!g) throw notFound('Grupo não encontrado');
    return g;
  });

  const body = z.object({
    name: requiredText(120),
    description: cleanText(500).optional().default(''),
    playlistId: uuid.nullable().optional(),
    deviceIds: z.array(uuid).max(5000).optional(),
  });

  async function assertUniqueName(name: string, exceptId?: string) {
    const dup = await one('SELECT 1 FROM device_groups WHERE lower(name) = lower($1) AND id <> COALESCE($2::uuid, gen_random_uuid())', [
      name,
      exceptId ?? null,
    ]);
    if (dup) throw conflict('Já existe um grupo com este nome');
  }

  app.post('/api/groups', async (req, reply) => {
    const b = parse(body, req.body);
    await assertUniqueName(b.name);
    const id = await tx(async (c) => {
      const row = await one<{ id: string }>(
        'INSERT INTO device_groups (name, description, playlist_id) VALUES ($1, $2, $3) RETURNING id',
        [b.name, b.description, b.playlistId ?? null],
        c,
      );
      if (b.deviceIds?.length) {
        await c.query('UPDATE devices SET group_id = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [row!.id, b.deviceIds]);
      }
      return row!.id;
    });
    await notifyGroupDevices(id);
    await audit(req, 'group.create', 'group', id, { name: b.name });
    reply.code(201);
    return one(`${SELECT_GROUP} WHERE g.id = $1`, [id]);
  });

  app.patch('/api/groups/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const b = parse(body.partial(), req.body);
    if (b.name) await assertUniqueName(b.name, id);
    const previousMembers = await query<{ id: string }>('SELECT id FROM devices WHERE group_id = $1', [id]);
    await tx(async (c) => {
      const row = await one(
        `UPDATE device_groups SET
            name = COALESCE($2, name),
            description = COALESCE($3, description),
            playlist_id = CASE WHEN $4 THEN $5::uuid ELSE playlist_id END,
            updated_at = now()
          WHERE id = $1 RETURNING id`,
        [id, b.name ?? null, b.description ?? null, b.playlistId !== undefined, b.playlistId ?? null],
        c,
      );
      if (!row) throw notFound('Grupo não encontrado');
      if (b.deviceIds) {
        await c.query('UPDATE devices SET group_id = NULL, updated_at = now() WHERE group_id = $1 AND NOT (id = ANY($2::uuid[]))', [
          id,
          b.deviceIds,
        ]);
        await c.query('UPDATE devices SET group_id = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [id, b.deviceIds]);
      }
    });
    deviceHub.notify(previousMembers.map((r) => r.id));
    await notifyGroupDevices(id);
    await audit(req, 'group.update', 'group', id, b);
    return one(`${SELECT_GROUP} WHERE g.id = $1`, [id]);
  });

  /** Mesmo comando para todos os aparelhos aprovados do grupo (os offline executam quando voltarem). */
  app.post('/api/groups/:id/commands', async (req) => {
    const { id } = parse(idParams, req.params);
    const b = parse(commandBody, req.body);
    assertCommandAllowed(b, req.user!.role, 'group');
    const g = await one('SELECT 1 FROM device_groups WHERE id = $1', [id]);
    if (!g) throw notFound('Grupo não encontrado');
    const devices = await query<{ id: string; online: boolean }>(
      `SELECT id, (last_seen_at > now() - make_interval(secs => $2)) AS online
         FROM devices WHERE group_id = $1 AND status = 'approved'`,
      [id, onlineWindowSec()],
    );
    if (!devices.length) throw badRequest('O grupo não tem aparelhos aprovados');
    await queueCommand(
      devices.map((d) => d.id),
      b,
      req.user!.id,
    );
    await audit(req, 'group.command', 'group', id, { type: b.type, devices: devices.length });
    return { sent: devices.length, online: devices.filter((d) => d.online).length };
  });

  app.delete('/api/groups/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const members = await query<{ id: string }>('SELECT id FROM devices WHERE group_id = $1', [id]);
    const row = await one<{ name: string }>('DELETE FROM device_groups WHERE id = $1 RETURNING name', [id]);
    if (!row) throw notFound('Grupo não encontrado');
    deviceHub.notify(members.map((r) => r.id));
    await audit(req, 'group.delete', 'group', id, { name: row.name });
    return { ok: true };
  });
}
