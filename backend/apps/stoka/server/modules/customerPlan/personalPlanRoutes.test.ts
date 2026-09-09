// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { addDays, today } from '../../shared/dates.js'
import { createSeededTestApp } from '../../../tests/fixtures/testApp.js'
import { TEST_ONLY_PASSWORDS } from '../../../tests/fixtures/testCredentials.js'
import { createCurrentFeishuPlanFixture, installCurrentFeishuTestSource } from '../../../tests/fixtures/feishuSource.js'
import { supplyDemandBusinessDate } from '../inspection/supplyDemandQuery.js'

async function login(app: Parameters<typeof request.agent>[0], username: string) {
  const agent = request.agent(app)
  const password = username === 'admin' ? TEST_ONLY_PASSWORDS.admin : TEST_ONLY_PASSWORDS.compatibleUser
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('personal plan scenario routes', () => {
  it('keeps scenarios private, read-only and stale-safe across users', async () => {
    const { app, pool } = await createSeededTestApp()
    const source = await installCurrentFeishuTestSource(pool)
    const plan = await createCurrentFeishuPlanFixture(pool, undefined, source, {
      id: 'PLAN-PRIVATE-SCENARIO', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: today(), planEndDate: addDays(today(), 29), totalBoxQty: 100,
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
    })
    await pool.query("update customer_plans set amplification_pct = 180 where id = 'PLAN-PRIVATE-SCENARIO'")
    const admin = await login(app, 'admin')
    const colleague = await login(app, 'junyu')
    const state = async () => (await pool.query(`select
      (select count(*)::int from customer_plans where id = 'PLAN-PRIVATE-SCENARIO') as plans,
      (select amplification_pct from customer_plans where id = 'PLAN-PRIVATE-SCENARIO') as persisted_pct,
      (select count(*)::int from calculation_runs) as calculations`)).rows[0]
    const before = await state()

    const scenario = await admin.post('/api/plan-amplifications/scenarios').send({ items: [{
      planId: plan.id, amplificationPct: '150.00', expectedRevision: plan.amplificationRevision,
    }] }).expect(201)
    expect(scenario.body).toMatchObject({ itemCount: 1 })
    expect(scenario.body.viewToken).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const shared = await colleague.get('/api/plan-amplifications').expect(200)
    expect(shared.body.rows).toEqual([expect.objectContaining({ id: plan.id, amplificationPct: '100.00' })])
    const privateView = await admin.get('/api/plan-amplifications')
      .set('X-Stoka-Plan-View', scenario.body.viewToken).expect(200)
    expect(privateView.body.rows).toEqual([expect.objectContaining({ id: plan.id, amplificationPct: '150.00' })])
    await colleague.get('/api/plan-amplifications')
      .set('X-Stoka-Plan-View', scenario.body.viewToken).expect(403, {
        message: '该个人计划视图不属于当前用户',
        code: 'STOKA_PLAN_VIEW_FORBIDDEN',
      })
    expect(await state()).toEqual(before)

    const businessDate = supplyDemandBusinessDate()
    const tableQuery = await admin.post('/api/inspection/supply-demand-table/query')
      .set('X-Stoka-Plan-View', scenario.body.viewToken)
      .send({
        planModel: 'daily_linear', from: businessDate, to: addDays(businessDate, 6), mode: 'day', layout: 'wide',
        customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false,
        filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [], pageSize: 50,
      }).expect(200)
    const secondScenario = await admin.post('/api/plan-amplifications/scenarios').send({ items: [{
      planId: plan.id, amplificationPct: '160.00', expectedRevision: plan.amplificationRevision,
    }] }).expect(201)
    await admin.post('/api/inspection/supply-demand-table/query')
      .set('X-Stoka-Plan-View', secondScenario.body.viewToken)
      .send({ queryId: tableQuery.body.queryId }).expect(410, {
        message: '表格结果已失效，请刷新后重试', code: 'STOKA_TABLE_RESULT_EXPIRED',
      })
    await admin.post('/api/inspection/supply-demand-table/export')
      .set('X-Stoka-Plan-View', secondScenario.body.viewToken)
      .send({ queryId: tableQuery.body.queryId, format: 'csv', scope: 'all' }).expect(410, {
        message: '表格结果已失效，请刷新后重试', code: 'STOKA_TABLE_RESULT_EXPIRED',
      })
    expect(await state()).toEqual(before)

    await pool.query("update customer_plans set amplification_revision = amplification_revision + 1 where id = 'PLAN-PRIVATE-SCENARIO'")
    const stale = await admin.get('/api/plan-amplifications')
      .set('X-Stoka-Plan-View', scenario.body.viewToken).expect(410)
    expect(stale.body).toMatchObject({ code: 'STOKA_PLAN_VIEW_STALE' })
    await admin.post('/api/calculation/run')
      .set('X-Stoka-Plan-View', scenario.body.viewToken).send({}).expect(400, {
        message: '个人计划视图只能用于计划与库存的只读查询',
        code: 'STOKA_PLAN_VIEW_NOT_ALLOWED',
      })
  })
})
