import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { FastifyError, FastifyRequest } from 'fastify';
import { config } from './config';
import { pool } from './db';
import { forbidden, HttpError } from './lib/errors';
import appReleaseRoutes from './routes/appReleases';
import authRoutes from './routes/auth';
import dashboardRoutes from './routes/dashboard';
import deviceApiRoutes from './routes/deviceApi';
import deviceRoutes from './routes/devices';
import groupRoutes from './routes/groups';
import playlistRoutes from './routes/playlists';
import userRoutes from './routes/users';
import videoRoutes from './routes/videos';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Proteção CSRF para o painel: toda requisição que altera dados e vem de navegador
 * precisa ter Origin (ou Referer) igual ao host do próprio painel. A API dos TV Box
 * usa token Bearer (sem cookies), então não é afetada.
 */
function checkOrigin(req: FastifyRequest) {
  if (SAFE_METHODS.has(req.method)) return;
  if (req.url.startsWith('/api/device/')) return;
  const source = req.headers.origin ?? req.headers.referer;
  if (!source) throw forbidden('Origem da requisição ausente');
  let origin: URL;
  try {
    origin = new URL(source);
  } catch {
    throw forbidden('Origem inválida');
  }
  const forwardedHost = config.trustProxy ? (req.headers['x-forwarded-host'] as string | undefined) : undefined;
  const host = (forwardedHost ?? req.headers.host ?? '').split(',')[0].trim();
  if (origin.host === host) return;
  if (config.allowedOrigins.includes(origin.origin)) return;
  throw forbidden('Origem não permitida');
}

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    // Tempo máximo para receber uma requisição inteira (protege contra conexões lentas propositais).
    requestTimeout: 15 * 60_000,
    keepAliveTimeout: 65_000,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        ...(config.cookieSecure ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    strictTransportSecurity: config.cookieSecure ? { maxAge: 15552000, includeSubDomains: false } : false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'same-origin' },
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onRequest', async (req) => checkOrigin(req));

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status === 429) {
      return reply.code(429).send({ error: 'Muitas requisições. Aguarde um pouco e tente novamente.', code: 'RATE_LIMIT' });
    }
    if (status >= 500) {
      req.log.error({ err }, 'erro interno');
      return reply.code(500).send({ error: 'Erro interno do servidor', code: 'INTERNAL' });
    }
    return reply.code(status).send({ error: err.message, code: (err as FastifyError).code });
  });

  app.get('/api/health', { logLevel: 'warn' }, async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
      // "service" deixa o app do TV Box reconhecer o Play+ na rede (ServerFinder).
      return { ok: true, service: 'playplus' };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(videoRoutes);
  await app.register(playlistRoutes);
  await app.register(groupRoutes);
  await app.register(deviceRoutes);
  await app.register(deviceApiRoutes);
  await app.register(appReleaseRoutes);
  await app.register(dashboardRoutes);

  // Painel web (SPA). Qualquer rota fora de /api devolve o index.html.
  const indexFile = path.join(config.webDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      index: ['index.html'],
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        reply.header('Cache-Control', 'no-cache');
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Rota não encontrada', code: 'NOT_FOUND' });
    });
  } else {
    app.log.warn(`Painel web não encontrado em ${config.webDir} (rode o build do /web).`);
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Rota não encontrada', code: 'NOT_FOUND' }));
  }

  return app;
}
