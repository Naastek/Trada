// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('retired manual customer-order entry and XLSX import', () => {
  it('requires authentication and write permission, then returns 410 without writing orders', async () => {
    const { app, pool } = await createSeededTestApp()
    const payload = {
      id: 'ORDER-RETIRED-NO-WRITE',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      arrivalDate: '2026-09-04',
      qtyTon: '1.600',
    }
    const before = await pool.query('select count(*)::int as count from actual_pickups')

    await request(app).post('/api/customer-orders').send(payload).expect(401)

    const denied = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    await denied.post('/api/customer-orders').send(payload).expect(403)
    await denied.get('/api/customer-orders/template?customerId=CUST-001').expect(403)

    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const retired = { message: '客户订单已统一由合同履约（Pacta）同步，计划（Stoka）内仅提供只读查看；本地录入、编辑与导入接口已停用' }
    await admin.post('/api/customer-orders').send(payload).expect(410, retired)
    await admin.get('/api/customer-orders/template?customerId=CUST-001').expect(410, retired)
    await admin.post('/api/customer-orders/import/preview?customerId=CUST-001').attach('file', Buffer.from('not processed'), 'orders.xlsx').expect(410, retired)
    await admin.post('/api/customer-orders/import/confirm?customerId=CUST-001').attach('file', Buffer.from('not processed'), 'orders.xlsx').expect(410, retired)

    expect(await pool.query('select count(*)::int as count from actual_pickups')).toEqual(before)
  })
})
