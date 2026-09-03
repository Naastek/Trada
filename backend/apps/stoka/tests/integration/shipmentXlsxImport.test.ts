// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

describe('retired shipment workbook routes', () => {
  it('exposes the reusable inventory-template definitions to the weekly schedule importer', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent.get('/api/shipments/import/templates').expect(200)

    expect(response.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'INV-IMPORT-TPL-AASTAR', name: 'AAStar 货代模板' }),
    ]))
  })

  it('returns a clear retirement response for the old per-shipment template endpoint', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/shipments').send({}).expect(410, {
      message: '逐票船期录入已退役，请使用每周在途快照导入',
    })
  })
})
