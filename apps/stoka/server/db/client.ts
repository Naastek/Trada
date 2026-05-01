import pg from 'pg'
import { env } from '../env'
import type { Queryable, TransactionCapable } from '../shared/types'

export function createPool(): Queryable & TransactionCapable {
  return new pg.Pool({ connectionString: env.DATABASE_URL }) as Queryable & TransactionCapable
}

export async function queryOne<T>(pool: Queryable, sql: string, values: unknown[] = []): Promise<T | null> {
  const result = await pool.query(sql, values)
  return (result.rows[0] as T | undefined) ?? null
}
