import { newDb } from 'pg-mem'
import { afterEach } from 'vitest'
import type { Queryable } from '../../server/shared/types'
import { applySchema } from '../../server/db/migrate'
import { seedDatabase } from '../../server/db/seed'

type TestPool = Queryable & {
  end?: () => Promise<void>
}

const openPools = new Set<TestPool>()

afterEach(async () => {
  const pools = [...openPools]
  openPools.clear()
  await Promise.all(pools.map((pool) => pool.end?.()))
})

export async function createTestPool(seed = true): Promise<Queryable> {
  const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  db.public.registerFunction({
    name: 'now',
    returns: 'timestamptz' as never,
    implementation: () => new Date(),
  })
  const { Pool } = db.adapters.createPg()
  const pool = new Pool() as TestPool
  openPools.add(pool)
  await applySchema(pool)
  if (seed) {
    await seedDatabase(pool)
  }
  return pool
}
