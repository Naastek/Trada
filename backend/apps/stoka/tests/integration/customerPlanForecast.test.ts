// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('customer plan forecast warnings', () => {
  it('returns route-level future shortage warnings after saving a plan', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    const response = await agent
      .post('/api/customer-plans?today=2026-06-09')
      .send({
        id: 'PLAN-FORECAST-WARNING',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 80,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 80 }],
      })
      .expect(201)

    expect(response.body.row).toMatchObject({ id: 'PLAN-FORECAST-WARNING' })
    expect(response.body.calculation.calculationRunId).toEqual(expect.stringMatching(/^RUN-/))
    expect(response.body.forecastWarnings).toHaveLength(1)
    expect(response.body.forecastWarnings[0]).toMatchObject({
      planId: 'PLAN-FORECAST-WARNING',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      riskLevel: 'warning',
      shortageDate: '2026-06-20',
      latestWarehouseDate: '2026-06-20',
      requiredQtyTon: '80.000',
      allocatedQtyTon: '0.000',
      shortageQtyTon: '80.000',
    })
    expect(response.body.forecastWarnings[0].suggestedProductIds).toContain('SKU-001')
    expect(response.body.forecastWarnings[0].suggestedAction).toContain('预计缺口80.000吨')
  })
})
