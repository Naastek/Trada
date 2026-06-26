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
  it('returns only active module defaults and writes logs on update', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const list = await agent.get('/api/parameters').expect(200)
    const values = Object.fromEntries(list.body.rows.map((row: { key: string; value_json: number }) => [row.key, row.value_json]))
    const labels = Object.fromEntries(list.body.rows.map((row: { key: string; label: string }) => [row.key, row.label]))
    const timeParameterKeys = list.body.rows
      .filter((row: { category: string }) => row.category === 'time')
      .map((row: { key: string }) => row.key)

    expect(values.production_days).toBeUndefined()
    expect(values.ocean_days).toBeUndefined()
    expect(values.use_business_days_for_clearance).toBeUndefined()
    expect(values.arrival_delay_days).toBe(0)
    expect(values.customs_days).toBe(7)
    expect(values.customs_inspection_days).toBe(0)
    expect(values.port_to_warehouse_days).toBe(3)
    expect(values.ciq_days).toBe(0)
    expect(values.safety_stock_ratio).toBe(10)
    expect(values.alert_runway_warning_days).toBe(14)
    expect(values.alert_runway_critical_days).toBe(7)
    expect(values.overstock_dos_threshold_days).toBe(60)
    expect(values.shipment_delay_warn_days).toBe(5)
    expect(values.risk_lead_p0_days).toBe(7)
    expect(values.risk_lead_p1_days).toBe(14)
    expect(values.risk_lead_p2_days).toBe(30)
    expect(values.demand_consumption_lookback_days).toBe(30)
    expect(labels.safety_stock_ratio).toBe('默认安全库存比例')
    expect(values.safety_stock_days).toBeUndefined()
    expect(values.shipment_delay_alert_days).toBeUndefined()
    expect(values.planning_horizon_days).toBeUndefined()
    expect(values.inspection_delay_days).toBeUndefined()
    expect(values.quota_period_granularity).toBeUndefined()
    expect(values.snapshot_retention_days).toBeUndefined()
    expect(timeParameterKeys.slice(0, 5)).toEqual([
      'arrival_delay_days',
      'customs_inspection_days',
      'customs_days',
      'ciq_days',
      'port_to_warehouse_days',
    ])

    await agent.patch('/api/parameters/customs_days').send({ value: 8 }).expect(200)
    const logs = await pool.query(
      "select count(*)::int as count from operation_logs where object_type = 'parameter' and object_id = 'customs_days'",
    )
    expect(logs.rows[0].count).toBe(1)
  })

  it('rejects invalid day defaults while allowing safety stock ratios', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.patch('/api/parameters/customs_days').send({ value: 1.5 }).expect(400)
    await agent.patch('/api/parameters/arrival_delay_days').send({ value: -1 }).expect(400)
    await agent.patch('/api/parameters/customs_inspection_days').send({ value: 1.5 }).expect(400)
    await agent.patch('/api/parameters/safety_stock_ratio').send({ value: 12.5 }).expect(200)
    await agent.patch('/api/parameters/risk_lead_p0_days').send({ value: 15 }).expect(400)
    await agent.patch('/api/parameters/alert_runway_warning_days').send({ value: 366 }).expect(400)
    await agent.patch('/api/parameters/quota_period_granularity').send({ value: 'month' }).expect(400)
  })

  it('requires authentication for master data reads', async () => {
    const { app } = await createSeededTestApp()
    await request(app).get('/api/products').expect(401)
    await request(app).get('/api/customers').expect(401)
  })
})
