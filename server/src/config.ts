import path from 'node:path';

function str(name: string, def = ''): string {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}

function int(name: string, def: number, min = -Infinity, max = Infinity): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`Variável ${name} inválida: ${raw}`);
  return Math.min(max, Math.max(min, n));
}

function bool(name: string, def: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  return ['1', 'true', 'yes', 'on', 'sim'].includes(raw.toLowerCase());
}

const dataDir = path.resolve(str('DATA_DIR', path.resolve(process.cwd(), 'data')));

const transcodeMode = str('TRANSCODE_MODE', 'auto');
if (!['auto', 'always', 'never'].includes(transcodeMode)) {
  throw new Error('TRANSCODE_MODE deve ser auto, always ou never');
}

const preset = str('VIDEO_PRESET', 'medium');
if (!['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower'].includes(preset)) {
  throw new Error('VIDEO_PRESET inválido');
}

export const config = {
  env: str('NODE_ENV', 'development'),
  port: int('PORT', 8080, 1, 65535),
  host: str('HOST', '0.0.0.0'),
  logLevel: str('LOG_LEVEL', 'info'),
  databaseUrl: str('DATABASE_URL', 'postgres://playplus:playplus@localhost:5432/playplus'),
  dataDir,
  dirs: {
    uploads: path.join(dataDir, 'uploads'),
    media: path.join(dataDir, 'media'),
    thumbs: path.join(dataDir, 'thumbs'),
    apk: path.join(dataDir, 'apk'),
  },
  webDir: path.resolve(str('WEB_DIR', path.resolve(__dirname, '../public'))),
  cookieSecure: bool('COOKIE_SECURE', false),
  trustProxy: bool('TRUST_PROXY', false),
  allowedOrigins: str('ALLOWED_ORIGINS')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean),
  session: {
    cookieName: 'pp_session',
    idleHours: int('SESSION_IDLE_HOURS', 12, 1, 24 * 7),
    maxDays: int('SESSION_MAX_DAYS', 7, 1, 90),
  },
  upload: {
    maxBytes: int('UPLOAD_MAX_MB', 4096, 1, 1024 * 100) * 1024 * 1024,
    chunkBytes: 8 * 1024 * 1024,
    maxChunkBytes: 32 * 1024 * 1024,
    apkMaxBytes: 300 * 1024 * 1024,
  },
  video: {
    transcodeMode: transcodeMode as 'auto' | 'always' | 'never',
    maxLongSide: int('VIDEO_MAX_LONG_SIDE', 1920, 640, 3840),
    crf: int('VIDEO_CRF', 20, 14, 30),
    preset,
    concurrency: int('VIDEO_CONCURRENCY', 1, 1, 8),
    ffmpegThreads: int('FFMPEG_THREADS', 0, 0, 64),
  },
  device: {
    heartbeatSec: int('DEVICE_HEARTBEAT_SEC', 30, 10, 600),
    maxPending: int('DEVICE_MAX_PENDING', 200, 10, 10000),
  },
  publicApkDownload: bool('PUBLIC_APK_DOWNLOAD', true),
  initialAdmin: {
    name: str('INITIAL_ADMIN_NAME', 'Administrador'),
    email: str('INITIAL_ADMIN_EMAIL'),
    password: str('INITIAL_ADMIN_PASSWORD'),
  },
};

/** Considera o dispositivo online se o último contato foi dentro desta janela. */
export const onlineWindowSec = () => Math.max(75, config.device.heartbeatSec * 2 + 15);
