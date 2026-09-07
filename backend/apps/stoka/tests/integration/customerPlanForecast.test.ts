// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import type { QueryResult, QueryResultRow } from 'pg'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../server/createApp'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

function queryResult<T extends QueryResultRow>(): QueryResult<T> {
  return {
    rows: [],
    rowCount: 0,
    command: '',
    oid: 0,
    fields: [],
  } as QueryResult<T>
}

function failFirstForecastQueryPool(
  pool: Queryable,
  snapshot: () => { restore: () => void },
): { pool: TransactionCapable; nestedConnect: ReturnType<typeof vi.fn> } {
  let shouldFailForecast = true
  const nestedConnect = vi.fn(async () => {
    throw new Error('nested connect attempted')
  })
  const transactionPool: TransactionCapable = {
    query: (text, values) => pool.query(text, values),
    connect: async (): Promise<TransactionClient> => {
      let transactionSnapshot: ReturnType<typeof snapshot> | undefined
      let calculationFinished = false
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
          if (normalized === 'begin') {
            transactionSnapshot = snapshot()
            return queryResult<T>()
          }
          if (normalized === 'rollback') {
            transactionSnapshot?.restore()
            return queryResult<T>()
          }
          if (normalized === 'commit') return queryResult<T>()
          if (calculationFinished && shouldFailForecast) {
            shouldFailForecast = false
            throw new Error('simulated forecast query failure')
          }
          const result = await pool.query<T>(text, values)
          if (
            normalized.startsWith('insert into operation_logs') &&
            values?.[3] === 'calculation_run'
          ) {
            calculationFinished = true
          }
          return result
        },
        release: () => undefined,
        connect: nestedConnect,
      } as TransactionClient
    },
  }
  return { pool: transactionPool, nestedConnect }
}

describe('customer plan forecast warnings', () => {
  it('returns route-level future shortage warnings after saving a plan', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)
    await agent.post('/api/inventories').send({ id: 'INV-FORECAST-ZERO', warehouseId: 'WH-001',
      productId: 'SKU-001', onHandQtyTon: 0, balanceDate: '2026-06-08' }).expect(201)

    const response = await agent
      .post('/api/customer-plans?today=2026-06-09')
      .send({
        id: 'PLAN-FORECAST-WARNING',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 80,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 80 }],
      })
      .expect(201)

    expect(response.body.row).toMatchObject({ id: 'PLAN-FORECAST-WARNING' })
    expect(response.body.calculation.calculationRunId).toEqual(expect.stringMatching(/^RUN-/))
    expect(response.body.forecastWarnings).toHaveLength(1)
    expect(response.body.forecastWarnings[0]).toMatchObject({
      planId: 'PLAN-FORECAST-WARNING',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      riskLevel: 'warning',
      shortageDate: '2026-06-20',
      latestWarehouseDate: '2026-06-15',
      requiredQtyTon: '80.000',
      allocatedQtyTon: '0.000',
      shortageQtyTon: '80.000',
    })
    expect(response.body.forecastWarnings[0].suggestedProductIds).toContain('SKU-001')
    expect(response.body.forecastWarnings[0].suggestedAction).toContain('预计缺口80.000吨')
  })

  it('rolls back plan, audit, and calculation when forecast response building fails before commit', async () => {
    const testDatabase = await createSnapshotCapableTestPool()
    const productionLike = failFirstForecastQueryPool(testDatabase.pool, testDatabase.snapshot)
    const app = await createListeningTestServer(createApp({ pool: productionLike.pool, useMemorySession: true }))
    const agent = await loginAdmin(app)
    const payload = {
      id: 'PLAN-FORECAST-ROLLBACK',
      customerId: 'CUST-001',
      productId: 'SKU-001',
      planStartDate: '2026-06-20',
      planEndDate: '2026-06-20',
      totalQtyTon: 80,
      planningBufferPct: 100,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 80 }],
    }

    await agent.post('/api/customer-plans?today=2026-06-09').send(payload).expect(500)

    const afterFailure = await testDatabase.pool.query<{ count: number }>(
      `select count(*)::int as count
       from customer_plans
       where id = $1`,
      [payload.id],
    )
    const logsAfterFailure = await testDatabase.pool.query<{ count: number }>(
      `select count(*)::int as count
       from operation_logs
       where object_type = 'customer_plan' and object_id = $1`,
      [payload.id],
    )
    const calculationsAfterFailure = await testDatabase.pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )
    expect(afterFailure.rows[0]?.count).toBe(0)
    expect(logsAfterFailure.rows[0]?.count).toBe(0)
    expect(calculationsAfterFailure.rows[0]?.count).toBe(0)

    await agent.post('/api/customer-plans?today=2026-06-09').send(payload).expect(201)

    const afterRetry = await testDatabase.pool.query<{ count: number }>(
      `select count(*)::int as count
       from customer_plans
       where id = $1`,
      [payload.id],
    )
    const logsAfterRetry = await testDatabase.pool.query<{ count: number }>(
      `select count(*)::int as count
       from operation_logs
       where object_type = 'customer_plan' and object_id = $1`,
      [payload.id],
    )
    const calculationsAfterRetry = await testDatabase.pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )
    expect(afterRetry.rows[0]?.count).toBe(1)
    expect(logsAfterRetry.rows[0]?.count).toBe(1)
    expect(calculationsAfterRetry.rows[0]?.count).toBe(1)
    expect(productionLike.nestedConnect).not.toHaveBeenCalled()
  })
})
