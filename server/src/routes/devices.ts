import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { onlineWindowSec } from '../config';
import { one, query } from '../db';
import { audit } from '../lib/audit';
import { requireAuth, requireRole } from '../lib/auth';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { idParams, parse, requiredText, uuid } from '../lib/validate';
import { assertCommandAllowed, commandBody, queueCommand } from '../services/commands';
import { deviceHub } from '../services/deviceHub';

const deviceSelect = () => `
  SELECT d.id, d.name, d.status, d.pairing_code AS "pairingCode", d.group_id AS "groupId", g.name AS "groupName",
         d.playlist_id AS "playlistId", p.name AS "playlistName",
         g.playlist_id AS "groupPlaylistId", gp.name AS "groupPlaylistName",
         d.volume, d.mac, d.ip, d.local_ip AS "localIp", d.model, d.manufacturer,
         d.android_version AS "androidVersion", d.sdk_int AS "sdkInt",
         d.app_version_code AS "appVersionCode", d.app_version_name AS "appVersionName",
         d.ram_total AS "ramTotal", d.ram_used AS "ramUsed", d.cpu_usage AS "cpuUsage", d.cpu_source AS "cpuSource",
         d.cpu_temp AS "cpuTemp", d.cpu_cores AS "cpuCores",
         d.storage_total AS "storageTotal", d.storage_free AS "storageFree", d.cache_bytes AS "cacheBytes",
         d.uptime_sec AS "uptimeSec", d.screen, d.network, d.player_state AS "playerState",
         d.current_video_id AS "currentVideoId", cv.title AS "currentVideoTitle",
         d.synced_hash AS "syncedHash", d.sync_progress AS "syncProgress", d.last_error AS "lastError",
         d.is_device_owner AS "isDeviceOwner", d.kiosk_enabled AS "kioskEnabled", d.kiosk_active AS "kioskActive",
         d.last_seen_at AS "lastSeenAt", d.created_at AS "createdAt",
         d.approved_at AS "approvedAt",
         (d.last_seen_at > now() - make_interval(secs => ${onlineWindowSec()})) AS online
    FROM devices d
    LEFT JOIN device_groups g ON g.id = d.group_id
    LEFT JOIN playlists p ON p.id = d.playlist_id
    LEFT JOIN playlists gp ON gp.id = g.playlist_id
    LEFT JOIN videos cv ON cv.id = d.current_video_id`;

function withLive<T extends { id: string }>(row: T) {
  return { ...row, realtime: deviceHub.isConnected(row.id) };
}

