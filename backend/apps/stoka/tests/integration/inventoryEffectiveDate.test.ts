// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import { createApp } from '../../server/createApp'
import { currentShanghaiDate } from '../../server/modules/inventory/inventoryEffectiveDateService'
import { upsertInventory } from '../../server/modules/inventory/inventoryService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

async function login(app: Parameters<typeof request.agent>[0], username = 'admin') {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({
    username,
    password: username === 'admin' ? TEST_ONLY_PASSWORDS.admin : TEST_ONLY_PASSWORDS.compatibleUser,
  }).expect(200)
  return agent
}

function emptyQueryResult<T extends QueryResultRow>(): QueryResult<T> {
  return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] } as QueryResult<T>
}

function snapshotTransactionPool(pool: Queryable, snapshot: () => { restore: () => void }): TransactionCapable {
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

async function createInventory(
  agent: request.SuperAgentTest,
  id: string,
  warehouseId: string,
  overrides: Record<string, unknown> = {},
) {
  await agent.post('/api/inventories').send({
    id,
    warehouseId,
    productId: 'SKU-001',
    onHandQtyTon: '10.000',
    allocatedQtyTon: '2.000',
    frozenQtyTon: '1.000',
    safetyStockQtyTon: '0.500',
    balanceDate: '2026-09-03',
    ...overrides,
  }).expect(201)
}

async function expectedRows(agent: request.SuperAgentTest, ids: string[]) {
  const response = await agent.get('/api/inventories').expect(200)
  const rowsById = new Map(response.body.rows.map((row: {
    id: string
    update_time: string
    balance_date: string | null
  }) => [row.id, row]))
  return ids.map((id) => {
    const row = rowsById.get(id)
    if (!row) throw new Error(`Missing inventory ${id} from current-inventory response`)
    return { id, updateTime: row.update_time, balanceDate: row.balance_date }
  })
}

describe('Stoka inventory effective-date corrections', () => {
  it('uses the Asia/Shanghai business day at the UTC midnight boundary', () => {
    expect(currentShanghaiDate(new Date('2026-09-07T15:59:59.999Z'))).toBe('2026-09-07')
    expect(currentShanghaiDate(new Date('2026-09-07T16:00:00.000Z'))).toBe('2026-09-08')
  })

  it('requires inventory-write permission and rejects malformed, future or unreasoned corrections', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app)
    await createInventory(admin, 'INV-DATE-PERM', 'WH-001')

    await request(app).post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-PERM'], balanceDate: '2026-09-02', reason: '未登录',
    }).expect(401)
    const reader = await login(app, 'jessie')
    await pool.query("update users set role = 'key_account' where username = 'jessie'")
    await reader.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-PERM'], balanceDate: '2026-09-02', reason: '无写入权限',
    }).expect(403)

    for (const body of [
      { ids: ['INV-DATE-PERM'], balanceDate: '2026-02-30', reason: '日期错误' },
      { ids: ['INV-DATE-PERM'], balanceDate: '20260902', reason: '格式错误' },
      { ids: ['INV-DATE-PERM'], balanceDate: '2999-01-01', reason: '未来日期' },
      { ids: ['INV-DATE-PERM'], balanceDate: '2026-09-02', reason: '  ' },
      { ids: ['INV-DATE-PERM'], balanceDate: '2026-09-02', reason: 'x'.repeat(501) },
    ]) {
      await admin.post('/api/inventories/bulk-effective-date').send(body).expect(400)
    }
    expect((await pool.query<{ balance_date: string }>(
      "select to_char(balance_date, 'YYYY-MM-DD') as balance_date from inventories where id = 'INV-DATE-PERM'",
    )).rows[0]?.balance_date).toBe('2026-09-03')
  })

  it('deduplicates selections, preserves quantities and creates a dated correction snapshot plus auditable old and new dates', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-A', 'WH-001')
    await createInventory(agent, 'INV-DATE-B', 'WH-003', { onHandQtyTon: '25.000', allocatedQtyTon: '5.000' })

    const response = await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-B', 'INV-DATE-A', 'INV-DATE-A'],
      expectedRows: await expectedRows(agent, ['INV-DATE-B', 'INV-DATE-A']),
      balanceDate: '2026-09-02',
      reason: '补录 9 月 2 日盘点数据',
    }).expect(200)
    expect(response.body.updatedCount).toBe(2)
    expect(response.body.rows.map((row: { id: string }) => row.id)).toEqual(['INV-DATE-A', 'INV-DATE-B'])
    expect(response.body.calculation.calculationRunId).toBeTruthy()

    const inventories = await pool.query<{
      id: string
      on_hand_qty_ton: string
      allocated_qty_ton: string
      frozen_qty_ton: string
      safety_stock_qty_ton: string
      update_source: string
      balance_date: string
    }>(
      `select id,
              on_hand_qty_ton,
              allocated_qty_ton,
              frozen_qty_ton,
              safety_stock_qty_ton,
              update_source,
              to_char(balance_date, 'YYYY-MM-DD') as balance_date
       from inventories
       where id in ('INV-DATE-A', 'INV-DATE-B')
       order by id`,
    )
    expect(inventories.rows.map((row) => [
      row.id,
      Number(row.on_hand_qty_ton),
      Number(row.allocated_qty_ton),
      Number(row.frozen_qty_ton),
      Number(row.safety_stock_qty_ton),
      row.update_source,
      row.balance_date,
    ])).toEqual([
      ['INV-DATE-A', 10, 2, 1, 0.5, 'manual', '2026-09-02'],
      ['INV-DATE-B', 25, 5, 1, 0.5, 'manual', '2026-09-02'],
    ])
    expect((await pool.query<{
      on_hand_qty_ton: string
      allocated_qty_ton: string
      frozen_qty_ton: string
      safety_stock_qty_ton: string
      balance_date: string
      source: string
      reason: string
    }>(
      `select on_hand_qty_ton,
              allocated_qty_ton,
              frozen_qty_ton,
              safety_stock_qty_ton,
              to_char(balance_date, 'YYYY-MM-DD') as balance_date,
              source,
              reason
       from inventory_snapshots
       where warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and source = 'manual_date_correction'`,
    )).rows).toEqual([{
      on_hand_qty_ton: 10,
      allocated_qty_ton: 2,
      frozen_qty_ton: 1,
      safety_stock_qty_ton: 0.5,
      balance_date: '2026-09-02',
      source: 'manual_date_correction',
      reason: '补录 9 月 2 日盘点数据',
    }])
    expect((await pool.query<{ count: number }>(
      `select count(*)::int as count
       from inventory_snapshots
       where warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and balance_date = '2026-09-03'
         and superseded_at is not null`,
    )).rows[0]?.count).toBe(1)
    expect((await pool.query<{ old_value: { balanceDate: string }; new_value: { balanceDate: string }; reason: string }>(
      `select old_value, new_value, reason
       from operation_logs
       where object_id = 'INV-DATE-A'
         and action_type = 'inventory_effective_date_correction'`,
    )).rows[0]).toMatchObject({
      old_value: { balanceDate: '2026-09-03' },
      new_value: { balanceDate: '2026-09-02' },
      reason: '补录 9 月 2 日盘点数据',
    })
  })

  it('rejects an over-limit selection and rolls back the complete correction when any current inventory is missing', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-ROLLBACK', 'WH-001')

    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-ROLLBACK', 'INV-DATE-MISSING'],
      expectedRows: [
        ...(await expectedRows(agent, ['INV-DATE-ROLLBACK'])),
        { id: 'INV-DATE-MISSING', updateTime: '2026-09-03T00:00:00.000Z', balanceDate: '2026-09-03' },
      ],
      balanceDate: '2026-09-02',
      reason: '不应部分更正',
    }).expect(404)
    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: Array.from({ length: 201 }, (_, index) => `INV-DATE-LIMIT-${index}`),
      balanceDate: '2026-09-02',
      reason: '超出批量上限',
    }).expect(400)

    expect((await pool.query<{ balance_date: string }>(
      "select to_char(balance_date, 'YYYY-MM-DD') as balance_date from inventories where id = 'INV-DATE-ROLLBACK'",
    )).rows[0]?.balance_date).toBe('2026-09-03')
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where source = 'manual_date_correction'",
    )).rows[0]?.count).toBe(0)
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where action_type = 'inventory_effective_date_correction'",
    )).rows[0]?.count).toBe(0)
  })

  it('rolls back all corrected dates, snapshots and audit records when automatic recalculation fails', async () => {
    const database = await createSnapshotCapableTestPool()
    await upsertInventory(database.pool, 'USER-ADMIN', {
      id: 'INV-DATE-CALC-ROLLBACK', warehouseId: 'WH-001', productId: 'SKU-001',
      onHandQtyTon: '10.000', balanceDate: '2026-09-03',
    })
    const failingPool: Queryable = {
      query: (text, values) => {
        if (/insert into calculation_runs/i.test(text)) throw new Error('Injected effective-date calculation failure')
        return database.pool.query(text, values)
      },
    }
    const app = await createListeningTestServer(createApp({
      pool: snapshotTransactionPool(failingPool, database.snapshot),
      useMemorySession: true,
    }))
    const agent = await login(app)

    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-CALC-ROLLBACK'],
      expectedRows: await expectedRows(agent, ['INV-DATE-CALC-ROLLBACK']),
      balanceDate: '2026-09-02',
      reason: '计算失败不得落库',
    }).expect(500)

    expect((await database.pool.query<{ balance_date: string }>(
      "select to_char(balance_date, 'YYYY-MM-DD') as balance_date from inventories where id = 'INV-DATE-CALC-ROLLBACK'",
    )).rows[0]?.balance_date).toBe('2026-09-03')
    expect((await database.pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where source = 'manual_date_correction'",
    )).rows[0]?.count).toBe(0)
    expect((await database.pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where action_type = 'inventory_effective_date_correction'",
    )).rows[0]?.count).toBe(0)
  })

  it('rejects a stale dialog version after a later inventory update without changing its new quantity or date', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-VERSION', 'WH-001')
    const dialogVersion = await expectedRows(agent, ['INV-DATE-VERSION'])
    await agent.post('/api/inventories').send({
      id: 'INV-DATE-VERSION', warehouseId: 'WH-001', productId: 'SKU-001',
      onHandQtyTon: '16.000', allocatedQtyTon: '2.000', frozenQtyTon: '1.000', safetyStockQtyTon: '0.500',
      balanceDate: '2026-09-04',
    }).expect(201)
    await pool.query(
      "update inventories set update_time = '2026-09-04T12:00:00.000Z', updated_at = '2026-09-04T12:00:00.000Z' where id = 'INV-DATE-VERSION'",
    )

    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-VERSION'],
      expectedRows: dialogVersion,
      balanceDate: '2026-09-02',
      reason: '旧弹窗不能覆盖新导入库存',
    }).expect(409)

    expect((await pool.query<{ on_hand_qty_ton: string; balance_date: string }>(
      `select on_hand_qty_ton,
              to_char(balance_date, 'YYYY-MM-DD') as balance_date
       from inventories
       where id = 'INV-DATE-VERSION'`,
    )).rows[0]).toEqual({ on_hand_qty_ton: 16, balance_date: '2026-09-04' })
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where source = 'manual_date_correction'",
    )).rows[0]?.count).toBe(0)
  })

  it('corrects stale and exception inventory records without changing their state', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-STALE', 'WH-001', { status: 'stale' })
    await createInventory(agent, 'INV-DATE-EXCEPTION', 'WH-003', { status: 'exception' })

    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-EXCEPTION', 'INV-DATE-STALE'],
      expectedRows: await expectedRows(agent, ['INV-DATE-EXCEPTION', 'INV-DATE-STALE']),
      balanceDate: '2026-09-02',
      reason: '纠正历史库存有效日期',
    }).expect(200)
    expect((await pool.query<{ id: string; status: string; balance_date: string }>(
      `select id, status, to_char(balance_date, 'YYYY-MM-DD') as balance_date
       from inventories
       where id in ('INV-DATE-STALE', 'INV-DATE-EXCEPTION')
       order by id`,
    )).rows).toEqual([
      { id: 'INV-DATE-EXCEPTION', status: 'exception', balance_date: '2026-09-02' },
      { id: 'INV-DATE-STALE', status: 'stale', balance_date: '2026-09-02' },
    ])
  })

  it('supersedes the prior correction only when its audit proves that it belongs to the same inventory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-SECOND', 'WH-001')
    const first = await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-SECOND'],
      expectedRows: await expectedRows(agent, ['INV-DATE-SECOND']),
      balanceDate: '2026-09-02',
      reason: '第一次纠正',
    }).expect(200)
    const firstCorrectionSnapshotId = first.body.rows[0].inventorySnapshotId as string
    const second = await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-SECOND'],
      expectedRows: await expectedRows(agent, ['INV-DATE-SECOND']),
      balanceDate: '2026-09-01',
      reason: '第二次纠正',
    }).expect(200)
    expect(second.body.rows[0]).toMatchObject({ supersededSnapshotId: firstCorrectionSnapshotId })
    expect((await pool.query<{ id: string; superseded: boolean }>(
      `select id, superseded_at is not null as superseded
       from inventory_snapshots
       where warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
       order by snapshot_at, id`,
    )).rows).toEqual(expect.arrayContaining([
      { id: firstCorrectionSnapshotId, superseded: true },
      { id: second.body.rows[0].inventorySnapshotId, superseded: false },
    ]))
    expect((await pool.query<{ new_value: { inventorySnapshotId: string; supersededSnapshotId: string } }>(
      `select new_value
       from operation_logs
       where object_id = 'INV-DATE-SECOND'
         and action_type = 'inventory_effective_date_correction'
       order by created_at desc
       limit 1`,
    )).rows[0]?.new_value).toMatchObject({
      inventorySnapshotId: second.body.rows[0].inventorySnapshotId,
      supersededSnapshotId: firstCorrectionSnapshotId,
    })
  })

  it('allows a legacy first correction only when the inventory bucket has no snapshot history', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-LEGACY', 'WH-001')
    await pool.query("delete from inventory_snapshots where warehouse_id = 'WH-001' and product_id = 'SKU-001'")

    const response = await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-LEGACY'],
      expectedRows: await expectedRows(agent, ['INV-DATE-LEGACY']),
      balanceDate: '2026-09-02',
      reason: '补齐旧系统未留快照的库存日期',
    }).expect(200)
    expect(response.body.rows[0]).toMatchObject({ legacySnapshotMissing: true, supersededSnapshotId: null })
    expect((await pool.query<{ new_value: { legacySnapshotMissing: boolean; supersededSnapshotId: null } }>(
      `select new_value
       from operation_logs
       where object_id = 'INV-DATE-LEGACY'
         and action_type = 'inventory_effective_date_correction'`,
    )).rows[0]?.new_value).toMatchObject({ legacySnapshotMissing: true, supersededSnapshotId: null })
  })

  it('rolls back when the latest active snapshot cannot prove the same inventory version or is referenced by actual entry', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-MISMATCH', 'WH-001')
    await pool.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, snapshot_at, source)
       values ('IS-DATE-MISMATCH', 'WH-001', 'SKU-001', 11, 2, 1, 0.5, '2026-09-03', '2030-01-01T00:00:00.000Z', 'manual')`,
    )
    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-MISMATCH'],
      expectedRows: await expectedRows(agent, ['INV-DATE-MISMATCH']),
      balanceDate: '2026-09-02',
      reason: '不能猜测历史快照',
    }).expect(409)
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from inventory_snapshots where source = 'manual_date_correction'",
    )).rows[0]?.count).toBe(0)

    await createInventory(agent, 'INV-DATE-SHIP-REF', 'WH-003')
    const candidate = await pool.query<{ id: string }>(
      `select id
       from inventory_snapshots
       where warehouse_id = 'WH-003'
         and product_id = 'SKU-001'
       order by snapshot_at desc, id desc
       limit 1`,
    )
    await pool.query(
      `insert into shipments
        (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
         expected_available_date, inventory_entry_snapshot_id)
       values ('SHIP-DATE-REF', 'SHIP-DATE-REF', 'SKU-001', 10, '上海港', 'WH-003', '2026-09-10', $1)`,
      [candidate.rows[0]?.id],
    )
    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-SHIP-REF'],
      expectedRows: await expectedRows(agent, ['INV-DATE-SHIP-REF']),
      balanceDate: '2026-09-02',
      reason: '实际入库快照不可替代',
    }).expect(409)
    expect((await pool.query<{ balance_date: string }>(
      "select to_char(balance_date, 'YYYY-MM-DD') as balance_date from inventories where id = 'INV-DATE-SHIP-REF'",
    )).rows[0]?.balance_date).toBe('2026-09-03')
  })

  it('rejects a bucket with only superseded history instead of treating it as a legacy record', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await login(app)
    await createInventory(agent, 'INV-DATE-ALL-SUPERSEDED', 'WH-001')
    await pool.query("update inventory_snapshots set superseded_at = now() where warehouse_id = 'WH-001' and product_id = 'SKU-001'")
    await agent.post('/api/inventories/bulk-effective-date').send({
      ids: ['INV-DATE-ALL-SUPERSEDED'],
      expectedRows: await expectedRows(agent, ['INV-DATE-ALL-SUPERSEDED']),
      balanceDate: '2026-09-02',
      reason: '已有历史不得降级为 legacy',
    }).expect(409)
  })
})
