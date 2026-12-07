import type { FastifyRequest } from 'fastify';
import { query } from '../db';

export async function audit(
  req: FastifyRequest,
  action: string,
  entity?: string,
  entityId?: string | null,
  details?: Record<string, unknown>,
): Promise<void> {
  try {
    await query(
      `INSERT INTO audit_logs (user_id, user_name, action, entity, entity_id, details, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        req.user?.id ?? null,
        req.user?.name ?? null,
        action,
        entity ?? null,
        entityId ?? null,
        details ? JSON.stringify(details) : null,
        req.ip,
      ],
    );
  } catch (err) {
    // A auditoria nunca deve quebrar a operação principal.
    req.log.error({ err }, 'falha ao gravar auditoria');
  }
}
