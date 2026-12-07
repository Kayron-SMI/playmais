import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { query } from '../db';

export const paths = {
  upload: (id: string) => path.join(config.dirs.uploads, `${id}.part`),
  media: (id: string) => path.join(config.dirs.media, `${id}.mp4`),
  mediaTmp: (id: string) => path.join(config.dirs.media, `${id}.tmp.mp4`),
  thumb: (id: string) => path.join(config.dirs.thumbs, `${id}.jpg`),
  apk: (id: string) => path.join(config.dirs.apk, `${id}.apk`),
};

export async function ensureDataDirs() {
  for (const dir of Object.values(config.dirs)) await fs.promises.mkdir(dir, { recursive: true });
}

export async function removeQuietly(...files: string[]) {
  await Promise.all(files.map((f) => fs.promises.rm(f, { force: true }).catch(() => undefined)));
}

// ---------------------------------------------------------------- ffprobe

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
  tags?: { rotate?: string };
}
interface ProbeResult {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string };
}

function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; onStdoutLine?: (line: string) => void },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let buf = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} excedeu o tempo limite`));
    }, opts.timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString();
      if (opts.onStdoutLine) {
        buf += s;
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          opts.onStdoutLine(buf.slice(0, idx).trim());
          buf = buf.slice(idx + 1);
        }
      } else if (stdout.length < 5_000_000) {
        stdout += s;
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-8000); // guarda só o final
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} terminou com código ${code}: ${stderr.split('\n').slice(-4).join(' ').trim()}`));
    });
  });
}

async function ffprobe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { timeoutMs: 120_000 },
  );
  return JSON.parse(stdout) as ProbeResult;
}

function parseFps(rate?: string): number {
  if (!rate) return 0;
  const [a, b] = rate.split('/').map(Number);
  if (!b) return a || 0;
  return a / b;
}

function rotationOf(v: ProbeStream): number {
  const fromSide = v.side_data_list?.find((s) => typeof s.rotation === 'number')?.rotation;
  const fromTag = v.tags?.rotate ? Number(v.tags.rotate) : 0;
  return Math.abs(fromSide ?? fromTag ?? 0) % 360;
}

interface Analysis {
  video: ProbeStream;
  audio?: ProbeStream;
  duration: number;
  displayWidth: number;
  displayHeight: number;
  needsTranscode: boolean;
  reason: string;
}

function analyze(probe: ProbeResult): Analysis {
  const video = probe.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video || !video.width || !video.height) throw new Error('O arquivo não contém uma faixa de vídeo válida');
  const audio = probe.streams?.find((s) => s.codec_type === 'audio');
  const duration = Number(probe.format?.duration ?? 0);
  if (!Number.isFinite(duration) || duration <= 0.2) throw new Error('Não foi possível determinar a duração do vídeo');
  if (duration > 6 * 3600) throw new Error('Vídeo muito longo (máximo de 6 horas)');

  const rotation = rotationOf(video);
  const rotated = rotation % 180 === 90;
  const displayWidth = rotated ? video.height : video.width;
  const displayHeight = rotated ? video.width : video.height;
  const longSide = Math.max(displayWidth, displayHeight);
  const fps = parseFps(video.avg_frame_rate) || parseFps(video.r_frame_rate);
  const profile = (video.profile ?? '').toLowerCase();

  const reasons: string[] = [];
  if (video.codec_name !== 'h264') reasons.push(`codec ${video.codec_name}`);
  if (!['yuv420p', 'yuvj420p'].includes(video.pix_fmt ?? '')) reasons.push(`pixel ${video.pix_fmt}`);
  if (/10|4:2:2|4:4:4/.test(profile)) reasons.push(`perfil ${video.profile}`);
  if (longSide > config.video.maxLongSide) reasons.push(`resolução ${displayWidth}x${displayHeight}`);
  if (fps > 61) reasons.push(`${fps.toFixed(0)} fps`);
  // Vídeos gravados "de lado" no celular: aplica a rotação de vez, pois nem todo TV Box respeita o metadado.
  if (rotation !== 0) reasons.push(`rotação ${rotation}°`);
  if (audio && audio.codec_name !== 'aac') reasons.push(`áudio ${audio.codec_name}`);

  let needsTranscode = reasons.length > 0;
  if (config.video.transcodeMode === 'always') needsTranscode = true;
  if (config.video.transcodeMode === 'never') needsTranscode = false;

  return {
    video,
    audio,
    duration,
    displayWidth,
    displayHeight,
    needsTranscode,
    reason: reasons.join(', ') || 'compatível',
  };
}

// ---------------------------------------------------------------- ffmpeg

function transcodeArgs(input: string, output: string, a: Analysis): string[] {
  const portrait = a.displayHeight > a.displayWidth;
  const long = config.video.maxLongSide;
  const short = Math.round((long * 9) / 16);
  const boxW = portrait ? short : long;
  const boxH = portrait ? long : short;
  const is4k = long > 1920;
  // Limitar o bitrate de pico protege decodificadores de TV Box mais simples.
  const maxrate = is4k ? '40M' : '12M';
  const bufsize = is4k ? '80M' : '24M';

  const args = [
    '-hide_banner', '-nostdin', '-y',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
    '-c:v', 'libx264',
    '-preset', config.video.preset,
    '-crf', String(config.video.crf),
    '-maxrate', maxrate, '-bufsize', bufsize,
    '-profile:v', 'high',
    '-level:v', is4k ? '5.1' : '4.1',
    '-pix_fmt', 'yuv420p',
    '-vf', `scale=w='min(iw,${boxW})':h='min(ih,${boxH})':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`,
    '-fpsmax', '60',
    '-g', '120',
  ];
  if (config.video.ffmpegThreads > 0) args.push('-threads', String(config.video.ffmpegThreads));
  if (a.audio) args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000');
  args.push('-movflags', '+faststart', '-max_muxing_queue_size', '4096', '-progress', 'pipe:1', '-nostats', output);
  return args;
}

