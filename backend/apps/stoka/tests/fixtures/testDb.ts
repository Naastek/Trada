import { newDb } from 'pg-mem'
import { afterEach } from 'vitest'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { applySchema } from '../../server/db/migrate'
import { seedDatabase } from '../../server/db/seed'
import { TEST_ONLY_SEED_OPTIONS } from './testCredentials'

type TestPool = Queryable & TransactionCapable & {
  end?: () => Promise<void>
}

const openPools = new Set<TestPool>()

afterEach(async () => {
  const pools = [...openPools]
  openPools.clear()
  await Promise.all(pools.map((pool) => pool.end?.()))
})

async function createTestDatabase(seed: boolean) {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'now',
    returns: 'timestamptz' as never,
    implementation: () => new Date(),
  })
  // pg-mem lacks PostgreSQL's date-only formatting. Production queries format
  // DATE columns before the pg driver can turn them into timezone-sensitive JS Dates.
  db.public.registerFunction({
    name: 'to_char',
    args: ['date', 'text'] as never,
    returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported test date format')
      return value.toISOString().slice(0, 10)
    },
  })
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  const pool: TestPool = {
    query: (text, values) => adapterPool.query(text, values),
    connect: async () => adapterPool.connect() as Promise<TransactionClient>,
    end: () => adapterPool.end(),
  }
  openPools.add(pool)
  await applySchema(adapterPool as Queryable)
  if (seed) {
    await seedDatabase(adapterPool as Queryable & TransactionCapable, TEST_ONLY_SEED_OPTIONS)
  }
  return { db, pool }
}

export async function createTestPool(seed = true): Promise<Queryable & TransactionCapable> {
  return (await createTestDatabase(seed)).pool
}

export async function createSnapshotCapableTestPool(seed = true) {
  const { db, pool } = await createTestDatabase(seed)
  return {
    pool: pool as Queryable,
    snapshot: () => db.backup(),
  }
}
