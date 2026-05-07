// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { getConsumptionRate } from '../../server/modules/inventory/inventoryService'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('workbench coverage and actual pickup flow', () => {
  it('keeps actual pickup separate from legacy demand rows and feeds consumption rate', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-ACTUAL-PICKUP', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 20 })
      .expect(201)

    await agent
      .post('/api/actual-pickups')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-SUZHOU',
        productId: 'SKU-001',
        outboundDate: '2026-05-10',
        qtyTon: 8,
      })
      .expect(201)

    const demandRows = await pool.query(
      `select 1
       from demand_plans
       where customer_id = 'CUST-001'
         and dc_id = 'TST-DC-SUZHOU'
         and product_id = 'SKU-001'`,
    )
    expect(demandRows.rowCount).toBe(0)
    expect(await getConsumptionRate(pool, 'WH-001', 'SKU-001', 30, '2026-05-10')).toBeCloseTo(8 / 30, 6)
  })

  it('exposes coverage board, matrix drill data, and comparable snapshots from customer plans', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-MATRIX-001',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-12',
        planEndDate: '2026-05-12',
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 16 }],
      })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-MATRIX-001', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 16 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-05-06' }).expect(200)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-MATRIX-002',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-05-19',
        planEndDate: '2026-05-19',
        totalQtyTon: 32,
        planningBufferPct: 100,
        splits: [{ dcId: 'TST-DC-SUZHOU', splitQtyTon: 32 }],
      })
      .expect(201)
    await agent.post('/api/calculation/run').send({ today: '2026-05-06' }).expect(200)

    const snapshots = await pool.query('select * from plan_snapshots order by created_at')
    expect(snapshots.rowCount).toBe(2)
    await agent.post(`/api/snapshots/${snapshots.rows[0].id}/pin`).send({}).expect(200)
    await pool.query("update plan_snapshots set created_at = now() - interval '181 days'")
    await agent.post('/api/calculation/run').send({ today: '2026-05-06' }).expect(200)
    const retainedSnapshots = await pool.query<{ id: string; pinned: boolean }>('select id, pinned from plan_snapshots order by created_at')
    expect(retainedSnapshots.rows.some((row) => row.id === snapshots.rows[0].id && row.pinned)).toBe(true)
    expect(retainedSnapshots.rows.some((row) => row.id === snapshots.rows[1].id)).toBe(false)

    const latestSnapshots = await pool.query('select * from plan_snapshots order by created_at')
    const latestDiff = await agent
      .get(`/api/snapshots/diff?baseline=${latestSnapshots.rows[0].id}&target=${latestSnapshots.rows[1].id}`)
      .expect(200)
    expect(latestDiff.body.baseline.id).toBe(latestSnapshots.rows[0].id)
    expect(latestDiff.body.target.id).toBe(latestSnapshots.rows[1].id)
    expect(latestDiff.body.categories).toHaveProperty('worsened')

    const board = await agent.get('/api/coverage/board?period=custom&from=2026-05-01&to=2026-05-31').expect(200)
    const product = board.body.rows
      .find((row: { customerId: string }) => row.customerId === 'CUST-001')
      ?.products.find((row: { productId: string }) => row.productId === 'SKU-001')
    expect(board.body).toMatchObject({
      asOf: expect.any(String),
      lastCalculationAt: expect.any(String),
      period: { from: '2026-05-01', to: '2026-05-31', label: expect.any(String) },
    })
    expect(product).toMatchObject({ requiredQtyTon: '48.000', coveragePercent: '33.3' })

    const matrix = await agent.get('/api/coverage/matrix?lens=customer_product&from=2026-05-06&weeks=8').expect(200)
    expect(matrix.body.weeks).toHaveLength(8)
    const row = matrix.body.rows.find((item: { key: string }) => item.key === 'CUST-001::SKU-001')
    expect(row).toBeTruthy()
    expect(row.label).toMatchObject({ primary: '塔斯汀', secondary: '土维艺起酥油' })
    const cell = row.cells.find((item: { weekStart: string }) => item.weekStart === '2026-05-12')
      ?? row.cells.find((item: { weekStart: string }) => item.weekStart === '2026-05-11')
    expect(cell).toBeTruthy()

    const drill = await agent
      .get(`/api/coverage/cell?lens=customer_product&rowKey=${row.key}&isoYear=${cell.isoYear}&isoWeek=${cell.isoWeek}`)
      .expect(200)
    expect(drill.body.context).toMatchObject({ customerId: 'CUST-001', productId: 'SKU-001' })
    expect(Number(drill.body.effectiveDemand.totalQtyTon)).toBeGreaterThan(0)
    expect(drill.body.effectiveDemand.sourceTier).toBe('customer_plan')
    expect(drill.body.demands.length).toBeGreaterThan(0)
    expect(drill.body.allocations).toBeInstanceOf(Array)
    expect(drill.body.shortages).toBeInstanceOf(Array)
    expect(drill.body.alerts).toBeInstanceOf(Array)
  })
})
