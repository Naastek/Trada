// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createCustomerPlan, listPlanWeeklyDemandRows, updateCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { addDays, today } from '../../server/shared/dates'
import { applySchema } from '../../server/db/migrate'
import { PLAN_CALCULATION_SEMANTICS } from '../../server/modules/calculation/calculationFreshness'

describe('shared per-plan amplification', () => {
  it('fails closed for exhausted revisions in plan edits, Feishu service updates, bulk edits and amplification', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await createCustomerPlan(pool, undefined, { id: 'PLAN-AMP-MAX', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: today(), planEndDate: addDays(today(), 9), totalQtyTon: '16.000',
      source: 'feishu_bitable', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] })
    await pool.query("update customer_plans set amplification_revision=2147483647 where id='PLAN-AMP-MAX'")
    const before = (await pool.query('select count(*)::int as count from operation_logs')).rows
    const edited = await admin.patch('/api/customer-plans/PLAN-AMP-MAX').send({ planEndDate: addDays(today(), 10) }).expect(400)
    expect(edited.body.message).toContain('计划版本已达到安全上限')
    await admin.post('/api/customer-plans/bulk-update').send({ ids: ['PLAN-AMP-MAX'], patch: { planEndDate: addDays(today(), 10) } }).expect(400)
    await expect(updateCustomerPlan(pool, undefined, 'PLAN-AMP-MAX', { planEndDate: addDays(today(), 10) })).rejects.toThrow('计划版本已达到安全上限')
    const amplified = await admin.patch('/api/plan-amplifications').send({ items: [{ planId: 'PLAN-AMP-MAX', amplificationPct: 150, expectedRevision: 2147483646 }] }).expect(400)
    expect(amplified.body.message).toContain('计划版本已达到安全上限')
    expect((await pool.query('select count(*)::int as count from operation_logs')).rows).toEqual(before)
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(0)
  })
  it('shares persisted ratios across viewers, applies once after takeover, preserves source quantities and survives schema/sync updates', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('KNOWN-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Known empty transit fixture', '{}'::jsonb, 'fixture-known-empty', true, 'USER-ADMIN')`)
    await admin.post('/api/inventories').send({ id: 'INV-AMP-ZERO', warehouseId: 'WH-001',
      productId: 'SKU-001', onHandQtyTon: 0, balanceDate: addDays(today(), -1) }).expect(201)
    const payload = { customerId: 'CUST-001', productId: 'SKU-001', planStartDate: today(), planEndDate: addDays(today(), 9),
      totalQtyTon: '16.000', source: 'feishu_bitable', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }] }
    await createCustomerPlan(pool, undefined, { ...payload, id: 'PLAN-AMP-A', feishuRecordId: 'rec-amp-a' })
    await createCustomerPlan(pool, undefined, { ...payload, id: 'PLAN-AMP-B', feishuRecordId: 'rec-amp-b' })
    await createCustomerOrder(pool, undefined, { customerId: 'CUST-001', productId: 'SKU-001', warehouseId: 'WH-001', outboundDate: addDays(today(), 4), qtyTon: '1.600' })
    const before = (await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count
    const saved = await admin.patch('/api/plan-amplifications').send({ items: [
      { planId: 'PLAN-AMP-A', amplificationPct: '150.00', expectedRevision: 0 },
      { planId: 'PLAN-AMP-B', amplificationPct: '110', expectedRevision: 0 },
    ] }).expect(200)
    expect(saved.body.updatedCount).toBe(2)
    expect(saved.body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'PLAN-AMP-A', amplificationPct: '150.00', amplificationRevision: 1, totalQtyTon: '16.000' })]))
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(before + 1)
    expect((await pool.query('select summary_json from calculation_runs where id = $1', [saved.body.calculation.calculationRunId])).rows[0].summary_json.planCalculationSemantics).toBe(PLAN_CALCULATION_SEMANTICS)
    const rows = await listPlanWeeklyDemandRows(pool, { today: today() })
    expect(rows.reduce((sum, row) => sum + Number(row.quantity_ton), 0)).toBeCloseTo(20.8, 2)
    const formal = await pool.query("select sum(required_qty_ton) as qty from warehouse_replenishment_requirements where plan_model='iso_week_linear'")
    expect(Number(formal.rows[0].qty)).toBeCloseTo(20.8, 2)
    const source = await pool.query("select total_qty_ton, planning_buffer_pct from customer_plans where id = 'PLAN-AMP-A'")
    expect(Number(source.rows[0].total_qty_ton)).toBe(16)
    expect(Number(source.rows[0].planning_buffer_pct)).toBe(100)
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
    const rejected = await admin.patch('/api/plan-amplifications').send({ items: [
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
    await admin.get('/api/inspection/full-matrix').query({ from: today(), to: addDays(today(), 1), planScenario: JSON.stringify({ 'CUST-002': '150' }) }).expect(410)
    for (const amplificationPct of [99, 10000, '100.001', null, true, '1e3']) {
      await admin.patch('/api/plan-amplifications').send({ items: [{ planId: 'PLAN-AMP-SCOPE', amplificationPct, expectedRevision: 0 }] }).expect(400)
    }
    await pool.query("insert into users(id,username,display_name,role,password_hash) select 'AMP-SCOPED','amp-scoped','Scoped','planner',password_hash from users where username='admin'")
    await pool.query("insert into user_customer_scopes (id,user_id,customer_id) values ('AMP-SCOPE','AMP-SCOPED','CUST-001')")
    const scoped = request.agent(app)
    await scoped.post('/api/auth/login').send({ username: 'amp-scoped', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await scoped.patch('/api/plan-amplifications').send({ items: [{ planId: 'PLAN-AMP-SCOPE', amplificationPct: 150, expectedRevision: 0 }] }).expect(403)
    expect((await scoped.get('/api/plan-amplifications').expect(200)).body.rows).toEqual([])
    // Login audit is independent; all rejected business actions create no calculation.
    expect((await state())[0].runs).toBe(before[0].runs)
    expect(Number((await pool.query("select amplification_pct from customer_plans where id='PLAN-AMP-SCOPE'")).rows[0].amplification_pct)).toBe(100)
  })
})
