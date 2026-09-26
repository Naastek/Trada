// @vitest-environment node
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { listCustomerPlans, listPlanWeeklyDemandRows, updateCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import { addDays, stokaBusinessDate as today } from '../../server/shared/dates'
import { applySchema } from '../../server/db/migrate'
import { PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'
import {
  createCurrentFeishuOrderFixture,
  createCurrentFeishuPlanFixture,
  installCurrentFeishuTestSource,
} from '../fixtures/feishuSource'
import {
  createCurrentFeishuInventoryFixture,
  installCurrentFeishuInventorySource,
} from '../fixtures/feishuInventorySource'

async function createCustomerPlan(
  pool: Parameters<typeof createCurrentFeishuPlanFixture>[0],
  userId: Parameters<typeof createCurrentFeishuPlanFixture>[1],
  payload: Parameters<typeof createCurrentFeishuPlanFixture>[3],
) {
  return createCurrentFeishuPlanFixture(pool, userId, await installCurrentFeishuTestSource(pool), payload)
}

async function createCustomerOrder(
  pool: Parameters<typeof createCurrentFeishuOrderFixture>[0],
  userId: Parameters<typeof createCurrentFeishuOrderFixture>[1],
  payload: Parameters<typeof createCurrentFeishuOrderFixture>[3],
) {
  return createCurrentFeishuOrderFixture(pool, userId, await installCurrentFeishuTestSource(pool), payload)
}

describe('shared per-plan amplification', () => {
  it('keeps full-list, single-plan and amplification preview quantities consistent for sibling plans', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await pool.query(`insert into products
      (id, product_code, product_name, product_family, specification, package_unit, package_quantity,
       measure_unit, box_weight_kg, box_conversion_rate, status)
      values ('SKU-SIBLING-10KG', 'SKU-SIBLING-10KG', '同周期 10kg SKU', '测试系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active')`)
    await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
      values ('PCB-SIBLING', 'SKU-SIBLING-10KG', 'CUST-001')`)
    const cycle = { customerId: 'CUST-001', productId: 'SKU-SIBLING-10KG',
      planStartDate: today(), planEndDate: addDays(today(), 9), totalBoxQty: 100,
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }] }
    await createCustomerPlan(pool, undefined, { ...cycle, id: 'PLAN-SIBLING-A' })
    await createCustomerPlan(pool, undefined, { ...cycle, id: 'PLAN-SIBLING-B' })
    await createCustomerOrder(pool, undefined, { id: 'ORDER-SIBLING', customerId: 'CUST-001',
      productId: 'SKU-SIBLING-10KG', warehouseId: 'WH-001', outboundDate: addDays(today(), 4), boxQty: 100 })

    const all = await listCustomerPlans(pool, { productId: 'SKU-SIBLING-10KG' })
    const single = await listCustomerPlans(pool, { planIds: ['PLAN-SIBLING-A'] })
    expect(all.map((row) => row.splits[0].adjustedQtyTon)).toEqual(['0.500', '0.500'])
    expect(single[0].splits[0].adjustedQtyTon).toBe(all.find((row) => row.id === 'PLAN-SIBLING-A')?.splits[0].adjustedQtyTon)

    const override = new Map([['PLAN-SIBLING-A', '150.00']])
    const fullPreview = await listCustomerPlans(pool, { productId: 'SKU-SIBLING-10KG' }, { amplificationOverrides: override })
    const preview = await admin.get('/api/plan-amplifications/PLAN-SIBLING-A/preview')
      .query({ amplificationPct: '150.00', expectedRevision: '0' }).expect(200)
    expect(preview.body.row.splits[0].adjustedQtyTon).toBe('0.900')
    expect(preview.body.row.splits[0].adjustedQtyTon)
      .toBe(fullPreview.find((row) => row.id === 'PLAN-SIBLING-A')?.splits[0].adjustedQtyTon)
  })

  it('previews the amplified full-plan remainder after order quantity without writing', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await pool.query(`insert into products
      (id, product_code, product_name, product_family, specification, package_unit, package_quantity,
       measure_unit, box_weight_kg, box_conversion_rate, status)
      values ('SKU-AMP-PREVIEW-10KG', 'SKU-AMP-PREVIEW-10KG', '放大预览 10kg SKU', '测试系列', '10kg/箱', '箱', 10, 'kg', 10, 100, 'active')`)
    await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
      values ('PCB-AMP-PREVIEW', 'SKU-AMP-PREVIEW-10KG', 'CUST-001')`)
    await createCustomerPlan(pool, undefined, {
      id: 'PLAN-AMP-PREVIEW', customerId: 'CUST-001', productId: 'SKU-AMP-PREVIEW-10KG',
      planStartDate: addDays(today(), -6), planEndDate: addDays(today(), 23), totalBoxQty: 100,
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
    })
    await createCustomerOrder(pool, undefined, {
      id: 'ORDER-AMP-PREVIEW-HORIZON', customerId: 'CUST-001', productId: 'SKU-AMP-PREVIEW-10KG', warehouseId: 'WH-001',
      outboundDate: today(), boxQty: 23,
    })
    const state = async () => (await pool.query(`select
      (select amplification_pct from customer_plans where id = 'PLAN-AMP-PREVIEW') as amplification_pct,
      (select amplification_revision from customer_plans where id = 'PLAN-AMP-PREVIEW') as amplification_revision,
      (select count(*)::int from operation_logs) as logs,
      (select count(*)::int from calculation_runs) as runs`)).rows[0]
    const before = await state()

    // The complete 100-box plan becomes 150 boxes, then 23 ordered boxes leave 127.
    const preview = await admin.get('/api/plan-amplifications/PLAN-AMP-PREVIEW/preview')
      .query({ amplificationPct: '150.00', expectedRevision: '0' }).expect(200)
    expect(preview.body).toMatchObject({
      row: {
        id: 'PLAN-AMP-PREVIEW', amplificationPct: '150.00', amplificationRevision: 0,
        splits: [{ remainingQtyTon: '0.770', adjustedQtyTon: '1.270', extraQtyTon: '0.500' }],
      },
    })
    expect(await state()).toEqual(before)
    await admin.get('/api/plan-amplifications/PLAN-AMP-PREVIEW/preview')
      .query({ amplificationPct: '150.00', expectedRevision: '1' }).expect(409)
    // A strict decimal query parser must not accept a prefix and silently discard its suffix.
    await admin.get('/api/plan-amplifications/PLAN-AMP-PREVIEW/preview')
      .query({ amplificationPct: '150.00', expectedRevision: '0discarded' }).expect(400)

    await pool.query(`insert into users (id, username, display_name, role, password_hash)
      select 'AMP-PREVIEW-SCOPED', 'amp-preview-scoped', 'Preview scoped', 'planner', password_hash
      from users where username = 'admin'`)
    await pool.query(`insert into user_customer_scopes (id, user_id, customer_id)
      values ('AMP-PREVIEW-SCOPE', 'AMP-PREVIEW-SCOPED', 'CUST-002')`)
    const scoped = request.agent(app)
    await scoped.post('/api/auth/login').send({ username: 'amp-preview-scoped', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await scoped.get('/api/plan-amplifications/PLAN-AMP-PREVIEW/preview')
      .query({ amplificationPct: '150.00', expectedRevision: '0' }).expect(403)
    expect(await state()).toEqual(before)

    const originalQuery = pool.query.bind(pool)
    let concurrentRevisionApplied = false
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(async (text, values) => {
      const result = await originalQuery(text, values)
      if (!concurrentRevisionApplied && text.includes('select customer_id, amplification_revision') && text.includes('from customer_plans')) {
        concurrentRevisionApplied = true
        await originalQuery(`update customer_plans set amplification_revision = 1 where id = 'PLAN-AMP-PREVIEW'`)
      }
      return result
    })
    try {
      const raced = await admin.get('/api/plan-amplifications/PLAN-AMP-PREVIEW/preview')
        .query({ amplificationPct: '150.00', expectedRevision: '0' }).expect(409)
      expect(raced.body.code).toBe('STOKA_PLAN_AMPLIFICATION_CONFLICT')
    } finally {
      querySpy.mockRestore()
    }
    expect(concurrentRevisionApplied).toBe(true)
    const afterRace = await state()
    expect(afterRace.amplification_pct).toEqual(before.amplification_pct)
    expect(Number(String(afterRace.amplification_revision).replaceAll(/[()]/g, ''))).toBe(1)
    expect(afterRace.logs).toEqual(before.logs)
    expect(afterRace.runs).toEqual(before.runs)
  })

  it('fails closed for exhausted revisions in plan edits, Feishu service updates, bulk edits and amplification', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await createCustomerPlan(pool, undefined, { id: 'PLAN-AMP-MAX', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: today(), planEndDate: addDays(today(), 9), totalQtyTon: '16.000',
      source: 'feishu_bitable', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] })
    await pool.query("update customer_plans set amplification_revision=2147483647 where id='PLAN-AMP-MAX'")
    const before = (await pool.query('select count(*)::int as count from operation_logs')).rows
    await admin.patch('/api/customer-plans/PLAN-AMP-MAX').send({ planEndDate: addDays(today(), 10) }).expect(410)
    await admin.post('/api/customer-plans/bulk-update').send({ ids: ['PLAN-AMP-MAX'], patch: { planEndDate: addDays(today(), 10) } }).expect(410)
    await expect(updateCustomerPlan(pool, undefined, 'PLAN-AMP-MAX', { planEndDate: addDays(today(), 10) })).rejects.toThrow('计划版本已达到安全上限')
    const amplified = await admin.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [{ planId: 'PLAN-AMP-MAX', amplificationPct: 150, expectedRevision: 2147483647 }] }).expect(400)
    expect(amplified.body.message).toContain('计划版本不正确')
    expect((await pool.query('select count(*)::int as count from operation_logs')).rows).toEqual(before)
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(0)
  })
  it('shares persisted ratios across viewers, subtracts same-cycle orders once and preserves source quantities', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'KNOWN-EMPTY-SCHEDULE', snapshotDate: addDays(today(), -1),
    })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-AMP-ZERO', warehouseId: 'WH-001',
      productId: 'SKU-001', onHandQtyTon: 0, balanceDate: addDays(today(), -1) })
    const payload = { customerId: 'CUST-001', productId: 'SKU-001', planStartDate: today(), planEndDate: addDays(today(), 9),
      totalQtyTon: '16.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] }
    await createCustomerPlan(pool, undefined, { ...payload, id: 'PLAN-AMP-A', feishuRecordId: 'rec-amp-a' })
    await createCustomerPlan(pool, undefined, { ...payload, id: 'PLAN-AMP-B', feishuRecordId: 'rec-amp-b' })
    await createCustomerOrder(pool, undefined, { customerId: 'CUST-001', productId: 'SKU-001', warehouseId: 'WH-001', outboundDate: addDays(today(), 4), qtyTon: '1.600' })
    const before = (await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count
    const saved = await admin.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [
      { planId: 'PLAN-AMP-A', amplificationPct: '150.00', expectedRevision: 0 },
      { planId: 'PLAN-AMP-B', amplificationPct: '110', expectedRevision: 0 },
    ] }).expect(200)
    expect(saved.body.updatedCount).toBe(2)
    expect(saved.body).toMatchObject({
      version: 1,
      publication: {
        items: expect.arrayContaining([
          expect.objectContaining({ planId: 'PLAN-AMP-A', amplificationPct: '150.00' }),
        ]),
      },
    })
    const publishedRows = await admin.get('/api/plan-amplifications').expect(200)
    expect(publishedRows.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'PLAN-AMP-A', amplificationPct: '150.00', amplificationRevision: 1, totalQtyTon: '16.000' }),
    ]))
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(before + 1)
    expect((await pool.query('select summary_json from calculation_runs where id = $1', [saved.body.calculation.calculationRunId])).rows[0].summary_json.planCalculationSemantics).toBe(PLAN_CALCULATION_SEMANTICS)
    const rows = await listPlanWeeklyDemandRows(pool, { today: today() })
    expect(rows.reduce((sum, row) => sum + Number(row.quantity_ton), 0)).toBeCloseTo(40, 2)
    const formal = await pool.query("select sum(required_qty_ton) as qty from warehouse_replenishment_requirements where plan_model='iso_week_linear'")
    expect(Number(formal.rows[0].qty)).toBeCloseTo(40, 2)
    const source = await pool.query("select total_qty_ton, amplification_pct from customer_plans where id = 'PLAN-AMP-A'")
    expect(Number(source.rows[0].total_qty_ton)).toBe(16)
    expect(Number(source.rows[0].amplification_pct)).toBe(150)
    await pool.query("insert into users(id,username,display_name,role,password_hash) select 'AMP-VIEWER','amp-viewer','Viewer','dashboard_viewer',password_hash from users where username='admin'")
    const viewer = request.agent(app)
    await viewer.post('/api/auth/login').send({ username: 'amp-viewer', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    const viewed = await viewer.get('/api/plan-amplifications').expect(200)
    expect(viewed.body.rows.find((row: { id: string }) => row.id === 'PLAN-AMP-A').amplificationPct).toBe('150.00')
    await viewer.patch('/api/plan-amplifications').send({ items: [{ planId: 'PLAN-AMP-A', amplificationPct: 160, expectedRevision: 1 }] }).expect(403)
    await applySchema(pool)
    await updateCustomerPlan(pool, undefined, 'PLAN-AMP-A', { ...payload, totalQtyTon: '32.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '32.000' }] })
    const synced = await admin.get('/api/plan-amplifications').expect(200)
    expect(synced.body.rows.find((row: { id: string }) => row.id === 'PLAN-AMP-A')).toMatchObject({ amplificationPct: '150.00', amplificationRevision: 2, totalQtyTon: '32.000' })
    const rejected = await admin.post('/api/plan-amplifications/publish').send({ expectedVersion: 1, items: [
      { planId: 'PLAN-AMP-B', amplificationPct: 170, expectedRevision: 1 },
      { planId: 'PLAN-AMP-A', amplificationPct: 170, expectedRevision: 1 },
    ] }).expect(409)
    expect(rejected.body.code).toBe('STOKA_PLAN_AMPLIFICATION_CONFLICT')
    expect(Number((await pool.query("select amplification_pct from customer_plans where id = 'PLAN-AMP-B'")).rows[0].amplification_pct)).toBe(110)
  })

  it('rejects retired personal scenarios and deletion endpoints without writes, and rejects malformed or out-of-scope batches', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await createCustomerPlan(pool, undefined, { id: 'PLAN-AMP-SCOPE', customerId: 'CUST-002', productId: 'SKU-002', planStartDate: today(), planEndDate: addDays(today(), 9), totalQtyTon: '16.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] })
    const state = async () => (await pool.query('select (select count(*) from operation_logs)::int as logs, (select count(*) from calculation_runs)::int as runs')).rows
    const before = await state()
    for (const resource of ['customer-plans', 'customer-orders']) {
      await admin.delete(`/api/${resource}/PLAN-AMP-SCOPE`).expect(410)
      await admin.post(`/api/${resource}/bulk-delete`).send({ ids: ['PLAN-AMP-SCOPE'] }).expect(410)
    }
    await admin.get('/api/inspection/full-matrix').query({ from: today(), to: addDays(today(), 1), planScenario: JSON.stringify({ 'CUST-002': '150' }) }).expect(400)
    for (const amplificationPct of [99, 10000, '100.001', null, true, '1e3']) {
      await admin.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [{ planId: 'PLAN-AMP-SCOPE', amplificationPct, expectedRevision: 0 }] }).expect(400)
    }
    await pool.query("insert into users(id,username,display_name,role,password_hash) select 'AMP-SCOPED','amp-scoped','Scoped','planner',password_hash from users where username='admin'")
    await pool.query("insert into user_customer_scopes (id,user_id,customer_id) values ('AMP-SCOPE','AMP-SCOPED','CUST-001')")
    const scoped = request.agent(app)
    await scoped.post('/api/auth/login').send({ username: 'amp-scoped', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await scoped.post('/api/plan-amplifications/publish').send({ expectedVersion: 0, items: [{ planId: 'PLAN-AMP-SCOPE', amplificationPct: 150, expectedRevision: 0 }] }).expect(403)
    expect((await scoped.get('/api/plan-amplifications').expect(200)).body.rows).toEqual([])
    // Login audit is independent; all rejected business actions create no calculation.
    expect((await state())[0].runs).toBe(before[0].runs)
    expect(Number((await pool.query("select amplification_pct from customer_plans where id='PLAN-AMP-SCOPE'")).rows[0].amplification_pct)).toBe(100)
  })
})
