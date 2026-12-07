import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, query } from '../db';
import { audit } from '../lib/audit';
import { createSession, destroySession, requireAuth } from '../lib/auth';
import { burnPasswordCheck, hashPassword, verifyPassword } from '../lib/crypto';
import { HttpError, unauthorized, badRequest } from '../lib/errors';
import { parse } from '../lib/validate';

// Sem regra de tamanho ou composição (decisão do administrador). O teto só barra payloads abusivos.
const PASSWORD_MAX = 1024;
export const passwordSchema = z.string().min(1, 'a senha não pode ficar vazia').max(PASSWORD_MAX, 'senha longa demais');

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export default async function authRoutes(app: FastifyInstance) {
  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = parse(
        z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(PASSWORD_MAX) }),
        req.body,
      );
      const user = await one<{
        id: string;
        name: string;
        password_hash: string;
        active: boolean;
        locked_until: Date | null;
        failed_logins: number;
      }>(
        'SELECT id, name, password_hash, active, locked_until, failed_logins FROM users WHERE lower(email) = $1',
        [body.email],
      );

      if (!user) {
        await burnPasswordCheck(body.password);
        throw unauthorized('E-mail ou senha inválidos');
      }
      if (user.locked_until && user.locked_until > new Date()) {
        throw new HttpError(429, 'Conta bloqueada temporariamente por excesso de tentativas. Tente mais tarde.');
      }
      const ok = await verifyPassword(body.password, user.password_hash);
      if (!ok || !user.active) {
        const lock = user.failed_logins + 1 >= MAX_FAILED;
        await query(
          `UPDATE users SET failed_logins = CASE WHEN $2 THEN 0 ELSE failed_logins + 1 END,
                  locked_until = CASE WHEN $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
            WHERE id = $1`,
          [user.id, lock, LOCK_MINUTES],
        );
        if (lock) {
          await audit(req, 'auth.locked', 'user', user.id);
        }
        throw unauthorized(user.active ? 'E-mail ou senha inválidos' : 'Usuário desativado');
      }

      await query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [
        user.id,
      ]);
      // Limpa sessões expiradas do usuário e limita sessões simultâneas.
      await query(
        `DELETE FROM sessions WHERE user_id = $1 AND (expires_at < now() OR token_hash IN (
           SELECT token_hash FROM sessions WHERE user_id = $1 ORDER BY last_seen_at DESC OFFSET 9))`,
        [user.id],
      );
      await createSession(req, reply, user.id);
      req.user = { id: user.id, name: user.name } as any;
      await audit(req, 'auth.login', 'user', user.id);
      return { ok: true };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireAuth({ allowPasswordChangePending: true }) }, async (req) => {
    const u = req.user!;
    return { id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: u.mustChangePassword };
  });

  app.post(
    '/api/auth/password',
    {
      preHandler: requireAuth({ allowPasswordChangePending: true }),
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req) => {
      const body = parse(z.object({ currentPassword: z.string().max(PASSWORD_MAX), newPassword: passwordSchema }), req.body);
      const row = await one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [req.user!.id]);
      if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) {
        throw badRequest('Senha atual incorreta');
      }
      if (body.currentPassword === body.newPassword) throw badRequest('A nova senha deve ser diferente da atual');
      await query(
        'UPDATE users SET password_hash = $2, must_change_password = false, updated_at = now() WHERE id = $1',
        [req.user!.id, await hashPassword(body.newPassword)],
      );
      // Encerra as outras sessões do usuário.
      await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user!.id, req.user!.sessionHash]);
      await audit(req, 'auth.password_changed', 'user', req.user!.id);
      return { ok: true };
    },
  );
}
