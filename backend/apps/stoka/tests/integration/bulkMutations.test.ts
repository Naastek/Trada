// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../../server/createApp'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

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

function pickupLockRecordingPool(
  pool: Queryable & TransactionCapable,
  events: string[],
): TransactionCapable {
  return {
    query: (text, values) => pool.query(text, values),
    connect: async (): Promise<TransactionClient> => {
      const client = await pool.connect()
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
          if (
            normalized.startsWith('select pg_advisory_xact_lock')
            && values?.[1] === 'actual_pickup_stream'
          ) {
            events.push(`lock:${String(values[0])}`)
            return emptyQueryResult<T>()
          }
          if (normalized.startsWith('update actual_pickups')) {
            events.push(`update:${String(values?.[0])}`)
          }
          return client.query<T>(text, values)
        },
        release: (error?: unknown) => client.release(error),
      }
    },
  }
}

function planPayload(
  id: string,
  options: { planStartDate?: string; planEndDate?: string; totalQtyTon?: string } = {},
) {
  const planStartDate = options.planStartDate ?? '2026-06-20'
  const planEndDate = options.planEndDate ?? planStartDate
  const totalQtyTon = options.totalQtyTon ?? '16.000'
  return {
    id,
    customerId: 'CUST-001',
    productId: 'SKU-001',
    planStartDate,
    planEndDate,
    totalQtyTon,
    planningBufferPct: '100.00',
    splits: [{ warehouseId: 'WH-001', splitQtyTon: totalQtyTon }],
  }
}

function orderPayload(id: string) {
  return {
    id,
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    outboundDate: '2026-06-20',
    qtyTon: '16.000',
  }
}

