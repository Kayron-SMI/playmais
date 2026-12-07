import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { config } from './config';

// bigint (int8) -> number. Tamanhos de arquivo cabem com folga em Number.MAX_SAFE_INTEGER.
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 15,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  statement_timeout: 30_000,
  application_name: 'playplus',
});

pool.on('error', (err) => {
  // Erros em clientes ociosos não devem derrubar o processo.
  console.error('[db] erro em conexão ociosa', err.message);
});

export type Queryable = Pick<PoolClient, 'query'>;

export async function query<T extends QueryResultRow = any>(
  sql: string,
  params: unknown[] = [],
  client: Queryable = pool,
): Promise<T[]> {
  const res = await client.query<T>(sql, params as any[]);
  return res.rows;
}

export async function one<T extends QueryResultRow = any>(
  sql: string,
  params: unknown[] = [],
  client: Queryable = pool,
): Promise<T | null> {
  const rows = await query<T>(sql, params, client);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function waitForDatabase(log: (msg: string) => void, attempts = 30): Promise<void> {
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      log(`Aguardando banco de dados (${i}/${attempts}): ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error('Banco de dados indisponível');
}
