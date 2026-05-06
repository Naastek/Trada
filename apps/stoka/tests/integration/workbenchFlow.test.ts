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

describe('workbench coverage and outbound flow', () => {
  it('registers outbound pickup, aggregates actual pickup demand, updates inventory, and supports undo', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-OUTBOUND', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 20 })
      .expect(201)

    await agent
      .post('/api/outbound')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        inventoryId: 'INV-OUTBOUND',
        occurredOn: '2026-05-10',
        qtyTon: 5,
      })
      .expect(201)
    const second = await agent
      .post('/api/outbound')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        inventoryId: 'INV-OUTBOUND',
        occurredOn: '2026-05-10',
        qtyTon: 3,
      })
      .expect(201)
    expect(second.body).toMatchObject({
      row: {
        qtyTon: '3.000',
        occurredOn: expect.anything(),
        inventoryAfter: {
          onHandQtyTon: '12.000',
          availableQtyTon: '12.000',
          willBreachSafety: false,
        },
      },
    })

    const demand = await pool.query(
      `select id, quantity_ton, status
       from demand_plans
       where customer_id = 'CUST-001'
         and dc_id = 'TST-DC-001'
         and product_id = 'SKU-001'
         and demand_tier = 'actual_pickup'
         and source = 'outbound_registration'
       order by created_at, id`,
    )
    expect(demand.rowCount).toBe(2)
    expect(demand.rows.map((row) => Number(row.quantity_ton))).toEqual([5, 3])
    await agent.patch(`/api/demands/${demand.rows[0].id}`).send({ quantityTon: 6 }).expect(400)
    await agent.delete(`/api/demands/${demand.rows[0].id}`).expect(400)
    const effective = await agent
      .get('/api/effective-demands?customerId=CUST-001&dcId=TST-DC-001&productId=SKU-001&date=2026-05-10')
      .expect(200)
    expect(effective.body.rows).toHaveLength(1)
    expect(effective.body.rows[0]).toMatchObject({
      quantity_ton: '8.000',
      source_tier: 'actual_pickup',
    })
    const inventory = await pool.query("select on_hand_qty_ton, available_qty_ton from inventories where id = 'INV-OUTBOUND'")
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(12)
    expect(Number(inventory.rows[0].available_qty_ton)).toBe(12)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-OUTBOUND-OTHER-WH', warehouseId: 'WH-003', productId: 'SKU-001', onHandQtyTon: 20 })
      .expect(201)
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ('ROUTE-OUTBOUND-OTHER-WH', 'CUST-001', 'TST-DC-001', 'WH-003', 'backup', 99, 1, 'active')
       on conflict do nothing`,
    )
    expect(await getConsumptionRate(pool, 'WH-001', 'SKU-001', 30, '2026-05-10')).toBeCloseTo(8 / 30, 6)
    expect(await getConsumptionRate(pool, 'WH-003', 'SKU-001', 30, '2026-05-10')).toBe(0)

    await agent.post('/api/calculation/run').send({ today: '2026-05-06' }).expect(200)
    const board = await agent.get('/api/coverage/board?period=custom&from=2026-05-01&to=2026-05-31').expect(200)
    const product = board.body.rows
      .find((row: { customerId: string }) => row.customerId === 'CUST-001')
      ?.products.find((row: { productId: string }) => row.productId === 'SKU-001')
    expect(board.body).toMatchObject({
      asOf: expect.any(String),
      lastCalculationAt: expect.any(String),
      period: { from: '2026-05-01', to: '2026-05-31', label: expect.any(String) },
    })
    expect(product).toMatchObject({ requiredQtyTon: '8.000', coveragePercent: '100.0' })
    await agent.get('/api/coverage/board').expect(400)
    await agent.get('/api/coverage/board?period=next_30_days').expect(400)
    await agent.get('/api/coverage/board?period=custom&from=2026-05-31&to=2026-05-01').expect(400)
    const warehouseBoard = await agent.get('/api/coverage/board?period=custom&from=2026-05-01&to=2026-05-31&lens=warehouse_product').expect(200)
    expect(warehouseBoard.body.rows.some((row: { meta?: { warehouseId?: string; productId?: string } }) => (
      row.meta?.warehouseId === 'WH-001' && row.meta?.productId === 'SKU-001'
    ))).toBe(true)

    const stale = await agent
      .post('/api/outbound')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        inventoryId: 'INV-OUTBOUND',
        occurredOn: '2026-05-10',
        qtyTon: 1,
      })
      .expect(201)
    await pool.query("update outbound_logs set created_at = now() - interval '25 hours' where id = $1", [stale.body.row.id])
    await agent.post(`/api/outbound/${stale.body.row.id}/undo`).send({}).expect(400)

    await agent.post(`/api/outbound/${second.body.row.id}/undo`).send({}).expect(200)
    const afterUndo = await pool.query("select quantity_ton, status from demand_plans where id in ($1, $2) order by created_at, id", [
      demand.rows[0].id,
      demand.rows[1].id,
    ])
    expect(afterUndo.rows.map((row) => ({ quantityTon: Number(row.quantity_ton), status: row.status }))).toEqual([
      { quantityTon: 5, status: 'confirmed' },
      { quantityTon: 3, status: 'cancelled' },
    ])
    const logs = await pool.query<{ action_type: string }>(
      `select action_type
       from operation_logs
       where action_type like 'outbound_%'`,
    )
    const counts = logs.rows.reduce<Record<string, number>>((summary, row) => {
      summary[row.action_type] = (summary[row.action_type] ?? 0) + 1
      return summary
    }, {})
    expect(counts).toMatchObject({
      outbound_register: 3,
      outbound_undo: 1,
      outbound_inventory_update: 3,
      outbound_inventory_restore: 1,
      outbound_actual_pickup_sync: 4,
    })
  })

  it('exposes matrix cell drill data and creates comparable snapshots from calculation runs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-MATRIX-001',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandTier: 'detailed_nearterm',
        demandDate: '2026-05-12',
        quantityTon: 10,
      })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-MATRIX-001', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10 })
      .expect(201)

    await agent.post('/api/calculation/run').send({ today: '2026-05-06' }).expect(200)
    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-MATRIX-002',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandTier: 'detailed_nearterm',
        demandDate: '2026-05-19',
        quantityTon: 40,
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

    const diff = await agent
      .get(`/api/snapshots/diff?baseline=${snapshots.rows[0].id}&target=${snapshots.rows[1].id}`)
      .expect(404)
    expect(diff.body.message).toBe('计划快照不存在')
    const latestSnapshots = await pool.query('select * from plan_snapshots order by created_at')
    const latestDiff = await agent
      .get(`/api/snapshots/diff?baseline=${latestSnapshots.rows[0].id}&target=${latestSnapshots.rows[1].id}`)
      .expect(200)
    expect(latestDiff.body.baseline.id).toBe(latestSnapshots.rows[0].id)
    expect(latestDiff.body.target.id).toBe(latestSnapshots.rows[1].id)
    expect(latestDiff.body.worsened).toBeInstanceOf(Array)
    expect(latestDiff.body.categories).toHaveProperty('worsened')

    await agent.get('/api/coverage/matrix?lens=customer_product&weeks=8').expect(400)
    const matrix = await agent.get('/api/coverage/matrix?lens=customer_product&from=2026-05-06&weeks=8').expect(200)
    expect(matrix.body.weeks).toHaveLength(8)
    const row = matrix.body.rows.find((item: { key: string }) => item.key === 'CUST-001::SKU-001')
    expect(row).toBeTruthy()
    expect(row.label).toMatchObject({ primary: '塔斯汀', secondary: '土维艺起酥油' })
    const cell = row.cells.find((item: { weekStart: string }) => item.weekStart === '2026-05-11')
    expect(cell).toBeTruthy()
    expect(typeof cell.coveragePercent).toBe('string')

    const drill = await agent
      .get(`/api/coverage/cell?lens=customer_product&rowKey=${row.key}&isoYear=${cell.isoYear}&isoWeek=${cell.isoWeek}`)
      .expect(200)
    expect(drill.body.context).toMatchObject({ customerId: 'CUST-001', productId: 'SKU-001' })
    expect(drill.body.effectiveDemand.totalQtyTon).toBe('10.000')
    expect(drill.body.demands.length).toBeGreaterThan(0)
    expect(drill.body.allocations).toBeInstanceOf(Array)
    expect(drill.body.shortages).toBeInstanceOf(Array)
    expect(drill.body.alerts).toBeInstanceOf(Array)
  })
})
