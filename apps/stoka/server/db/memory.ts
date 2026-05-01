import { newDb } from 'pg-mem'
import { applySchema } from './migrate'
import { seedDatabase } from './seed'
import type { Queryable } from '../shared/types'

export async function createSeededMemoryPool(): Promise<Queryable> {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'now',
    returns: 'timestamptz' as never,
    implementation: () => new Date(),
  })
  const { Pool } = db.adapters.createPg()
  const pool = new Pool() as Queryable
  await applySchema(pool)
  await seedDatabase(pool)
  return pool
}
