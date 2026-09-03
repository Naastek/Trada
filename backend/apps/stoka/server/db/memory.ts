import { newDb } from 'pg-mem'
import { applySchema } from './migrate.js'
import { seedDatabase } from './seed.js'
import type { Queryable, TransactionCapable, TransactionClient } from '../shared/types.js'

export async function createSeededMemoryPool(): Promise<Queryable & TransactionCapable> {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'now',
    returns: 'timestamptz' as never,
    implementation: () => new Date(),
  })
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported memory-db date format')
      return value.toISOString().slice(0, 10)
    },
  })
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  await applySchema(adapterPool as Queryable)
  await seedDatabase(adapterPool as Queryable & TransactionCapable)
  return {
    query: (text, values) => adapterPool.query(text, values),
    connect: async () => adapterPool.connect() as Promise<TransactionClient>,
  }
}
