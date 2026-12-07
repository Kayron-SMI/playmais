import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config, onlineWindowSec } from '../config';
import { one, query } from '../db';
import { requireAuth, requireRole } from '../lib/auth';
import { parse } from '../lib/validate';
import { deviceHub } from '../services/deviceHub';
import { mediaQueue } from '../services/media';

export default async function dashboardRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());

  app.get('/api/dashboard', async (req) => {
    const devices = await one(
      `SELECT count(*) FILTER (WHERE status = 'approved')::int AS total,
              count(*) FILTER (WHERE status = 'pending')::int AS pending,
              count(*) FILTER (WHERE status = 'approved' AND last_seen_at > now() - make_interval(secs => $1))::int AS online
         FROM devices`,
      [onlineWindowSec()],
    );
    const videos = await one(
      `SELECT count(*) FILTER (WHERE status = 'ready')::int AS ready,
              count(*) FILTER (WHERE status IN ('processing', 'uploading'))::int AS processing,
              count(*) FILTER (WHERE status = 'failed')::int AS failed,
              COALESCE(sum(size_bytes) FILTER (WHERE status = 'ready'), 0)::bigint AS bytes,
              COALESCE(sum(duration_sec) FILTER (WHERE status = 'ready'), 0)::float AS seconds
         FROM videos`,
    );
    const counts = await one(
      `SELECT (SELECT count(*)::int FROM playlists) AS playlists, (SELECT count(*)::int FROM device_groups) AS groups`,
    );
    const disk = await fs.promises
      .statfs(config.dataDir)
      .then((s) => ({ total: s.blocks * s.bsize, free: s.bavail * s.bsize }))
      .catch(() => null);
    const attention = await query(
      `SELECT d.id, d.name, d.last_seen_at AS "lastSeenAt", d.last_error AS "lastError",
              d.storage_free AS "storageFree", d.cpu_temp AS "cpuTemp", d.player_state AS "playerState",
              (d.last_seen_at > now() - make_interval(secs => $1)) AS online
         FROM devices d
        WHERE d.status = 'approved'
          AND (d.last_seen_at IS NULL OR d.last_seen_at <= now() - make_interval(secs => $1)
               OR d.last_error IS NOT NULL OR d.storage_free < 524288000 OR d.cpu_temp >= 80)
        ORDER BY d.last_seen_at DESC NULLS LAST LIMIT 10`,
      [onlineWindowSec()],
    );
    const recent =
      req.user!.role === 'admin'
        ? await query(
            `SELECT id, user_name AS "userName", action, entity, created_at AS "createdAt"
               FROM audit_logs ORDER BY created_at DESC LIMIT 8`,
          )
        : [];
    return {
      devices,
      videos,
      ...counts,
      disk,
      queue: mediaQueue.size,
      realtimeConnections: deviceHub.connectedCount(),
      attention,
      recent,
    };
  });

  app.get('/api/audit', { preHandler: requireRole('admin') }, async (req) => {
    const q = parse(
      z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }),
      req.query,
    );
    const rows = await query(
      `SELECT id, user_name AS "userName", action, entity, entity_id AS "entityId", details, ip, created_at AS "createdAt"
         FROM audit_logs ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [q.limit, q.offset],
    );
    const total = await one<{ count: number }>('SELECT count(*)::int AS count FROM audit_logs');
    return { rows, total: total?.count ?? 0 };
  });
}
