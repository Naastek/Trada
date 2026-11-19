import pg from 'pg'
import { env } from '../env.js'
import type { Queryable, TransactionCapable } from '../shared/types.js'

export function createPool(): Queryable & TransactionCapable & Pick<pg.Pool, 'end'> {
  return new pg.Pool({ connectionString: env.DATABASE_URL }) as Queryable & TransactionCapable & Pick<pg.Pool, 'end'>
}

export async function queryOne<T>(pool: Queryable, sql: string, values: unknown[] = []): Promise<T | null> {
  const result = await pool.query(sql, values)
  return (result.rows[0] as T | undefined) ?? null
}
