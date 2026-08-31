// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import type { QueryResult, QueryResultRow } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import type { TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

describe('parameters api', () => {
  it('returns only active module defaults and writes logs on update', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values
         ('planning_horizon_days', '93', '保留但不展示', 'custom'),
         ('safety_stock_days', '12', '保留但不展示', 'custom'),
         ('shipment_delay_alert_days', '8', '保留但不展示', 'custom')`,
    )

    const list = await agent.get('/api/parameters').expect(200)
    const values = Object.fromEntries(list.body.rows.map((row: { key: string; value_json: number }) => [row.key, row.value_json]))
    const labels = Object.fromEntries(list.body.rows.map((row: { key: string; label: string }) => [row.key, row.label]))
    const timeParameterKeys = list.body.rows
      .filter((row: { category: string }) => row.category === 'time')
      .map((row: { key: string }) => row.key)

    expect(values.production_days).toBeUndefined()
    expect(values.ocean_days).toBeUndefined()
    expect(values.use_business_days_for_clearance).toBeUndefined()
    expect(values.arrival_delay_days).toBe(0)
    expect(values.customs_days).toBe(7)
    expect(values.customs_inspection_days).toBe(0)
    expect(values.port_to_warehouse_days).toBe(3)
    expect(values.ciq_days).toBe(0)
    expect(values.safety_stock_ratio).toBe(10)
    expect(values.alert_runway_warning_days).toBe(14)
    expect(values.alert_runway_critical_days).toBe(7)
    expect(values.overstock_dos_threshold_days).toBe(60)
    expect(values.shipment_delay_warn_days).toBe(5)
    expect(values.risk_lead_p0_days).toBe(7)
    expect(values.risk_lead_p1_days).toBe(14)
    expect(values.risk_lead_p2_days).toBe(30)
    expect(values.demand_consumption_lookback_days).toBe(30)
    expect(labels.safety_stock_ratio).toBe('默认安全库存比例')
    expect(values.safety_stock_days).toBeUndefined()
    expect(values.shipment_delay_alert_days).toBeUndefined()
    expect(values.planning_horizon_days).toBeUndefined()
    expect(values.inspection_delay_days).toBeUndefined()
    expect(values.quota_period_granularity).toBeUndefined()
    expect(values.snapshot_retention_days).toBeUndefined()
    expect(timeParameterKeys.slice(0, 5)).toEqual([
      'arrival_delay_days',
      'customs_inspection_days',
      'customs_days',
      'ciq_days',
      'port_to_warehouse_days',
    ])

    await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(200)
    const logs = await pool.query(
      "select count(*)::int as count from operation_logs where object_type = 'parameter' and object_id = 'customs_days'",
    )
    expect(logs.rows[0].count).toBe(1)
  })

  it('rejects invalid day defaults while allowing safety stock ratios', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/customs_days').send({ value: 1.5 }).expect(400)
    await agent.patch('/api/parameters/arrival_delay_days').send({ value: -1 }).expect(400)
    await agent.patch('/api/parameters/customs_inspection_days').send({ value: 1.5 }).expect(400)
    for (const key of ['arrival_delay_days', 'customs_inspection_days', 'customs_days', 'ciq_days', 'port_to_warehouse_days']) {
      await agent.patch(`/api/parameters/${key}`).send({ value: 366 }).expect(400)
    }
    await agent.patch('/api/parameters/safety_stock_ratio').send({ value: 12.5 }).expect(200)
    await agent.patch('/api/parameters/risk_lead_p0_days').send({ value: 15 }).expect(400)
    await agent.patch('/api/parameters/alert_runway_warning_days').send({ value: 366 }).expect(400)
    await agent.patch('/api/parameters/quota_period_granularity').send({ value: 'month' }).expect(400)

    const before = await pool.query<{ value_json: unknown }>("select value_json from parameters where key = 'planning_buffer_pct'")
    for (const value of ['99.99', 0, '120.001', '10000', '1e2', Number.POSITIVE_INFINITY]) {
      await agent.patch('/api/parameters/planning_buffer_pct').send({ value }).expect(400)
    }
    const after = await pool.query<{ value_json: unknown }>("select value_json from parameters where key = 'planning_buffer_pct'")
    expect(after.rows[0]?.value_json).toEqual(before.rows[0]?.value_json)
  })

  it('rolls back the business write and operation log when automatic calculation fails', async () => {
    const { pool, snapshot } = await createSnapshotCapableTestPool()
    const before = await pool.query<{ value_json: unknown }>(
      "select value_json from parameters where key = 'customs_days'",
    )
    await pool.query('drop table calculation_runs cascade')

    const emptyResult = <T extends QueryResultRow>() => ({
      rows: [],
      rowCount: 0,
      command: '',
      oid: 0,
      fields: [],
    }) as QueryResult<T>
    const transactionPool: TransactionCapable = {
      query: (text, values) => pool.query(text, values),
      connect: async (): Promise<TransactionClient> => {
        let transactionSnapshot: ReturnType<typeof snapshot> | undefined
        return {
          query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
            const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
            if (normalized === 'begin') {
              transactionSnapshot = snapshot()
              return emptyResult<T>()
            }
            if (normalized === 'commit') return emptyResult<T>()
            if (normalized === 'rollback') {
              transactionSnapshot?.restore()
              return emptyResult<T>()
            }
            return pool.query<T>(text, values)
          },
          release: () => undefined,
        }
      },
    }
    const server = await createListeningTestServer(createApp({ pool: transactionPool, useMemorySession: true }))
    const agent = await loginAdmin(server)

    await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(500)

    const after = await pool.query<{ value_json: unknown }>(
      "select value_json from parameters where key = 'customs_days'",
    )
    const logs = await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'parameter' and object_id = 'customs_days'",
    )
    expect(after.rows[0]?.value_json).toEqual(before.rows[0]?.value_json)
    expect(logs.rows[0]?.count).toBe(0)
  })

  it('returns a stable non-retryable API error when commit outcome is unknown', async () => {
    const { pool } = await createSnapshotCapableTestPool()
    const commitError = new Error('simulated connection loss during commit')
    const transactionEvents: string[] = []
    let releaseError: unknown
    const transactionPool: TransactionCapable = {
      query: (text, values) => pool.query(text, values),
      connect: async (): Promise<TransactionClient> => ({
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
          transactionEvents.push(normalized)
          if (normalized === 'begin' || normalized === 'rollback') return {
            rows: [],
            rowCount: 0,
            command: '',
            oid: 0,
            fields: [],
          } as QueryResult<T>
          if (normalized === 'commit') throw commitError
          return pool.query<T>(text, values)
        },
        release: (error) => {
          releaseError = error
        },
      }),
    }
    const server = await createListeningTestServer(createApp({ pool: transactionPool, useMemorySession: true }))
    const agent = await loginAdmin(server)

    const response = await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(500)

    expect(response.body).toEqual({
      message: '提交结果状态不确定，请勿重复提交，请刷新页面确认',
      code: 'STOKA_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
    expect(transactionEvents).toContain('commit')
    expect(transactionEvents).not.toContain('rollback')
    expect(releaseError).toBe(commitError)
  })

  it('requires authentication for master data reads', async () => {
    const { app } = await createSeededTestApp()
    await request(app).get('/api/products').expect(401)
    await request(app).get('/api/customers').expect(401)
  })
})
