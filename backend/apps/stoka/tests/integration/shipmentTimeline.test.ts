// @vitest-environment node
import request from 'supertest'
import { describe, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

describe('retired per-shipment timeline', () => {
  it('does not expose timing calculation or inventory-entry operations after the weekly schedule cutover', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/shipments/calculate-dates').send({ eta: '2026-09-01' }).expect(410, {
      message: '逐票船期操作已退役，请使用每周在途快照导入',
    })
    await agent.post('/api/shipments/SHIP-001/enter-inventory').send({}).expect(404)
    await agent.patch('/api/shipments/SHIP-001').send({}).expect(410, {
      message: '逐票船期操作已退役，请使用每周在途快照导入',
    })
  })
})
