import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { config } from '../config';
import { one, query } from '../db';
import { randomToken, sha256Hex } from './crypto';
import { forbidden, unauthorized, HttpError } from './errors';

export type Role = 'admin' | 'editor';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  mustChangePassword: boolean;
  sessionHash: string;
}

export interface DeviceAuth {
  id: string;
  status: 'pending' | 'approved';
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
    device?: DeviceAuth;
  }
}

const SESSION_TOUCH_MS = 5 * 60 * 1000;

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
  const token = randomToken(32);
  const idleMs = config.session.idleHours * 3600_000;
  await query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)`,
    [sha256Hex(token), userId, idleMs / 1000, req.ip, (req.headers['user-agent'] ?? '').slice(0, 300)],
  );
  reply.setCookie(config.session.cookieName, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge: config.session.maxDays * 86400,
  });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[config.session.cookieName];
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256Hex(token)]);
  reply.clearCookie(config.session.cookieName, { path: '/' });
}

async function loadSessionUser(req: FastifyRequest): Promise<SessionUser | null> {
  const token = req.cookies[config.session.cookieName];
  if (!token || token.length > 200) return null;
  const hash = sha256Hex(token);
  const row = await one<{
    id: string;
    name: string;
    email: string;
    role: Role;
    must_change_password: boolean;
    last_seen_at: Date;
    created_at: Date;
  }>(
    `SELECT u.id, u.name, u.email, u.role, u.must_change_password, s.last_seen_at, s.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`,
    [hash],
  );
  if (!row) return null;

  // Prazo absoluto da sessão, independente de atividade.
  if (Date.now() - row.created_at.getTime() > config.session.maxDays * 86400_000) {
    await query('DELETE FROM sessions WHERE token_hash = $1', [hash]);
    return null;
  }
  // Expiração deslizante por inatividade — atualiza no máximo a cada 5 minutos.
  if (Date.now() - row.last_seen_at.getTime() > SESSION_TOUCH_MS) {
    await query(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(secs => $2)
        WHERE token_hash = $1`,
      [hash, config.session.idleHours * 3600],
    );
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    mustChangePassword: row.must_change_password,
    sessionHash: hash,
  };
}

/** Exige usuário logado. Se a troca de senha for obrigatória, só permite as rotas de conta. */
export function requireAuth(opts: { allowPasswordChangePending?: boolean } = {}): preHandlerHookHandler {
  return async (req) => {
    const user = await loadSessionUser(req);
    if (!user) throw unauthorized();
    if (user.mustChangePassword && !opts.allowPasswordChangePending) {
      throw new HttpError(403, 'Troque sua senha para continuar', 'PASSWORD_CHANGE_REQUIRED');
    }
    req.user = user;
  };
}

export function requireRole(...roles: Role[]): preHandlerHookHandler {
  return async (req) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden();
  };
}

/** Autenticação dos TV Box por token Bearer (armazenado no banco apenas como SHA-256). */
export async function authenticateDevice(req: FastifyRequest): Promise<DeviceAuth> {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header);
  if (!match) throw unauthorized('Token do dispositivo ausente');
  const row = await one<DeviceAuth>('SELECT id, status, name FROM devices WHERE token_hash = $1', [
    sha256Hex(match[1]),
  ]);
  if (!row) throw unauthorized('Dispositivo não reconhecido');
  return row;
}

export const requireDevice: preHandlerHookHandler = async (req) => {
  req.device = await authenticateDevice(req);
};
