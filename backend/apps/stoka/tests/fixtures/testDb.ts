import { newDb } from 'pg-mem'
import { deserialize, serialize } from 'node:v8'
import type { QueryResultRow } from 'pg'
import { afterEach, vi } from 'vitest'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { applySchema } from '../../server/db/migrate'
import { seedDatabase } from '../../server/db/seed'
import { TEST_ONLY_SEED_OPTIONS } from './testCredentials'

type TestPool = Queryable & TransactionCapable & {
  end: () => Promise<void>
}

const openPools = new Set<TestPool>()
type TestDatabase = ReturnType<typeof newDb>
type SeededBaseline = { db: TestDatabase; snapshot: ReturnType<TestDatabase['backup']> }
// Worker-local fixture data, never a cached test result. Every borrower gets a
// separate lease; simultaneous pools never share a database. Unseeded fixtures
// always execute migrations against a new database for schema/seed regressions.
const idleBaselines: SeededBaseline[] = []

afterEach(async () => {
  const pools = [...openPools]
  openPools.clear()
  await Promise.all(pools.map((pool) => pool.end()))
})

async function createTestDatabase(seed: boolean) {
  const mayReuse = seed && !vi.isFakeTimers()
  let baseline: SeededBaseline | undefined
  while (mayReuse && idleBaselines.length > 0) {
    const candidate = idleBaselines.pop()!
    try {
      candidate.snapshot.restore()
      baseline = candidate
      break
    } catch {
      // pg-mem snapshots cannot restore schema changes. Discard that database
      // and run the real migration/seed path again instead of leaking DDL.
    }
  }
  const db = baseline?.db ?? newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  if (!baseline) {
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
  }
  const { Pool } = db.adapters.createPg()
  const adapterPool = new Pool()
  let closed = false
  let reusable = mayReuse
  const assertOpen = () => {
    if (closed) throw new Error('Test database lease is closed')
  }
  const checkQuery = (text: string) => {
    assertOpen()
    // Data snapshots do not cover every pg-mem schema/function/session change.
    // Be conservative for any statement other than ordinary data operations.
    if (text.split(';').some((statement) => statement.trim()
      && !/^\s*(select|with|insert|update|delete|begin|commit|rollback)\b/i.test(statement))) reusable = false
  }
  // pg-mem copies result rows shallowly. A caller mutating a returned Date or
  // nested JSON value must not mutate the immutable baseline's leaf objects.
  // V8 cloning also retains Buffer/Date types, unlike JSON or structuredClone.
  const detachedRows = <T extends { rows: unknown[] }>(result: T): T => ({
    ...result,
    rows: deserialize(serialize(result.rows)),
  })
  const pool: TestPool = {
    query: (text, values) => {
      checkQuery(text)
      return adapterPool.query(text, values).then(detachedRows)
    },
    connect: async () => {
      assertOpen()
      const client = await adapterPool.connect() as TransactionClient
      return {
        query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          checkQuery(text)
          return client.query<T>(text, values).then(detachedRows)
        },
        release: (error) => client.release(error),
      }
    },
    end: async () => {
      if (closed) return
      closed = true
      await adapterPool.end()
      if (reusable && baseline) idleBaselines.push(baseline)
    },
  }
  openPools.add(pool)
  if (!baseline) {
    await applySchema(adapterPool as Queryable)
    // pg-mem's partial-index optimizer can hide matching rows when a query
    // combines `feishu_record_id is not null` with a parameterized source key.
    // These are non-unique read indexes in production, so omit them only from
    // the in-memory adapter while retaining the same business predicates.
    await adapterPool.query('drop index if exists idx_customer_plans_feishu_record_id')
    await adapterPool.query('drop index if exists idx_actual_pickups_feishu_record_id')
    if (seed) {
      await seedDatabase(adapterPool as Queryable & TransactionCapable, TEST_ONLY_SEED_OPTIONS)
      if (mayReuse) baseline = { db, snapshot: db.backup() }
    }
  }
  return { pool, snapshot: () => {
    assertOpen()
    const snapshot = db.backup()
    return { restore: () => { assertOpen(); snapshot.restore() } }
  } }
}

export async function createTestPool(seed = true): Promise<TestPool> {
  return (await createTestDatabase(seed)).pool
}

export async function createSnapshotCapableTestPool(seed = true) {
  return createTestDatabase(seed)
}
