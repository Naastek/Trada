import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSnapshotCapableTestPool, createTestPool } from '../fixtures/testDb.js'
import { createCustomerPlan, updateCustomerPlan } from '../../server/modules/customerPlan/customerPlanService.js'
import { createCustomerOrder, updateCustomerOrder } from '../../server/modules/actualPickup/actualPickupService.js'

beforeEach(() => { vi.stubEnv('FOLIO_MANAGED_SOURCES_PATH', ''); vi.stubEnv('FOLIO_API_BASE_URL', ''); vi.stubEnv('FOLIO_SERVICE_TOKEN', '') })
afterEach(() => vi.unstubAllEnvs())
const planInput = (id: string) => ({ id, customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-09-20', planEndDate: '2026-09-20', totalQtyTon: '16.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] })
const snapshot = async (pool: Awaited<ReturnType<typeof createTestPool>>, table: string, id: string) => (await pool.query<{ fields: Record<string, unknown>; references: unknown[] }>('select fields,"references" from folio_business_snapshots where source_table=$1 and source_record_id=$2', [table, id])).rows[0]

it('retains first-saved labels and split identity through full-payload quantity updates; new plans use new labels', async () => {
  const pool = await createTestPool(true)
  const plan = await createCustomerPlan(pool, 'USER-ADMIN', planInput('QA-PIN-1'))
  const old = await snapshot(pool, 'customer_plans', plan.id)
  const oldSplit = await snapshot(pool, 'customer_plan_splits', plan.splits[0].id)
  await pool.query("update customers set customer_name='QA 新客户名' where id='CUST-001'")
  await pool.query("update products set product_name='QA 新产品名' where id='SKU-001'")
  await pool.query("update warehouses set warehouse_name='QA 新仓库名' where id='WH-001'")
  const updated = await updateCustomerPlan(pool, 'USER-ADMIN', plan.id, { ...planInput(plan.id), totalQtyTon: '32.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '32.000' }] })
  expect(updated.splits[0].id).toBe(plan.splits[0].id)
  expect(await snapshot(pool, 'customer_plans', plan.id)).toEqual(old)
  expect(await snapshot(pool, 'customer_plan_splits', plan.splits[0].id)).toEqual(oldSplit)
  const next = await createCustomerPlan(pool, 'USER-ADMIN', planInput('QA-PIN-2'))
  expect((await snapshot(pool, 'customer_plans', next.id)).fields).toMatchObject({ customerName: 'QA 新客户名', productName: 'QA 新产品名' })
  expect((await snapshot(pool, 'customer_plan_splits', next.splits[0].id)).fields.warehouseName).toBe('QA 新仓库名')
})

it('reselects only changed identities and retains the full prior snapshot in the operation audit', async () => {
  const pool = await createTestPool(true)
  const plan = await createCustomerPlan(pool, 'USER-ADMIN', planInput('QA-RESELECT'))
  const before = await snapshot(pool, 'customer_plan_splits', plan.splits[0].id)
  await pool.query("update customers set customer_name='QA 不应换新的客户名' where id='CUST-001'")
  await pool.query("update warehouses set warehouse_name='QA 新选仓库' where id='WH-003'")
  await updateCustomerPlan(pool, 'USER-ADMIN', plan.id, { splits: [{ id: plan.splits[0].id, warehouseId: 'WH-003', splitQtyTon: '16.000' }] })
  const after = await snapshot(pool, 'customer_plan_splits', plan.splits[0].id)
  expect(after.fields).toMatchObject({ customerName: before.fields.customerName, warehouseId: 'WH-003', warehouseName: 'QA 新选仓库' })
  const audit = (await pool.query<{ old_value: { fields: unknown }; new_value: { fields: unknown } }>("select old_value,new_value from operation_logs where object_type='folio_business_reference' and object_id=$1", [plan.splits[0].id])).rows[0]
  expect(audit.old_value.fields).toEqual(before.fields)
  expect(audit.new_value.fields).toEqual(after.fields)
})

it('does not fabricate version snapshots when ordinary updates touch legacy plans', async () => {
  const pool = await createTestPool(true)
  await pool.query("insert into customer_plans (id,customer_id,product_id,plan_start_date,plan_end_date,total_qty_ton,total_box_qty,source,status) values ('QA-LEGACY','CUST-001','SKU-001','2026-09-20','2026-09-20',16,1000,'manual','active')")
  await pool.query("insert into customer_plan_splits (id,plan_id,customer_id,warehouse_id,product_id,split_qty_ton,split_box_qty) values ('QA-LEGACY-SPLIT','QA-LEGACY','CUST-001','WH-001','SKU-001',16,1000)")
  await updateCustomerPlan(pool, 'USER-ADMIN', 'QA-LEGACY', { planEndDate: '2026-09-21' })
  expect(await snapshot(pool, 'customer_plans', 'QA-LEGACY')).toBeUndefined()
  expect(await snapshot(pool, 'customer_plan_splits', 'QA-LEGACY-SPLIT')).toBeUndefined()
})

it('keeps order references on a normal update and audits an explicit warehouse change', async () => {
  const pool = await createTestPool(true)
  const order = await createCustomerOrder(pool, 'USER-ADMIN', { id: 'QA-ORDER-PIN', customerId: 'CUST-001', productId: 'SKU-001', warehouseId: 'WH-001', arrivalDate: '2026-09-20', boxQty: 1 })
  const before = await snapshot(pool, 'actual_pickups', order.id)
  await pool.query("update customers set customer_name='QA 更新客户' where id='CUST-001'")
  await updateCustomerOrder(pool, 'USER-ADMIN', order.id, { customerId: 'CUST-001', productId: 'SKU-001', warehouseId: 'WH-001', boxQty: 2 })
  expect(await snapshot(pool, 'actual_pickups', order.id)).toEqual(before)
  await updateCustomerOrder(pool, 'USER-ADMIN', order.id, { warehouseId: 'WH-003' })
  expect((await snapshot(pool, 'actual_pickups', order.id)).fields).toMatchObject({ warehouseId: 'WH-003', customerName: before.fields.customerName })
  expect((await pool.query("select id from operation_logs where object_type='folio_business_reference' and object_id=$1", [order.id])).rows).toHaveLength(1)
})

it('rolls back a new business record when its Core PG Folio record is archived', async () => {
  const fixture = await createSnapshotCapableTestPool(true)
  const pool = fixture.pool
  await pool.query('create schema if not exists folio')
  await pool.query(`create table if not exists folio.records (id text primary key, kind text not null, version integer not null default 1, availability text not null, fields jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now())`)
  await pool.query(`insert into folio.records(id, kind, availability) values('CUST-001', 'groups', 'archived')`)
  const checkpoint = fixture.snapshot()
  const events: string[] = []
  const connect = pool.connect.bind(pool)
  pool.connect = async () => {
    const client = await connect()
    const query = client.query.bind(client)
    client.query = async (sql, values) => {
      events.push(sql.trim().toLowerCase())
      const result = await query(sql, values)
      if (sql.trim().toLowerCase() === 'rollback') checkpoint.restore()
      return result
    }
    return client
  }
  await expect(createCustomerPlan(pool, 'USER-ADMIN', planInput('QA-ROLLBACK'))).rejects.toMatchObject({ status: 400 })
  expect(events).toContain('rollback')
  expect(events).not.toContain('commit')
  expect((await pool.query("select id from customer_plans where id='QA-ROLLBACK'")).rows).toEqual([])
  expect((await pool.query("select id from customer_plan_splits where plan_id='QA-ROLLBACK'")).rows).toEqual([])
  expect((await pool.query("select id from folio_business_snapshots where source_record_id='QA-ROLLBACK'")).rows).toEqual([])
})
