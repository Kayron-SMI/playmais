import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, query, tx } from '../db';
import { audit } from '../lib/audit';
import { requireAuth, requireRole } from '../lib/auth';
import { hashPassword } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/errors';
import { idParams, parse, requiredText } from '../lib/validate';
import { passwordSchema } from './auth';

const roleSchema = z.enum(['admin', 'editor']);
const emailSchema = z.string().trim().toLowerCase().email('e-mail inválido').max(200);

const SELECT_USER = `SELECT id, name, email, role, active, must_change_password AS "mustChangePassword",
                            last_login_at AS "lastLoginAt", created_at AS "createdAt"
                       FROM users`;

async function assertNotLastAdmin(userId: string, client = undefined as any) {
  const row = await one<{ count: number }>(
    `SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND active AND id <> $1`,
    [userId],
    client,
  );
  if (!row || row.count === 0) throw badRequest('Deve existir pelo menos um administrador ativo');
}

export default async function userRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth());
  app.addHook('preHandler', requireRole('admin'));

  app.get('/api/users', async () => query(`${SELECT_USER} ORDER BY name`));

  app.post('/api/users', async (req, reply) => {
    const body = parse(
      z.object({
        name: requiredText(120),
        email: emailSchema,
        role: roleSchema,
        password: passwordSchema,
        mustChangePassword: z.boolean().optional().default(true),
      }),
      req.body,
    );
    const exists = await one('SELECT 1 FROM users WHERE lower(email) = $1', [body.email]);
    if (exists) throw conflict('Já existe um usuário com este e-mail');
    const user = await one(
      `INSERT INTO users (name, email, role, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [body.name, body.email, body.role, await hashPassword(body.password), body.mustChangePassword],
    );
    await audit(req, 'user.create', 'user', user!.id, {
      email: body.email,
      role: body.role,
      mustChangePassword: body.mustChangePassword,
    });
    reply.code(201);
    return one(`${SELECT_USER} WHERE id = $1`, [user!.id]);
  });

  app.patch('/api/users/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(
      z.object({
        name: requiredText(120).optional(),
        email: emailSchema.optional(),
        role: roleSchema.optional(),
        active: z.boolean().optional(),
      }),
      req.body,
    );
    const current = await one<{ role: string; active: boolean }>('SELECT role, active FROM users WHERE id = $1', [id]);
    if (!current) throw notFound('Usuário não encontrado');

    if (id === req.user!.id && (body.active === false || (body.role && body.role !== 'admin'))) {
      throw badRequest('Você não pode desativar nem rebaixar a si mesmo');
    }
    await tx(async (c) => {
      const losingAdmin =
        current.role === 'admin' && current.active && (body.active === false || (body.role && body.role !== 'admin'));
      if (losingAdmin) await assertNotLastAdmin(id, c);
      if (body.email) {
        const dup = await one('SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2', [body.email, id], c);
        if (dup) throw conflict('Já existe um usuário com este e-mail');
      }
      await c.query(
        `UPDATE users SET name = COALESCE($2, name), email = COALESCE($3, email), role = COALESCE($4, role),
                active = COALESCE($5, active), updated_at = now()
          WHERE id = $1`,
        [id, body.name ?? null, body.email ?? null, body.role ?? null, body.active ?? null],
      );
      // Desativado ou com papel alterado: derruba sessões abertas.
      if (body.active === false || (body.role && body.role !== current.role)) {
        await c.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      }
    });
    await audit(req, 'user.update', 'user', id, body);
    return one(`${SELECT_USER} WHERE id = $1`, [id]);
  });

  app.post('/api/users/:id/password', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(
      z.object({ password: passwordSchema, mustChangePassword: z.boolean().optional().default(true) }),
      req.body,
    );
    const updated = await query(
      `UPDATE users SET password_hash = $2, must_change_password = $3, failed_logins = 0, locked_until = NULL,
              updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id, await hashPassword(body.password), body.mustChangePassword],
    );
    if (!updated.length) throw notFound('Usuário não encontrado');
    await query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await audit(req, 'user.password_reset', 'user', id, { mustChangePassword: body.mustChangePassword });
    return { ok: true };
  });

  app.delete('/api/users/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    if (id === req.user!.id) throw badRequest('Você não pode excluir a si mesmo');
    await tx(async (c) => {
      const u = await one<{ role: string; active: boolean }>('SELECT role, active FROM users WHERE id = $1', [id], c);
      if (!u) throw notFound('Usuário não encontrado');
      if (u.role === 'admin' && u.active) await assertNotLastAdmin(id, c);
      await c.query('DELETE FROM users WHERE id = $1', [id]);
    });
    await audit(req, 'user.delete', 'user', id);
    return { ok: true };
  });
}

/** Cria o primeiro administrador a partir das variáveis de ambiente, se não houver usuários. */
export async function bootstrapAdmin(
  admin: { name: string; email: string; password: string },
  log: (m: string) => void,
) {
  const row = await one<{ count: number }>('SELECT count(*)::int AS count FROM users');
  if (row && row.count > 0) return;
  if (!admin.email || !admin.password) {
    log('Nenhum usuário cadastrado. Defina INITIAL_ADMIN_EMAIL e INITIAL_ADMIN_PASSWORD para criar o administrador.');
    return;
  }
  await query(
    `INSERT INTO users (name, email, role, password_hash, must_change_password) VALUES ($1, lower($2), 'admin', $3, true)`,
    [admin.name, admin.email.trim(), await hashPassword(admin.password)],
  );
  log(`Administrador inicial criado: ${admin.email}`);
}