describe('Stoka bulk mutations', () => {
  it('normalizes customer-order selections and rolls the entire bulk update back when scope locking finds a missing row', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await createCustomerOrder(pool, 'USER-ADMIN', orderPayload('ORDER-BULK-A'))
    await createCustomerOrder(pool, 'USER-ADMIN', orderPayload('ORDER-BULK-B'))

    await agent.post('/api/customer-orders/bulk-update').send({
      ids: ['ORDER-BULK-B', 'ORDER-BULK-A', 'ORDER-BULK-A'],
      patch: { remark: '批量修改' },
    }).expect(200).expect((response) => {
      expect(response.body.updatedCount).toBe(2)
      expect(response.body.rows.map((row: { id: string }) => row.id)).toEqual(['ORDER-BULK-A', 'ORDER-BULK-B'])
      expect(response.body.calculation.calculationRunId).toBeTruthy()
    })

    await agent.post('/api/customer-orders/bulk-update').send({
      ids: ['ORDER-BULK-A', 'ORDER-NOT-FOUND'],
      patch: { remark: '不应写入' },
    }).expect(404)
    expect((await pool.query<{ remark: string }>("select remark from actual_pickups where id = 'ORDER-BULK-A'"))
      .rows[0]?.remark).toBe('批量修改')
    await agent.post('/api/customer-orders/bulk-update').send({ ids: [], patch: { remark: 'x' } }).expect(400)
  })

  it('locks every customer-order target bucket in stable order before the first bulk write', async () => {
    const testDatabase = await createSnapshotCapableTestPool()
    const events: string[] = []
    const app = await createListeningTestServer(createApp({
      pool: pickupLockRecordingPool(
        testDatabase.pool as Queryable & TransactionCapable,
        events,
      ),
      useMemorySession: true,
    }))
    const agent = await loginAdmin(app)
    await createCustomerOrder(testDatabase.pool, 'USER-ADMIN', {
      ...orderPayload('ORDER-LOCK-A'),
      warehouseId: 'WH-003',
    })
    await createCustomerOrder(testDatabase.pool, 'USER-ADMIN', {
      ...orderPayload('ORDER-LOCK-B'),
      warehouseId: 'WH-001',
    })
    events.length = 0

    await agent.post('/api/customer-orders/bulk-update').send({
      ids: ['ORDER-LOCK-B', 'ORDER-LOCK-A'],
      patch: { remark: '稳定加锁' },
    }).expect(200)

    expect(events.slice(0, 2)).toEqual([
      'lock:WH-001:SKU-001',
      'lock:WH-003:SKU-001',
    ])
    expect(events.findIndex((event) => event.startsWith('update:'))).toBeGreaterThan(1)
  })

  it('rolls back shared amplification and its audit when automatic calculation fails', async () => {
    const database = await createSnapshotCapableTestPool()
    await createCustomerPlan(database.pool, 'USER-ADMIN', planPayload('PLAN-AMP-ROLLBACK'))
    const wrapped: Queryable = { query: (text, values) => {
      if (/insert into calculation_runs/i.test(text)) throw new Error('Injected amplification calculation failure')
      return database.pool.query(text, values)
    } }
    const app = await createListeningTestServer(createApp({ pool: snapshotTransactionPool(wrapped, database.snapshot), useMemorySession: true }))
    const agent = await loginAdmin(app)
    const auditBefore = (await database.pool.query('select count(*)::int as count from operation_logs')).rows
    await agent.patch('/api/plan-amplifications').send({ items: [{ planId: 'PLAN-AMP-ROLLBACK', amplificationPct: 150, expectedRevision: 0 }] }).expect(500)
    const row = (await database.pool.query("select amplification_pct, amplification_revision from customer_plans where id='PLAN-AMP-ROLLBACK'")).rows[0]
    expect(Number(row.amplification_pct)).toBe(100)
    expect(row.amplification_revision).toBe(0)
    expect((await database.pool.query('select count(*)::int as count from operation_logs')).rows).toEqual(auditBefore)
    expect((await database.pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(0)
  })

  it('updates customer plans in stable batches and retires manual bulk deletion', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    // Known zero stock and an explicitly empty schedule make the warning
    // assertion a supply shortage rather than a missing-data condition.
    await pool.query(`insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, balance_date)
      values ('INV-BULK-KNOWN-ZERO', 'WH-001', 'SKU-001', 0, 0, '2026-06-08')`)
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('BULK-EMPTY-SCHEDULE', '2026-06-08', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Bulk empty schedule', '{}'::jsonb, 'fixture-bulk-empty', true, 'USER-ADMIN')`)
    await agent.post('/api/customer-plans').send(planPayload('PLAN-BULK-A', { totalQtyTon: '900000.000' })).expect(201)
    await agent.post('/api/customer-plans').send(planPayload('PLAN-BULK-B', { totalQtyTon: '900000.000' })).expect(201)

    const updated = await agent.post('/api/customer-plans/bulk-update?today=2026-06-09').send({
      ids: ['PLAN-BULK-B', 'PLAN-BULK-A', 'PLAN-BULK-A'],
      patch: { planEndDate: '2026-06-30' },
    }).expect(200)
    expect(updated.body.updatedCount).toBe(2)
    expect(updated.body.rows.map((row: { id: string }) => row.id)).toEqual(['PLAN-BULK-A', 'PLAN-BULK-B'])
    expect(updated.body.forecastWarnings).toHaveLength(1)
    expect(updated.body.forecastWarnings[0].affectedPlanIds).toEqual(['PLAN-BULK-A', 'PLAN-BULK-B'])

    const deleted = await agent.post('/api/customer-plans/bulk-delete').send({
      ids: ['PLAN-BULK-B', 'PLAN-BULK-A', 'PLAN-BULK-A'],
    }).expect(410)
    expect(deleted.body.message).toContain('飞书')
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from customer_plans where id like 'PLAN-BULK-%' and status = 'deleted'",
    )).rows[0]?.count).toBe(0)
    await agent.post('/api/customer-plans/bulk-update').send({ ids: ['PLAN-BULK-A'], patch: {} }).expect(400)
    await agent.post('/api/customer-plans/bulk-update').send({
      ids: ['PLAN-BULK-A'], patch: { customerId: 'CUST-002' },
    }).expect(400)
  })

  it('rolls back an earlier plan write, its audit entry and calculation when a later row fails validation', async () => {
    const testDatabase = await createSnapshotCapableTestPool()
    const pool = testDatabase.pool
    const app = await createListeningTestServer(createApp({
      pool: snapshotTransactionPool(pool, testDatabase.snapshot),
      useMemorySession: true,
    }))
    const agent = await loginAdmin(app)
    await agent.post('/api/customer-plans').send(planPayload('PLAN-BULK-ROLLBACK-A')).expect(201)
    await agent.post('/api/customer-plans').send(planPayload('PLAN-BULK-ROLLBACK-B', {
      planStartDate: '2026-07-20',
      planEndDate: '2026-07-20',
    })).expect(201)
    const calculationCountBefore = (await pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )).rows[0]?.count

    await agent.post('/api/customer-plans/bulk-update').send({
      ids: ['PLAN-BULK-ROLLBACK-B', 'PLAN-BULK-ROLLBACK-A'],
      patch: { planEndDate: '2026-06-25' },
    }).expect(400)

    const rows = await pool.query<{ id: string; plan_end_date: unknown }>(
      `select id, plan_end_date
       from customer_plans
       where id in ('PLAN-BULK-ROLLBACK-A', 'PLAN-BULK-ROLLBACK-B')
       order by id`,
    )
    expect(rows.rows.map((row) => [
      row.id,
      row.plan_end_date instanceof Date
        ? row.plan_end_date.toISOString().slice(0, 10)
        : String(row.plan_end_date).slice(0, 10),
    ])).toEqual([
      ['PLAN-BULK-ROLLBACK-A', '2026-06-20'],
      ['PLAN-BULK-ROLLBACK-B', '2026-07-20'],
    ])
    expect((await pool.query<{ count: number }>(
      `select count(*)::int as count
       from operation_logs
       where action_type = 'update'
         and object_id in ('PLAN-BULK-ROLLBACK-A', 'PLAN-BULK-ROLLBACK-B')`,
    )).rows[0]?.count).toBe(0)
    expect((await pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )).rows[0]?.count).toBe(calculationCountBefore)
  })

  it('rejects selections larger than the server batch limit before doing any work', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const ids = Array.from({ length: 201 }, (_, index) => `ORDER-LIMIT-${index}`)
    await agent.post('/api/customer-orders/bulk-update').send({ ids, patch: { remark: '超限' } }).expect(400)
    await agent.post('/api/inventories/bulk-align').send({
      reason: '超限',
      rows: ids.map((id) => ({ id, warehouseId: 'WH-001', productId: id, onHandQtyTon: '1.000' })),
    }).expect(400)
  })

  it('aligns and deletes inventory batches while preserving a zero deletion snapshot and auditable old value', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    for (const [id, warehouseId] of [['INV-BULK-A', 'WH-001'], ['INV-BULK-B', 'WH-003']]) {
      await agent.post('/api/inventories').send({
        id, warehouseId, productId: 'SKU-001', onHandQtyTon: '10.000', balanceDate: '2026-06-01',
      }).expect(201)
    }

    await agent.post('/api/inventories/bulk-align').send({
      reason: '批量盘点', balanceDate: '2026-06-02',
      rows: [
        { id: 'INV-BULK-B', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: '18.000' },
        { id: 'INV-BULK-A', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '12.000' },
      ],
    }).expect(200).expect((response) => {
      expect(response.body.updatedCount).toBe(2)
      expect(response.body.calculation.calculationRunId).toBeTruthy()
    })
    await agent.post('/api/inventories/bulk-align').send({
      reason: '重复桶', rows: [
        { warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '12.000' },
        { warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '13.000' },
      ],
    }).expect(400)

    await agent.post('/api/inventories/bulk-delete').send({
      ids: ['INV-BULK-B', 'INV-BULK-A', 'INV-BULK-A'],
    }).expect(200).expect((response) => expect(response.body.deletedCount).toBe(2))
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where source = 'manual_deletion' and reason = '删除当前库存记录'",
    )).rows[0]?.count).toBe(2)
    const audit = await pool.query<{ old_value: { id: string } | null }>(
      "select old_value from operation_logs where object_id = 'INV-BULK-A' and action_type = 'delete' order by created_at desc limit 1",
    )
    expect(audit.rows[0]?.old_value).toMatchObject({ id: 'INV-BULK-A' })

    await agent.post('/api/inventories').send({
      id: 'INV-BULK-ALLOCATED', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '10.000',
      allocatedQtyTon: '1.000', balanceDate: '2026-06-03',
    }).expect(201)
    await agent.post('/api/inventories/bulk-delete').send({ ids: ['INV-BULK-ALLOCATED'] }).expect(400)
    expect((await pool.query("select 1 from inventories where id = 'INV-BULK-ALLOCATED'")).rowCount).toBe(1)
  })

  it('rolls back an earlier inventory alignment, snapshot and audit when a later bucket is invalid', async () => {
    const testDatabase = await createSnapshotCapableTestPool()
    const pool = testDatabase.pool
    const app = await createListeningTestServer(createApp({
      pool: snapshotTransactionPool(pool, testDatabase.snapshot),
      useMemorySession: true,
    }))
    const agent = await loginAdmin(app)
    await agent.post('/api/inventories').send({
      id: 'INV-BULK-ROLLBACK-A', warehouseId: 'WH-001', productId: 'SKU-001',
      onHandQtyTon: '10.000', balanceDate: '2026-06-01',
    }).expect(201)
    await agent.post('/api/inventories').send({
      id: 'INV-BULK-ROLLBACK-B', warehouseId: 'WH-003', productId: 'SKU-001',
      onHandQtyTon: '10.000', allocatedQtyTon: '5.000', balanceDate: '2026-06-01',
    }).expect(201)
    const calculationCountBefore = (await pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )).rows[0]?.count

    await agent.post('/api/inventories/bulk-align').send({
      reason: '批量回滚测试',
      balanceDate: '2026-06-02',
      rows: [
        { id: 'INV-BULK-ROLLBACK-B', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: '1.000' },
        { id: 'INV-BULK-ROLLBACK-A', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '12.000' },
      ],
    }).expect(400)

    expect((await pool.query<{ id: string; on_hand_qty_ton: string }>(
      `select id, on_hand_qty_ton
       from inventories
       where id in ('INV-BULK-ROLLBACK-A', 'INV-BULK-ROLLBACK-B')
       order by id`,
    )).rows.map((row) => [row.id, Number(row.on_hand_qty_ton)])).toEqual([
      ['INV-BULK-ROLLBACK-A', 10],
      ['INV-BULK-ROLLBACK-B', 10],
    ])
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where reason = '批量回滚测试'",
    )).rows[0]?.count).toBe(0)
    expect((await pool.query<{ count: number }>(
      `select count(*)::int as count
       from operation_logs
       where action_type = 'inventory_manual_alignment'
         and object_id in ('INV-BULK-ROLLBACK-A', 'INV-BULK-ROLLBACK-B')`,
    )).rows[0]?.count).toBe(0)
    expect((await pool.query<{ count: number }>(
      'select count(*)::int as count from calculation_runs',
    )).rows[0]?.count).toBe(calculationCountBefore)
  })
})
