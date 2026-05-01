// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('parameters api', () => {
  it('returns default calculation parameters and writes logs on update', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const list = await agent.get('/api/parameters').expect(200)
    const values = Object.fromEntries(list.body.rows.map((row: { key: string; value_json: number }) => [row.key, row.value_json]))

    expect(values.production_days).toBe(15)
    expect(values.ocean_days).toBe(30)
    expect(values.customs_days).toBe(7)
    expect(values.port_to_warehouse_days).toBe(3)
    expect(values.inspection_delay_days).toBe(0)
    expect(values.safety_stock_days).toBe(7)
    expect(values.safety_stock_ratio).toBe(0.1)
    expect(values.shipment_delay_alert_days).toBe(3)
    expect(values.planning_horizon_days).toBe(180)

    await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(200)
    const logs = await pool.query(
      "select count(*)::int as count from operation_logs where object_type = 'parameter' and object_id = 'customs_days'",
    )
    expect(logs.rows[0].count).toBe(1)
  })

  it('requires authentication for master data reads', async () => {
    const { app } = await createSeededTestApp()
    await request(app).get('/api/products').expect(401)
    await request(app).get('/api/customers').expect(401)
  })
})
