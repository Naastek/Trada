// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../../server/createApp'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import { createListeningTestServer } from '../fixtures/testApp'
import { installCurrentFeishuTestSource, createCurrentFeishuPlanFixture } from '../fixtures/feishuSource'

function emptyQueryResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] } as QueryResult<T>
}

function snapshotTransactionPool(
  pool: Queryable,
  snapshot: () => { restore: () => void },
): TransactionCapable {
  return {
    query: (text, values) => pool.query(text, values),
    connect: async (): Promise<TransactionClient> => {
      let transactionSnapshot: ReturnType<typeof snapshot> | undefined
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
          if (normalized === 'begin') {
            transactionSnapshot = snapshot()
            return emptyQueryResult<T>()
          }
          if (normalized === 'rollback') {
            transactionSnapshot?.restore()
            return emptyQueryResult<T>()
          }
          if (normalized === 'commit') return emptyQueryResult<T>()
          return pool.query<T>(text, values)
        },
        release: () => undefined,
      }
    },
  }
}


// Legacy inventory/order/plan bulk writers are covered by the 410 transport
// regressions. The remaining shared mutation is an explicitly published view.
describe('published amplification transaction', () => {
  it.each([false, true])('rolls back values, publication, notice and audits after calculation failure (prior publication=%s)', async (hasPriorPublication) => {
    const database = await createSnapshotCapableTestPool()
    await createCurrentFeishuPlanFixture(database.pool, 'USER-ADMIN', await installCurrentFeishuTestSource(database.pool), {
      id: 'PLAN-AMP-ROLLBACK', customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-06-20', planEndDate: '2026-06-20',
      totalQtyTon: '16.000', splits: [{warehouseId: 'WH-001', splitQtyTon: '16.000'}],
    })
    let failCalculation = false
    let reachedCalculation = false
    const wrapped: Queryable = {query: (text, values) => {
      if (failCalculation && /insert into calculation_runs/i.test(text)) {
        reachedCalculation = true
        throw new Error('Injected amplification calculation failure')
      }
      return database.pool.query(text, values)
    }}
    const app = await createListeningTestServer(createApp({pool: snapshotTransactionPool(wrapped, database.snapshot), useMemorySession: true}))
    const admin = request.agent(app)
    const viewer = request.agent(app)
    await admin.post('/api/auth/login').send({username: 'admin', password: TEST_ONLY_PASSWORDS.admin}).expect(200)
    await viewer.post('/api/auth/login').send({username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser}).expect(200)
    if (hasPriorPublication) {
      await admin.post('/api/plan-amplifications/publish').send({expectedVersion: 0,
        items: [{planId: 'PLAN-AMP-ROLLBACK', amplificationPct: 120, expectedRevision: 0}],
      }).expect(200)
    }
    async function evidence() {
      const records: Record<string, unknown> = {}
      for (const table of ['customer_plans', 'plan_amplification_publications', 'plan_amplification_receipts', 'operation_logs', 'calculation_runs']) {
        records[table] = (await database.pool.query(`select * from ${table}`)).rows
      }
      return records
    }
    const before = await evidence()
    const noticeBefore = (await viewer.get('/api/plan-amplifications/publication').expect(200)).body
    failCalculation = true
    await admin.post('/api/plan-amplifications/publish').send({expectedVersion: hasPriorPublication ? 1 : 0,
      items: [{planId: 'PLAN-AMP-ROLLBACK', amplificationPct: 150, expectedRevision: hasPriorPublication ? 1 : 0}],
    }).expect(500)
    expect(reachedCalculation).toBe(true)
    expect(await evidence()).toEqual(before)
    expect((await viewer.get('/api/plan-amplifications/publication').expect(200)).body).toEqual(noticeBefore)
    const row = (await database.pool.query("select amplification_pct, amplification_revision, total_qty_ton from customer_plans where id='PLAN-AMP-ROLLBACK'")).rows[0]
    expect(Number(row.amplification_pct)).toBe(hasPriorPublication ? 120 : 100)
    expect(row.amplification_revision).toBe(hasPriorPublication ? 1 : 0)
    expect(Number(row.total_qty_ton)).toBe(16)
  })
})
