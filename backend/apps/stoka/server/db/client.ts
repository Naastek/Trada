import pg from 'pg'
import { env } from '../env.js'
import type { Queryable, TransactionCapable } from '../shared/types.js'

export function createPool(): Queryable & TransactionCapable & Pick<pg.Pool, 'end'> {
  const schema = env.STOKA_DB_SCHEMA
  const options = schema && schema !== 'public' ? `-c search_path=${schema},public` : undefined
  return new pg.Pool({
    connectionString: env.DATABASE_URL,
    ...(options ? { options } : {}),
  }) as Queryable & TransactionCapable & Pick<pg.Pool, 'end'>
}

export async function queryOne<T>(pool: Queryable, sql: string, values: unknown[] = []): Promise<T | null> {
  const result = await pool.query(sql, values)
  return (result.rows[0] as T | undefined) ?? null
}
