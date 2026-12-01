// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createCustomerPlan } from '../../server/modules/customerPlan/customerPlanService'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

describe('retired local plan and order mutations', () => {
  it('returns 410 for every legacy write path without changing business or audit data', async () => {
    const { app, pool } = await createSeededTestApp()
    await createCustomerPlan(pool, 'USER-ADMIN', {
      id: 'PLAN-LOCAL-RETIRED',
      customerId: 'CUST-001',
      productId: 'SKU-001',
      planStartDate: '2026-09-01',
      planEndDate: '2026-09-30',
      totalBoxQty: 100,
      source: 'manual',
      splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
    })
    await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-LOCAL-RETIRED',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      arrivalDate: '2026-09-10',
      boxQty: 100,
      source: 'manual',
    })
    const before = await pool.query<{
      plans: number; orders: number; logs: number; calculations: number
    }>(`select
      (select count(*)::int from customer_plans) as plans,
      (select count(*)::int from actual_pickups) as orders,
      (select count(*)::int from operation_logs) as logs,
      (select count(*)::int from calculation_runs) as calculations`)

    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    const planMessage = /请使用网页端自然月矩阵维护客户计划/
    const orderMessage = /客户订单已统一由合同履约（Pacta）同步/

    await agent.post('/api/customer-plans').send({ customerId: 'CUST-001' }).expect(410).expect(({ body }) => {
      expect(body.message).toMatch(planMessage)
    })
    await agent.patch('/api/customer-plans/PLAN-LOCAL-RETIRED').send({ planEndDate: '2026-10-31' }).expect(410)
    await agent.post('/api/customer-plans/bulk-update').send({
      ids: ['PLAN-LOCAL-RETIRED'], patch: { planEndDate: '2026-10-31' },
    }).expect(410)
    await agent.delete('/api/customer-plans/PLAN-LOCAL-RETIRED').expect(410)

    await agent.post('/api/customer-orders').send({ customerId: 'CUST-001' }).expect(410).expect(({ body }) => {
      expect(body.message).toMatch(orderMessage)
    })
    await agent.post('/api/customer-orders/feasibility').send({ customerId: 'CUST-001' }).expect(410)
    await agent.patch('/api/customer-orders/ORDER-LOCAL-RETIRED').send({ remark: '不得写入' }).expect(410)
    await agent.post('/api/customer-orders/bulk-update').send({
      ids: ['ORDER-LOCAL-RETIRED'], patch: { remark: '不得写入' },
    }).expect(410)
    await agent.delete('/api/customer-orders/ORDER-LOCAL-RETIRED').expect(410)
    await agent.get('/api/customer-orders/template').expect(410)
    await agent.post('/api/customer-orders/import/preview').expect(410)
    await agent.post('/api/customer-orders/import/confirm').expect(410)

    expect(await pool.query(`select
      (select count(*)::int from customer_plans) as plans,
      (select count(*)::int from actual_pickups) as orders,
      (select count(*)::int from operation_logs) as logs,
      (select count(*)::int from calculation_runs) as calculations`)).toEqual(before)
  })
})
