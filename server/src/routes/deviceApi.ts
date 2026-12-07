import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { one, query } from '../db';
import { authenticateDevice, requireDevice } from '../lib/auth';
import { pairingCode, randomToken, sha256Hex } from '../lib/crypto';
import { forbidden, HttpError, notFound } from '../lib/errors';
import { idParams, parse } from '../lib/validate';
import { deviceHub } from '../services/deviceHub';
import { paths } from '../services/media';
import { deviceCanAccessVideo, resolveDevicePlaylist } from '../services/playlistResolver';
import { sendFile } from '../lib/sendFile';

const s = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((v) => v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max))
    .nullish();
const n = (max = Number.MAX_SAFE_INTEGER) => z.number().finite().min(0).max(max).nullish();

const registerSchema = z.object({
  hardwareId: z.string().trim().min(8).max(128).regex(/^[A-Za-z0-9:_\-.]+$/),
  model: s(80),
  manufacturer: s(80),
  androidVersion: s(20),
  appVersionCode: z.number().int().min(0).max(1e9).nullish(),
  mac: s(40),
});

const heartbeatSchema = z.object({
  appVersionCode: z.number().int().min(0).max(1e9).nullish(),
  appVersionName: s(40),
  model: s(80),
  manufacturer: s(80),
  androidVersion: s(20),
  sdkInt: z.number().int().min(0).max(1000).nullish(),
  mac: s(40),
  localIp: s(64),
  ramTotal: n(),
  ramUsed: n(),
  cpuUsage: n(100),
  cpuSource: s(10),
  cpuTemp: z.number().finite().min(-50).max(200).nullish(),
  cpuCores: z.number().int().min(0).max(256).nullish(),
  storageTotal: n(),
  storageFree: n(),
  cacheBytes: n(),
  uptimeSec: n(),
  screen: s(20),
  network: s(20),
  playerState: s(20),
  currentVideoId: z.string().uuid().nullish(),
  syncedHash: s(64),
  syncProgress: z
    .object({ done: n(1e5), total: n(1e5), bytes: n(), totalBytes: n() })
    .nullish(),
  lastError: s(500),
  isDeviceOwner: z.boolean().nullish(),
  kioskActive: z.boolean().nullish(),
  commandAcks: z
    .array(z.object({ id: z.string().uuid(), ok: z.boolean(), message: s(300) }))
    .max(50)
    .nullish(),
});

async function uniquePairingCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = pairingCode();
    const exists = await one('SELECT 1 FROM devices WHERE pairing_code = $1', [code]);
    if (!exists) return code;
  }
  throw new Error('Não foi possível gerar código de pareamento');
}