function remuxArgs(input: string, output: string): string[] {
  return [
    '-hide_banner', '-nostdin', '-y',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
    '-c', 'copy',
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    output,
  ];
}

async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve())
      .on('error', reject);
  });
  return hash.digest('hex');
}

// ---------------------------------------------------------------- fila

class MediaQueue {
  private queue: string[] = [];
  private running = new Set<string>();
  private log?: FastifyBaseLogger;

  init(log: FastifyBaseLogger) {
    this.log = log;
  }

  enqueue(id: string) {
    if (this.running.has(id) || this.queue.includes(id)) return;
    this.queue.push(id);
    this.pump();
  }

  get size() {
    return this.queue.length + this.running.size;
  }

  private pump() {
    while (this.running.size < config.video.concurrency && this.queue.length) {
      const id = this.queue.shift()!;
      this.running.add(id);
      processVideo(id, this.log)
        .catch((err) => this.log?.error({ err, id }, 'falha inesperada no processamento'))
        .finally(() => {
          this.running.delete(id);
          this.pump();
        });
    }
  }
}

export const mediaQueue = new MediaQueue();

async function processVideo(id: string, log?: FastifyBaseLogger) {
  const input = paths.upload(id);
  const tmp = paths.mediaTmp(id);
  const final = paths.media(id);
  const thumb = paths.thumb(id);
  try {
    await query(`UPDATE videos SET status = 'processing', processing_progress = 0, error = NULL, updated_at = now() WHERE id = $1`, [id]);
    const analysis = analyze(await ffprobe(input));
    log?.info({ id, transcode: analysis.needsTranscode, reason: analysis.reason }, 'processando vídeo');

    let lastWrite = 0;
    const onLine = (line: string) => {
      const m = /^out_time_(?:us|ms)=(\d+)$/.exec(line);
      if (!m) return;
      const pct = Math.min(99, (Number(m[1]) / 1e6 / analysis.duration) * 100);
      const now = Date.now();
      if (now - lastWrite > 2000) {
        lastWrite = now;
        query('UPDATE videos SET processing_progress = $2 WHERE id = $1', [id, pct]).catch(() => undefined);
      }
    };
    // Tempo máximo proporcional à duração (proteção contra travamentos do ffmpeg).
    const timeoutMs = Math.max(30 * 60_000, analysis.duration * 1000 * (analysis.needsTranscode ? 15 : 3));
    const args = analysis.needsTranscode ? transcodeArgs(input, tmp, analysis) : remuxArgs(input, tmp);
    await run('ffmpeg', args, { timeoutMs, onStdoutLine: onLine });

    const finalProbe = analyze(await ffprobe(tmp));
    await fs.promises.rename(tmp, final);
    const stat = await fs.promises.stat(final);
    const sha = await sha256File(final);

    let hasThumb = false;
    try {
      const at = Math.min(2, finalProbe.duration / 3).toFixed(2);
      await run(
        'ffmpeg',
        ['-hide_banner', '-nostdin', '-y', '-ss', at, '-i', final, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', thumb],
        { timeoutMs: 60_000 },
      );
      hasThumb = true;
    } catch (err) {
      log?.warn({ err, id }, 'não foi possível gerar miniatura');
    }

    await query(
      `UPDATE videos SET status = 'ready', processing_progress = 100, error = NULL,
              size_bytes = $2, sha256 = $3, duration_sec = $4, width = $5, height = $6,
              video_codec = $7, transcoded = $8, has_thumbnail = $9, updated_at = now()
        WHERE id = $1`,
      [
        id,
        stat.size,
        sha,
        finalProbe.duration,
        finalProbe.displayWidth,
        finalProbe.displayHeight,
        finalProbe.video.codec_name ?? null,
        analysis.needsTranscode,
        hasThumb,
      ],
    );
    await removeQuietly(input);
    log?.info({ id }, 'vídeo pronto');
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    log?.warn({ id, err: message }, 'falha ao processar vídeo');
    await removeQuietly(tmp);
    await query(`UPDATE videos SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`, [id, message]).catch(
      () => undefined,
    );
  }
}

export async function checkFfmpeg(): Promise<string | null> {
  try {
    const { stdout } = await run('ffmpeg', ['-version'], { timeoutMs: 10_000 });
    return stdout.split('\n')[0];
  } catch {
    return null;
  }
}

/** Ao iniciar, retoma vídeos que estavam em processamento quando o servidor parou. */
export async function resumePendingProcessing() {
  const rows = await query<{ id: string }>(`SELECT id FROM videos WHERE status = 'processing' ORDER BY created_at`);
  for (const r of rows) mediaQueue.enqueue(r.id);
}
