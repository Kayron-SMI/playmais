import { buildApp } from './app';
import { config } from './config';
import { pool, query, waitForDatabase } from './db';
import { runMigrations } from './migrate';
import { bootstrapAdmin } from './routes/users';
import { checkFfmpeg, ensureDataDirs, mediaQueue, paths, removeQuietly, resumePendingProcessing } from './services/media';

async function cleanup(log: (m: string) => void) {
  await query('DELETE FROM sessions WHERE expires_at < now()');
  // Uploads abandonados há mais de 24h
  const stale = await query<{ id: string }>(
    `DELETE FROM videos WHERE status = 'uploading' AND updated_at < now() - interval '24 hours' RETURNING id`,
  );
  for (const v of stale) await removeQuietly(paths.upload(v.id));
  // Dispositivos que se registraram mas nunca foram aprovados (7 dias)
  await query(`DELETE FROM devices WHERE status = 'pending' AND approved_at IS NULL AND created_at < now() - interval '7 days'
                 AND last_seen_at < now() - interval '1 day'`);
  await query(`DELETE FROM device_commands WHERE created_at < now() - interval '30 days'`);
  await query(`DELETE FROM audit_logs WHERE created_at < now() - interval '365 days'`);
  if (stale.length) log(`Limpeza: ${stale.length} upload(s) abandonado(s) removido(s)`);
}

async function main() {
  const app = await buildApp();
  const log = (m: string) => app.log.info(m);

  await ensureDataDirs();
  await waitForDatabase(log);
  await runMigrations(log);
  await bootstrapAdmin(config.initialAdmin, log);

  const ffmpeg = await checkFfmpeg();
  if (!ffmpeg) app.log.warn('ffmpeg não encontrado: vídeos não poderão ser processados.');
  else log(ffmpeg);

  mediaQueue.init(app.log);
  await resumePendingProcessing();

  await cleanup(log).catch((err) => app.log.error({ err }, 'falha na limpeza'));
  const timer = setInterval(() => cleanup(log).catch((err) => app.log.error({ err }, 'falha na limpeza')), 3600_000);
  timer.unref();

  await app.listen({ port: config.port, host: config.host });

  const shutdown = async (signal: string) => {
    log(`Recebido ${signal}, encerrando...`);
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    try {
      await app.close();
      await pool.end();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Falha ao iniciar:', err);
  process.exit(1);
});