export default async function deviceApiRoutes(app: FastifyInstance) {
  /**
   * Registro: o TV Box se apresenta e recebe um token + código de pareamento.
   * Fica "pendente" (sem acesso a conteúdo) até um administrador aprovar no painel.
   */
  app.post(
    '/api/device/register',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req) => {
      const b = parse(registerSchema, req.body);
      const token = randomToken(32);
      const tokenHash = sha256Hex(token);
      const code = await uniquePairingCode();

      const existing = await one<{ id: string }>('SELECT id FROM devices WHERE hardware_id = $1', [b.hardwareId]);
      let id: string;
      if (existing) {
        // Reinstalação / perda do token: volta a ficar pendente (exige nova aprovação),
        // mas preserva nome, grupo e playlist configurados.
        id = existing.id;
        await query(
          `UPDATE devices SET token_hash = $2, status = 'pending', pairing_code = $3, model = COALESCE($4, model),
                  manufacturer = COALESCE($5, manufacturer), android_version = COALESCE($6, android_version),
                  app_version_code = COALESCE($7, app_version_code), mac = COALESCE($8, mac), ip = $9,
                  last_seen_at = now(), updated_at = now()
            WHERE id = $1`,
          [id, tokenHash, code, b.model, b.manufacturer, b.androidVersion, b.appVersionCode, b.mac, req.ip],
        );
        deviceHub.disconnect(id);
      } else {
        const pending = await one<{ count: number }>(`SELECT count(*)::int AS count FROM devices WHERE status = 'pending'`);
        if (pending && pending.count >= config.device.maxPending) {
          throw new HttpError(429, 'Muitos dispositivos aguardando aprovação');
        }
        const name = [b.manufacturer, b.model].filter(Boolean).join(' ').slice(0, 60) || 'Novo dispositivo';
        const row = await one<{ id: string }>(
          `INSERT INTO devices (name, hardware_id, token_hash, status, pairing_code, model, manufacturer,
                                android_version, app_version_code, mac, ip, last_seen_at)
           VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7, $8, $9, $10, now()) RETURNING id`,
          [`${name} (${code})`, b.hardwareId, tokenHash, code, b.model, b.manufacturer, b.androidVersion, b.appVersionCode, b.mac, req.ip],
        );
        id = row!.id;
      }
      req.log.info({ deviceId: id }, 'dispositivo registrado (pendente)');
      return { deviceId: id, token, pairingCode: code, status: 'pending' };
    },
  );

  /** Heartbeat: envia telemetria, recebe a playlist efetiva, configurações e comandos. */
  app.post(
    '/api/device/heartbeat',
    {
      preHandler: requireDevice,
      logLevel: 'warn', // heartbeats são frequentes: não poluir o log
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (req) => (req.headers.authorization ?? req.ip).slice(-24),
        },
      },
    },
    async (req) => {
      const dev = req.device!;
      const b = parse(heartbeatSchema, req.body ?? {});

      await query(
        `UPDATE devices SET
            last_seen_at = now(), ip = $2,
            app_version_code = COALESCE($3, app_version_code), app_version_name = COALESCE($4, app_version_name),
            model = COALESCE($5, model), manufacturer = COALESCE($6, manufacturer),
            android_version = COALESCE($7, android_version), sdk_int = COALESCE($8, sdk_int),
            mac = COALESCE($9, mac), local_ip = $10, ram_total = $11, ram_used = $12, cpu_usage = $13,
            cpu_source = $14, cpu_temp = $15, cpu_cores = $16, storage_total = $17, storage_free = $18,
            cache_bytes = $19, uptime_sec = $20, screen = $21, network = $22, player_state = $23,
            current_video_id = (SELECT id FROM videos WHERE id = $24::uuid), synced_hash = $25,
            sync_progress = $26, last_error = $27, is_device_owner = COALESCE($28, is_device_owner),
            kiosk_active = $29
          WHERE id = $1`,
        [
          dev.id, req.ip, b.appVersionCode, b.appVersionName, b.model, b.manufacturer, b.androidVersion, b.sdkInt,
          b.mac || null, b.localIp, b.ramTotal, b.ramUsed, b.cpuUsage, b.cpuSource, b.cpuTemp, b.cpuCores,
          b.storageTotal, b.storageFree, b.cacheBytes, b.uptimeSec, b.screen, b.network, b.playerState,
          b.currentVideoId ?? null, b.syncedHash, b.syncProgress ? JSON.stringify(b.syncProgress) : null,
          b.lastError, b.isDeviceOwner, b.kioskActive ?? null,
        ],
      );

      for (const ack of b.commandAcks ?? []) {
        await query(
          `UPDATE device_commands SET status = $3, result = $4, done_at = now()
            WHERE id = $1 AND device_id = $2 AND status IN ('pending', 'sent')`,
          [ack.id, dev.id, ack.ok ? 'done' : 'failed', ack.message ?? null],
        );
      }

      const heartbeatSec = config.device.heartbeatSec;
      if (dev.status !== 'approved') {
        const d = await one<{ pairing_code: string }>('SELECT pairing_code FROM devices WHERE id = $1', [dev.id]);
        return { status: 'pending', pairingCode: d?.pairing_code ?? null, heartbeatSec: Math.min(heartbeatSec, 15) };
      }

      const settings = await one<{ name: string; volume: number; kiosk_enabled: boolean }>(
        'SELECT name, volume, kiosk_enabled FROM devices WHERE id = $1',
        [dev.id],
      );
      const playlist = await resolveDevicePlaylist(dev.id);

      // Comandos: expira os antigos e entrega os pendentes (reentrega os "enviados" sem confirmação após 2 min).
      await query(
        `UPDATE device_commands SET status = 'expired'
          WHERE device_id = $1 AND status IN ('pending', 'sent') AND created_at < now() - interval '15 minutes'`,
        [dev.id],
      );
      const commands = await query<{ id: string; type: string; payload: Record<string, unknown> }>(
        `UPDATE device_commands SET status = 'sent', sent_at = now()
          WHERE device_id = $1 AND (status = 'pending' OR (status = 'sent' AND sent_at < now() - interval '2 minutes'))
          RETURNING id, type, payload`,
        [dev.id],
      );

      const release = await one<{ version_code: number; version_name: string; sha256: string; size_bytes: number }>(
        `SELECT version_code, version_name, sha256, size_bytes FROM app_releases
          WHERE version_code > COALESCE($1, 2147483647) ORDER BY version_code DESC LIMIT 1`,
        [b.appVersionCode ?? null],
      );

      return {
        status: 'approved',
        name: settings?.name,
        heartbeatSec,
        settings: { volume: settings?.volume ?? 100, kiosk: settings?.kiosk_enabled ?? true },
        playlist,
        commands,
        appUpdate: release
          ? {
              versionCode: release.version_code,
              versionName: release.version_name,
              sha256: release.sha256,
              size: release.size_bytes,
              url: `/api/device/app/${release.version_code}`,
            }
          : null,
        serverTime: new Date().toISOString(),
      };
    },
  );

  /** Download do vídeo (com Range para retomar). Só vídeos da playlist do próprio aparelho. */
  app.get('/api/device/media/:id', { preHandler: requireDevice }, async (req, reply) => {
    const { id } = parse(idParams, req.params);
    if (req.device!.status !== 'approved') throw forbidden('Dispositivo não aprovado');
    if (!(await deviceCanAccessVideo(req.device!.id, id))) throw forbidden('Vídeo não pertence à playlist deste dispositivo');
    const v = await one<{ sha256: string }>(`SELECT sha256 FROM videos WHERE id = $1 AND status = 'ready'`, [id]);
    if (!v) throw notFound('Vídeo não encontrado');
    return sendFile(req, reply, paths.media(id), { contentType: 'video/mp4', etag: v.sha256 });
  });

  app.get('/api/device/app/:versionCode', { preHandler: requireDevice }, async (req, reply) => {
    const { versionCode } = parse(z.object({ versionCode: z.coerce.number().int().positive() }), req.params);
    if (req.device!.status !== 'approved') throw forbidden('Dispositivo não aprovado');
    const r = await one<{ id: string; sha256: string }>('SELECT id, sha256 FROM app_releases WHERE version_code = $1', [versionCode]);
    if (!r) throw notFound('Versão não encontrada');
    return sendFile(req, reply, paths.apk(r.id), { contentType: 'application/vnd.android.package-archive', etag: r.sha256 });
  });

  /** Canal em tempo real: o servidor "cutuca" o aparelho para sincronizar/executar comandos na hora. */
  app.get(
    '/api/device/ws',
    {
      websocket: true,
      preValidation: async (req) => {
        req.device = await authenticateDevice(req);
      },
    },
    (socket, req) => {
      const id = req.device!.id;
      deviceHub.add(id, socket);
      let alive = true;
      socket.on('pong', () => (alive = true));
      const ping = setInterval(() => {
        if (!alive) return socket.terminate();
        alive = false;
        socket.ping();
      }, 30_000);
      socket.on('message', () => {
        /* o aparelho não envia nada relevante por aqui */
      });
      socket.on('close', () => {
        clearInterval(ping);
        deviceHub.remove(id, socket);
      });
      socket.send(JSON.stringify({ type: 'hello' }));
    },
  );
}