export default async function deviceRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());

  app.get('/api/devices', async () => {
    const rows = await query(`${deviceSelect()} ORDER BY d.status DESC, d.name`);
    return rows.map(withLive);
  });

  app.get('/api/devices/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const device = await one(`${deviceSelect()} WHERE d.id = $1`, [id]);
    if (!device) throw notFound('Dispositivo não encontrado');
    const commands = await query(
      `SELECT c.id, c.type, c.status, c.result, c.created_at AS "createdAt", c.done_at AS "doneAt", u.name AS "createdByName"
         FROM device_commands c LEFT JOIN users u ON u.id = c.created_by
        WHERE c.device_id = $1 ORDER BY c.created_at DESC LIMIT 20`,
      [id],
    );
    return { ...withLive(device), commands };
  });

  app.patch('/api/devices/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(
      z.object({
        name: requiredText(120).optional(),
        groupId: uuid.nullable().optional(),
        playlistId: uuid.nullable().optional(),
        volume: z.number().int().min(0).max(100).optional(),
        kioskEnabled: z.boolean().optional(),
      }),
      req.body,
    );
    if (body.kioskEnabled !== undefined && req.user!.role !== 'admin') {
      throw forbidden('Apenas administradores podem alterar o modo quiosque');
    }
    const row = await one(
      `UPDATE devices SET
          name = COALESCE($2, name),
          group_id = CASE WHEN $3 THEN $4::uuid ELSE group_id END,
          playlist_id = CASE WHEN $5 THEN $6::uuid ELSE playlist_id END,
          volume = COALESCE($7, volume),
          kiosk_enabled = COALESCE($8, kiosk_enabled),
          updated_at = now()
        WHERE id = $1 RETURNING id`,
      [
        id,
        body.name ?? null,
        body.groupId !== undefined,
        body.groupId ?? null,
        body.playlistId !== undefined,
        body.playlistId ?? null,
        body.volume ?? null,
        body.kioskEnabled ?? null,
      ],
    );
    if (!row) throw notFound('Dispositivo não encontrado');
    deviceHub.notify([id]);
    await audit(req, 'device.update', 'device', id, body);
    return withLive((await one(`${deviceSelect()} WHERE d.id = $1`, [id]))!);
  });

  const approveBody = z.object({
    name: requiredText(120).optional(),
    groupId: uuid.nullable().optional(),
    playlistId: uuid.nullable().optional(),
  });

  async function approve(id: string, b: z.infer<typeof approveBody>, userId: string) {
    await query(
      `UPDATE devices SET status = 'approved', pairing_code = NULL, approved_at = now(), approved_by = $2,
              name = COALESCE($3, name), group_id = COALESCE($4, group_id), playlist_id = COALESCE($5, playlist_id),
              updated_at = now()
        WHERE id = $1`,
      [id, userId, b.name ?? null, b.groupId ?? null, b.playlistId ?? null],
    );
    deviceHub.notify([id]);
  }

  app.post('/api/devices/:id/approve', { preHandler: requireRole('admin') }, async (req) => {
    const { id } = parse(idParams, req.params);
    const b = parse(approveBody, req.body ?? {});
    const d = await one<{ status: string }>('SELECT status FROM devices WHERE id = $1', [id]);
    if (!d) throw notFound('Dispositivo não encontrado');
    if (d.status === 'approved') throw badRequest('Dispositivo já aprovado');
    await approve(id, b, req.user!.id);
    await audit(req, 'device.approve', 'device', id, b);
    return withLive((await one(`${deviceSelect()} WHERE d.id = $1`, [id]))!);
  });

  /** Aprova digitando o código exibido na tela do TV Box. */
  app.post(
    '/api/devices/claim',
    { preHandler: requireRole('admin'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const b = parse(approveBody.extend({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/, 'código inválido') }), req.body);
      const d = await one<{ id: string }>(`SELECT id FROM devices WHERE pairing_code = $1 AND status = 'pending'`, [b.code]);
      if (!d) throw notFound('Nenhum dispositivo aguardando com este código');
      await approve(d.id, b, req.user!.id);
      await audit(req, 'device.approve', 'device', d.id, { name: b.name, via: 'code' });
      return withLive((await one(`${deviceSelect()} WHERE d.id = $1`, [d.id]))!);
    },
  );

  app.post('/api/devices/:id/commands', async (req) => {
    const { id } = parse(idParams, req.params);
    const b = parse(commandBody, req.body);
    assertCommandAllowed(b, req.user!.role, 'device');
    const d = await one('SELECT 1 FROM devices WHERE id = $1', [id]);
    if (!d) throw notFound('Dispositivo não encontrado');
    const [cmd] = await queueCommand([id], b, req.user!.id);
    await audit(req, 'device.command', 'device', id, { type: b.type });
    return cmd;
  });

  app.delete('/api/devices/:id', { preHandler: requireRole('admin') }, async (req) => {
    const { id } = parse(idParams, req.params);
    const row = await one<{ name: string }>('DELETE FROM devices WHERE id = $1 RETURNING name', [id]);
    if (!row) throw notFound('Dispositivo não encontrado');
    deviceHub.disconnect(id);
    await audit(req, 'device.delete', 'device', id, { name: row.name });
    return { ok: true };
  });
}
