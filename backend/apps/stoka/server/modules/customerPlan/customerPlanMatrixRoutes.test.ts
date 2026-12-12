// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { stokaBusinessDate } from '../../shared/dates.js'
import { createSeededTestApp } from '../../../tests/fixtures/testApp.js'
import { TEST_ONLY_PASSWORDS } from '../../../tests/fixtures/testCredentials.js'
import { addMonths, parseMonthKey } from './customerPlanMatrixService.js'

async function login(app: Parameters<typeof request.agent>[0], username: string) {
  const agent = request.agent(app)
  const password = username === 'admin' ? TEST_ONLY_PASSWORDS.admin : TEST_ONLY_PASSWORDS.compatibleUser
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('customer plan matrix routes', () => {
  it('supports natural-month matrix reads, saves in boxes/tons, preserves amplification and locks past months', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin')

    const today = stokaBusinessDate()
    const current = parseMonthKey(today.slice(0, 7))!
    const pastMonth = addMonths(current.year, current.month, -1)
    const nextMonth = addMonths(current.year, current.month, 1)
    const thirdMonth = addMonths(current.year, current.month, 2)

    // Seed a past-month historical plan that must remain untouched
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, status)
       values ($1, 'CUST-001', 'SKU-001', $2, $3, '16.000', 1000, 'manual', 'active')`,
      ['PLAN-HIST-PAST', pastMonth.startDate, pastMonth.endDate],
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT-HIST-PAST', 'PLAN-HIST-PAST', 'CUST-001', 'WH-001', 'SKU-001', '16.000', 1000)`,
    )

    // 1. Rejects missing customerId
    await admin.get('/api/customer-plan-matrix').expect(400)

    // 2. Loads matrix for CUST-001; past month is excluded from editable columns
    const initial = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    expect(initial.body.currentMonth).toBe(current.key)
    expect(initial.body.customer.id).toBe('CUST-001')
    expect(initial.body.permissions).toEqual({ canReadPlans: true, canWritePlans: true })
    const sku = initial.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    expect(sku).toBeTruthy()
    expect(typeof sku.matrixVersion).toBe('string')
    expect(sku.matrixVersion.length).toBeGreaterThan(0)
    expect(sku.months[0].key).toBe(current.key)
    expect(sku.months.some((m: { key: string }) => m.key === pastMonth.key)).toBe(false)
    expect(sku.earliestHistoryMonth).toBe(pastMonth.key)
    const initialWh1 = sku.rows.find((r: { warehouseId: string }) => r.warehouseId === 'WH-001')
    expect(initialWh1.cellsByMonth[pastMonth.key]).toEqual({ boxQty: 1000, qtyTon: '16.000' })

    // 3. Rejects saving a past month
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [pastMonth.key],
        cells: [{ warehouseId: 'WH-001', month: pastMonth.key, boxQty: 200 }],
      })
      .expect(400)

    // 4. Rejects non-whole-box tonnage (SKU-001 is 16kg/box)
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [nextMonth.key],
        cells: [{ warehouseId: 'WH-001', month: nextMonth.key, qtyTon: '0.005' }],
      })
      .expect(400)

    // 5. Creates plans for current & nextMonth (mixing boxQty and qtyTon) and triggers automatic calculation
    const saveRes = await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [current.key, nextMonth.key, thirdMonth.key],
        cells: [
          { warehouseId: 'WH-001', month: current.key, boxQty: 500 },
          { warehouseId: 'WH-001', month: nextMonth.key, qtyTon: '16.000' },
        ],
      })
    expect(saveRes.status, JSON.stringify(saveRes.body)).toBe(200)
    expect(saveRes.body.createdCount).toBe(2)
    expect(saveRes.body.calculation?.calculationRunId).toBeTruthy()

    // Verify matrix read reflects saved quantities (SKU-001 is 16kg/box)
    const afterSave = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const skuAfter = afterSave.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    expect(skuAfter.matrixVersion).not.toBe(sku.matrixVersion)
    const wh1 = skuAfter.rows.find((r: { warehouseId: string }) => r.warehouseId === 'WH-001')
    expect(wh1.cellsByMonth[current.key]).toEqual({ boxQty: 500, qtyTon: '8.000' })
    expect(wh1.cellsByMonth[nextMonth.key]).toEqual({ boxQty: 1000, qtyTon: '16.000' })
    expect(wh1.cellsByMonth[thirdMonth.key]).toBeUndefined()

    // 6. Set Shared Plan Amplification on current month plan, then update quantity via matrix -> amplification_pct must stay intact!
    const currentPlanRow = (await pool.query<{ id: string }>(
      `select id from customer_plans where customer_id = 'CUST-001' and product_id = 'SKU-001' and plan_start_date = $1 and status <> 'deleted'`,
      [current.startDate],
    )).rows[0]
    await pool.query('update customer_plans set amplification_pct = 135.00 where id = $1', [currentPlanRow.id])

    const afterAmp = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const skuAfterAmp = afterAmp.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')

    const updateRes = await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: skuAfterAmp.matrixVersion,
        months: [current.key, nextMonth.key],
        cells: [
          { warehouseId: 'WH-001', month: current.key, boxQty: 800 },
          // Explicit empty for nextMonth -> soft deletes nextMonth plan
        ],
      })
      .expect(200)
    expect(updateRes.body.updatedCount).toBe(1)
    expect(updateRes.body.deletedCount).toBe(1)

    const updatedCurrent = (await pool.query<{ total_box_qty: number; amplification_pct: string; amplification_revision: number }>(
      'select total_box_qty, amplification_pct, amplification_revision from customer_plans where id = $1',
      [currentPlanRow.id],
    )).rows[0]
    expect(Number(updatedCurrent.total_box_qty)).toBe(800)
    expect(Number(updatedCurrent.amplification_pct)).toBe(135)
    expect(Number(updatedCurrent.amplification_revision)).toBeGreaterThan(0)

    // Historical past month plan is completely untouched
    const pastPlan = (await pool.query<{ status: string; total_box_qty: number }>(
      "select status, total_box_qty from customer_plans where id = 'PLAN-HIST-PAST'",
    )).rows[0]
    expect(pastPlan).toEqual({ status: 'active', total_box_qty: 1000 })
  })

  it('rejects stale concurrent drafts with 409 (including originally empty months and packaging changes)', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin')
    const current = parseMonthKey(stokaBusinessDate().slice(0, 7))!
    const month1 = addMonths(current.year, current.month, 1)
    const month2 = addMonths(current.year, current.month, 2)

    // User A and User B both load the same initial version (both month1 and month2 are empty)
    const initial = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const staleVersion = initial.body.products.find((p: { productId: string }) => p.productId === 'SKU-001').matrixVersion

    // User A edits month1 and saves
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: staleVersion,
        months: [month1.key],
        cells: [{ warehouseId: 'WH-001', month: month1.key, boxQty: 400 }],
      })
      .expect(200)

    // User B tries to save month2 with staleVersion -> must get 409 and NOT overwrite month1
    const conflictRes = await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: staleVersion,
        months: [month1.key, month2.key],
        cells: [{ warehouseId: 'WH-001', month: month2.key, boxQty: 300 }],
      })
      .expect(409)
    expect(conflictRes.body.code).toBe('STOKA_PLAN_MATRIX_CONFLICT')

    // Confirm month1 still has User A's 400 boxes
    const afterConflict = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const skuNow = afterConflict.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    const wh1 = skuNow.rows.find((r: { warehouseId: string }) => r.warehouseId === 'WH-001')
    expect(wh1.cellsByMonth[month1.key]).toEqual({ boxQty: 400, qtyTon: '6.400' })
    expect(wh1.cellsByMonth[month2.key]).toBeUndefined()

    // Packaging weight change invalidates version too
    await pool.query("update products set box_weight_kg = '20.000' where id = 'SKU-001'")
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: skuNow.matrixVersion,
        months: [month2.key],
        cells: [{ warehouseId: 'WH-001', month: month2.key, boxQty: 100 }],
      })
      .expect(409)
  })

  it('locks multi-plan months and hidden-warehouse months read-only without losing amplification or splits', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin')
    const current = parseMonthKey(stokaBusinessDate().slice(0, 7))!
    const multiMonth = addMonths(current.year, current.month, 1)
    const hiddenWhMonth = addMonths(current.year, current.month, 2)
    const editableMonth = addMonths(current.year, current.month, 3)

    // Seed two independent plans in multiMonth with different amplification ratios (100% and 150%)
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, amplification_pct, source, status)
       values
        ('PLAN-MULTI-1', 'CUST-001', 'SKU-001', $1, $2, '1.600', 100, 100.00, 'manual', 'active'),
        ('PLAN-MULTI-2', 'CUST-001', 'SKU-001', $1, $2, '1.600', 100, 150.00, 'manual', 'active')`,
      [multiMonth.startDate, multiMonth.endDate],
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values
        ('SPLIT-MULTI-1', 'PLAN-MULTI-1', 'CUST-001', 'WH-001', 'SKU-001', '1.600', 100),
        ('SPLIT-MULTI-2', 'PLAN-MULTI-2', 'CUST-001', 'WH-001', 'SKU-001', '1.600', 100)`,
    )

    // Seed an inactive warehouse with a split in hiddenWhMonth
    await pool.query(
      `insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
       values ('WH-INACTIVE', 'WH-INACTIVE', '停用测试仓', '上海', '华东', '星双耀港口大仓', 'inactive')`,
    )
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, status)
       values ('PLAN-HIDDEN-WH', 'CUST-001', 'SKU-001', $1, $2, '3.200', 200, 'manual', 'active')`,
      [hiddenWhMonth.startDate, hiddenWhMonth.endDate],
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT-HIDDEN-WH', 'PLAN-HIDDEN-WH', 'CUST-001', 'WH-INACTIVE', 'SKU-001', '3.200', 200)`,
    )

    const matrix = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const sku = matrix.body.products.find((p: { productId: string }) => p.productId === 'SKU-001')
    expect(sku.lockedMonths[multiMonth.key]?.reason).toBe('multiple_plans')
    expect(sku.lockedMonths[hiddenWhMonth.key]?.reason).toBe('hidden_warehouses')
    expect(sku.lockedMonths[editableMonth.key]).toBeUndefined()

    // Editing multiMonth or hiddenWhMonth is rejected with 400
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [multiMonth.key],
        cells: [{ warehouseId: 'WH-001', month: multiMonth.key, boxQty: 250 }],
      })
      .expect(400)

    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [hiddenWhMonth.key],
        cells: [],
      })
      .expect(400)

    // Editing editableMonth succeeds while preserving multiMonth plans and hiddenWhMonth split untouched
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: sku.matrixVersion,
        months: [editableMonth.key],
        cells: [{ warehouseId: 'WH-001', month: editableMonth.key, boxQty: 300 }],
      })
      .expect(200)

    const multiRows = await pool.query<{ id: string; amplification_pct: string; status: string }>(
      "select id, amplification_pct, status from customer_plans where id in ('PLAN-MULTI-1', 'PLAN-MULTI-2') order by id",
    )
    expect(multiRows.rows.map((r) => ({ id: r.id, pct: Number(r.amplification_pct), status: r.status }))).toEqual([
      { id: 'PLAN-MULTI-1', pct: 100, status: 'active' },
      { id: 'PLAN-MULTI-2', pct: 150, status: 'active' },
    ])

    const hiddenSplit = await pool.query<{ split_box_qty: number }>(
      "select split_box_qty from customer_plan_splits where id = 'SPLIT-HIDDEN-WH'",
    )
    expect(Number(hiddenSplit.rows[0]?.split_box_qty)).toBe(200)
  })

  it('rejects missing or non-array cells with 400 without deleting existing plans', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin')
    const current = parseMonthKey(stokaBusinessDate().slice(0, 7))!
    const nextMonth = addMonths(current.year, current.month, 1)

    const initial = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const v1 = initial.body.products.find((p: { productId: string }) => p.productId === 'SKU-001').matrixVersion

    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({
        expectedVersion: v1,
        months: [nextMonth.key],
        cells: [{ warehouseId: 'WH-001', month: nextMonth.key, boxQty: 500 }],
      })
      .expect(200)

    const afterCreate = await admin.get('/api/customer-plan-matrix?customerId=CUST-001').expect(200)
    const v2 = afterCreate.body.products.find((p: { productId: string }) => p.productId === 'SKU-001').matrixVersion

    // Omitting cells -> 400
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({ expectedVersion: v2, months: [nextMonth.key] })
      .expect(400)

    // Passing cells as an object -> 400
    await admin
      .put('/api/customer-plan-matrix/customers/CUST-001/products/SKU-001')
      .send({ expectedVersion: v2, months: [nextMonth.key], cells: {} })
      .expect(400)

    // Existing plan must still be active and untouched
    const existing = await pool.query<{ status: string; total_box_qty: number }>(
      `select status, total_box_qty from customer_plans
       where customer_id = 'CUST-001' and product_id = 'SKU-001' and plan_start_date = $1`,
      [nextMonth.startDate],
    )
    expect(existing.rows).toHaveLength(1)
    expect(existing.rows[0]).toEqual({ status: 'active', total_box_qty: 500 })
  })

  it('returns 410 with updated Pacta/matrix guidance (no stale Feishu copy) on retired bulk-delete and split-template routes', async () => {
    const { app } = await createSeededTestApp()
    const admin = await login(app, 'admin')

    const bulkDelete = await admin.post('/api/customer-plans/bulk-delete').send({ ids: ['PLAN-1'] }).expect(410)
    expect(String(bulkDelete.body.message)).not.toContain('飞书')
    expect(String(bulkDelete.body.message)).toContain('Pacta')

    const splitTemplates = await admin.get('/api/customer-plan-split-templates').expect(410)
    expect(String(splitTemplates.body.message)).not.toContain('飞书')
    expect(String(splitTemplates.body.message)).toContain('自然月矩阵')
  })
})
