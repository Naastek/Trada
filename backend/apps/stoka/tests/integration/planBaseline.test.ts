import { installCurrentFeishuTestSource, createCurrentFeishuPlanFixture, createCurrentFeishuOrderFixture } from '../fixtures/feishuSource'
// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { addDays, stokaBusinessDate as today } from '../../server/shared/dates'
import { listCustomerPlans, listPlanSupplyInputs, listPlanWeeklyDemandRows } from '../../server/modules/customerPlan/customerPlanService'
import { PLAN_CALCULATION_SEMANTICS, currentSourceFingerprint } from '../../server/modules/calculation/calculationFreshness'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { setHistoricalPlanReserveFixture } from '../fixtures/historicalPlanReserve'

describe('original plan baseline', () => {
  it('rejects direct modifications to current Feishu plans without changing retired plan evidence', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    const payload = {
      customerId: 'CUST-001', productId: 'SKU-001', planStartDate: today(), planEndDate: addDays(today(), 9),
      totalQtyTon: '16.000', splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
    }
    const rejected = await agent.post('/api/customer-plans').send({ ...payload, id: 'PLAN-REJECT-OLD', planningBufferPct: 120 }).expect(410)
    expect(rejected.body.message).toContain('网页端自然月矩阵')
    expect((await pool.query("select id from customer_plans where id = 'PLAN-REJECT-OLD'")).rows).toEqual([])
    await createCurrentFeishuPlanFixture(pool, undefined, await installCurrentFeishuTestSource(pool), { ...payload, id: 'PLAN-EDIT-OLD' })
    await createCurrentFeishuPlanFixture(pool, undefined, await installCurrentFeishuTestSource(pool), { ...payload, id: 'PLAN-KEEP-OLD' })
    await setHistoricalPlanReserveFixture(pool, 'PLAN-EDIT-OLD', 120)
    await setHistoricalPlanReserveFixture(pool, 'PLAN-KEEP-OLD', 120)
    const before = await pool.query('select count(*)::int as count from calculation_runs')
    await agent.patch('/api/customer-plans/PLAN-EDIT-OLD').send({ planningBufferPct: 120 }).expect(410)
    await agent.post('/api/customer-plans/bulk-update').send({
      ids: ['PLAN-EDIT-OLD', 'PLAN-KEEP-OLD'], patch: { planningBufferPct: 120 },
    }).expect(410)
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows).toEqual(before.rows)
    const retiredEvidence = await pool.query(
      `select source_record_id from retired_model_audit
       where source_table = 'customer_plans' and source_record_id in ('PLAN-EDIT-OLD', 'PLAN-KEEP-OLD')`,
    )
    expect(retiredEvidence.rows.map((row) => row.source_record_id).sort()).toEqual(['PLAN-EDIT-OLD', 'PLAN-KEEP-OLD'])
    await agent.patch('/api/customer-plans/PLAN-EDIT-OLD').send({ planEndDate: addDays(today(), 10) }).expect(410)
  })

  it('hides retired history and rejects legacy runs even when the latest run is current', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await pool.query("insert into calculation_runs (id, created_at) values ('RUN-HISTORY-OLD', '2026-01-01'), ('RUN-HISTORY-CURRENT-A', '2026-01-02'), ('RUN-HISTORY-CURRENT-B', '2026-01-03')")
    await pool.query("update calculation_runs set summary_json = $1 where id in ('RUN-HISTORY-CURRENT-A', 'RUN-HISTORY-CURRENT-B')", [JSON.stringify({ planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, sourceFingerprint: await currentSourceFingerprint(pool) })])
    const history = await agent.get('/api/calculation-history').expect(200)
    expect(history.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'RUN-HISTORY-CURRENT-B', planCalculationSemantics: PLAN_CALCULATION_SEMANTICS, calculationFreshness: expect.objectContaining({ status: 'current' }) }),
    ]))
    expect(history.body.rows.map((row: {id: string}) => row.id)).not.toContain('RUN-HISTORY-OLD')
    for (const query of [
      { baseline: 'RUN-HISTORY-OLD', target: 'RUN-HISTORY-CURRENT-B' },
      { baseline: 'RUN-HISTORY-CURRENT-A', target: 'RUN-HISTORY-OLD' },
    ]) {
      const response = await agent.get('/api/calculation-history/diff').query(query).expect(409)
      expect(response.body).toMatchObject({ code: 'STOKA_CALCULATION_STALE', calculationFreshness: { calculationRunId: 'RUN-HISTORY-OLD', status: 'stale' } })
    }
    await agent.get('/api/calculation-history/diff').query({ baseline: 'RUN-HISTORY-CURRENT-A', target: 'RUN-HISTORY-CURRENT-B' }).expect(200)
    await agent.get('/api/calculation-history/diff').query({ baseline: 'RUN-HISTORY-MISSING', target: 'RUN-HISTORY-CURRENT-B' }).expect(404)
    expect((await pool.query("select summary_json from calculation_runs where id = 'RUN-HISTORY-OLD'")).rows[0].summary_json).toEqual({})
  })

  it('keeps retired plan evidence out of remaining warehouse demand', async () => {
    const { pool } = await createSeededTestApp()
    const start = today()
    const end = addDays(start, 9)
    const base = {
      customerId: 'CUST-001', productId: 'SKU-001', planStartDate: start, planEndDate: end,
      totalQtyTon: '32.000', splits: [
        { warehouseId: 'WH-001', splitQtyTon: '16.000' },
        { warehouseId: 'WH-003', splitQtyTon: '16.000' },
      ],
    }
    const fresh = await createCurrentFeishuPlanFixture(pool, undefined, await installCurrentFeishuTestSource(pool), { ...base, id: 'PLAN-BASELINE-NEW' })
    expect(fresh).toMatchObject({ totalQtyTon: '32.000', amplificationPct: '100.00' })
    await createCurrentFeishuPlanFixture(pool, undefined, await installCurrentFeishuTestSource(pool), { ...base, id: 'PLAN-BASELINE-LEGACY' })
    await setHistoricalPlanReserveFixture(pool, 'PLAN-BASELINE-LEGACY', 120)
    await createCurrentFeishuOrderFixture(pool, undefined, await installCurrentFeishuTestSource(pool), {
      id: 'ORDER-BASELINE-TAKEOVER', customerId: 'CUST-001', productId: 'SKU-001',
      warehouseId: 'WH-001', arrivalDate: addDays(start, 4), qtyTon: '1.600',
    })
    const rows = await listCustomerPlans(pool, { customerId: 'CUST-001' })
    const historical = rows.find((row) => row.id === 'PLAN-BASELINE-LEGACY')!
    expect(historical).toMatchObject({ totalQtyTon: '32.000', amplificationPct: '100.00' })
    expect(historical.splits).toEqual(expect.arrayContaining([
      expect.objectContaining({ warehouseId: 'WH-001', remainingQtyTon: '15.200', remainingStartDate: start, remainingEndDate: end }),
      expect.objectContaining({ warehouseId: 'WH-003', remainingQtyTon: '16.000', remainingStartDate: start, remainingEndDate: end }),
    ]))
    const inputs = await listPlanSupplyInputs(pool, { today: start })
    for (const row of inputs.filter((row) => row.planId.startsWith('PLAN-BASELINE-'))) {
      expect(row.bufferedQtyTon).toBe(row.splitQtyTon)
    }
    const demands = await listPlanWeeklyDemandRows(pool, { today: start })
    expect(demands.reduce((sum, row) => sum + Number(row.quantity_ton), 0)).toBeCloseTo(62.4, 2)
    const retiredEvidence = await pool.query(
      `select source_record_id from retired_model_audit
       where source_table = 'customer_plans' and source_record_id = 'PLAN-BASELINE-LEGACY'`,
    )
    expect(retiredEvidence.rows).toHaveLength(1)
  })

  it('keeps a plan in progress when one warehouse has excess orders and another has a remaining split', async () => {
    const { pool } = await createSeededTestApp()
    const start = today()
    const end = addDays(start, 9)
    await createCurrentFeishuPlanFixture(pool, undefined, await installCurrentFeishuTestSource(pool), {
      id: 'PLAN-UNEQUAL-WH', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: start, planEndDate: end, totalQtyTon: '32.000',
      splits: [
        { warehouseId: 'WH-001', splitQtyTon: '16.000' },
        { warehouseId: 'WH-003', splitQtyTon: '16.000' },
      ],
    })
    await createCurrentFeishuOrderFixture(pool, undefined, await installCurrentFeishuTestSource(pool), {
      id: 'ORDER-UNEQUAL-WH', customerId: 'CUST-001', productId: 'SKU-001',
      warehouseId: 'WH-001', arrivalDate: addDays(start, 4), qtyTon: '40.000',
    })
    const row = (await listCustomerPlans(pool, { planIds: ['PLAN-UNEQUAL-WH'] }))[0]
    expect(row.lifecycleStatus).toBe('in_progress')
    expect(row.splits).toEqual(expect.arrayContaining([
      expect.objectContaining({ warehouseId: 'WH-001', adjustedQtyTon: '0.000' }),
      expect.objectContaining({ warehouseId: 'WH-003', adjustedQtyTon: '16.000' }),
    ]))
  })

  it.each([
    { label: 'unversioned history', summary: {} },
    { label: 'pre-day-end v2 history', summary: { planCalculationSemantics: 'shared-plan-amplification-v2' } },
  ])('blocks $label derived reads and edits without writes until explicit recalculation', async ({ summary }) => {
    const { app, pool } = await createSeededTestApp()
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await pool.query("insert into calculation_runs (id, summary_json) values ('RUN-LEGACY-BASELINE', $1)", [JSON.stringify(summary)])
    await pool.query(`insert into alerts
      (id, calculation_run_id, plan_model, alert_type, risk_level, customer_id, warehouse_id,
       product_id, affected_qty_ton, affected_date, reason, suggested_action)
      values ('ALERT-LEGACY-BASELINE', 'RUN-LEGACY-BASELINE', 'iso_week_linear',
       'plan_supply_shortage', 'P1', 'CUST-001', 'WH-001', 'SKU-001', 20, $1, 'old reserve', 'recalculate')`, [today()])
    const auditBeforeReads = (await pool.query('select count(*)::int as count from operation_logs')).rows
    const routes = ['/allocations', '/shortages', '/alerts', '/coverage/overview', '/coverage/period-detail', '/coverage/drill', '/shortage-worklist']
    for (const route of routes) {
      const response = await agent.get(`/api${route}`).expect(409)
      expect(response.body.code).toBe('STOKA_CALCULATION_STALE')
    }
    await agent.patch('/api/shortage-worklist/legacy-item').send({ status: 'closed' }).expect(409)
    const query = { from: today(), to: addDays(today(), 6), today: today(), grain: 'week' }
    const matrix = await agent.get('/api/inspection/full-matrix').query(query).expect(200)
    expect(matrix.body.calculationFreshness).toMatchObject({ status: 'stale', calculationRunId: 'RUN-LEGACY-BASELINE' })
    expect(matrix.body.summary.openAlertCount).toBe(0)
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0].count).toBe(1)
    expect((await pool.query("select summary_json from calculation_runs where id = 'RUN-LEGACY-BASELINE'")).rows[0].summary_json).toEqual(summary)
    expect((await pool.query('select count(*)::int as count from operation_logs')).rows).toEqual(auditBeforeReads)

    await agent.post('/api/calculation/run').send({ today: today() }).expect(200)
    const current = await agent.get('/api/inspection/full-matrix').query(query).expect(200)
    expect(current.body.calculationFreshness.status).toBe('current')
    await agent.get('/api/allocations').expect(200)
    await agent.get('/api/shortages').expect(200)
    await agent.get('/api/alerts').expect(200)
    await agent.get('/api/coverage/overview').expect(200)
    const saved = await pool.query('select summary_json from calculation_runs where id = $1', [current.body.calculationRunId])
    expect(saved.rows[0].summary_json.planCalculationSemantics).toBe(PLAN_CALCULATION_SEMANTICS)
  })
})
