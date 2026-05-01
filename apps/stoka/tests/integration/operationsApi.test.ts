// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('operations api', () => {
  it('rejects demand when customer DC ownership does not match', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-001',
        dcId: 'ZX-DC-JINJIANG',
        productId: 'SKU-001',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(400)
  })

  it('rejects demand when product is not bound to customer', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-009', productCode: 'SKU-009', productName: '未绑定产品', boxConversionRate: 50 })
      .expect(201)
    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-009',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(400)
  })

  it('rejects demand when customer or product has been deleted', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.delete('/api/products/SKU-001').expect(200)
    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(400)

    await agent.delete('/api/customers/CUST-002').expect(200)
    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-002',
        dcId: 'ZX-DC-JINJIANG',
        productId: 'SKU-002',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(400)
  })

  it('updates and deletes customer demand rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-EDIT',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'estimated',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(201)

    const updated = await agent
      .patch('/api/demands/DEM-EDIT')
      .send({ demandType: 'precise', demandDate: '2026-06-12', quantityTon: 25 })
      .expect(200)

    expect(updated.body.row.demandType).toBe('precise')
    expect(updated.body.row.quantityTon).toBe('25')

    await agent.delete('/api/demands/DEM-EDIT').expect(200)

    const stored = await pool.query("select 1 from demand_plans where id = 'DEM-EDIT'")
    expect(stored.rowCount).toBe(0)

    const visibleDemands = await agent.get('/api/demands').expect(200)
    expect(visibleDemands.body.rows.some((row: { id: string }) => row.id === 'DEM-EDIT')).toBe(false)
  })

  it('rejects unsupported demand types and status changes', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'manual_adjustment',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(400)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEM-STATUS',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandType: 'estimated',
        demandDate: '2026-06-10',
        quantityTon: 10,
      })
      .expect(201)

    await agent.patch('/api/demands/DEM-STATUS').send({ demandType: 'manual_adjustment' }).expect(400)
    await agent.patch('/api/demands/DEM-STATUS').send({ status: 'draft' }).expect(400)
    await agent.delete('/api/demands/DEM-STATUS').expect(200)
    await agent.patch('/api/demands/DEM-STATUS').send({ quantityTon: 20 }).expect(404)
  })

  it('splits customer-level estimated demand across active DCs by configured ratios', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query(
      `update customer_dcs
       set demand_split_ratio = case id
         when 'TST-DC-001' then 50
         when 'TST-DC-002' then 30
         when 'TST-DC-003' then 20
         else 0
       end
       where customer_id = 'CUST-001'`,
    )

    const created = await agent
      .post('/api/demands')
      .send({
        id: 'DEM-TOTAL',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        demandType: 'estimated',
        demandDate: '2026-06-10',
        quantityTon: 100,
      })
      .expect(201)

    expect(created.body.rows).toHaveLength(3)
    expect(created.body.rows.map((row: { dcId: string; quantityTon: string }) => [row.dcId, row.quantityTon])).toEqual([
      ['TST-DC-001', '50.000'],
      ['TST-DC-002', '30.000'],
      ['TST-DC-003', '20.000'],
    ])

    const stored = await pool.query(
      `select dc_id, quantity_ton, source
       from demand_plans
       where id like 'DEM-TOTAL-%'
       order by dc_id`,
    )
    expect(
      stored.rows.map((row) => ({
        dc_id: row.dc_id,
        quantity_ton: Number(row.quantity_ton),
        source: row.source,
      })),
    ).toEqual([
      { dc_id: 'TST-DC-001', quantity_ton: 50, source: 'customer_total_estimate_split' },
      { dc_id: 'TST-DC-002', quantity_ton: 30, source: 'customer_total_estimate_split' },
      { dc_id: 'TST-DC-003', quantity_ton: 20, source: 'customer_total_estimate_split' },
    ])
  })

  it('rejects customer-level estimated demand when no split ratios are configured', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query("update customer_dcs set demand_split_ratio = 0 where customer_id = 'CUST-001'")

    await agent
      .post('/api/demands')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        demandType: 'estimated',
        demandDate: '2026-06-10',
        quantityTon: 100,
      })
      .expect(400)
  })

  it('creates demand from historical quantities and manual adjustment', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const forecast = await agent
      .post('/api/historical-forecasts')
      .send({
        customerId: 'CUST-002',
        dcId: 'ZX-DC-JINJIANG',
        productId: 'SKU-002',
        demandDate: '2026-06-10',
        lastYearQtyTon: 80,
        twoYearsAgoQtyTon: 120,
        manualAdjustmentRate: 10,
      })
      .expect(201)

    expect(forecast.body.row.baseForecastQtyTon).toBe('100.000')
    expect(forecast.body.row.finalForecastQtyTon).toBe('110.000')

    const demands = await agent.get('/api/demands').expect(200)
    expect(
      demands.body.rows.some(
        (row: { customer_id: string; source: string; quantity_ton: string | number }) =>
          row.customer_id === 'CUST-002' && row.source === 'historical_manual' && Number(row.quantity_ton) === 110,
      ),
    ).toBe(true)

    const history = await pool.query(
      `select count(*)::int as count,
              array_agg(source_year order by source_year desc) as years,
              array_agg(period_start order by source_year desc) as dates
       from historical_sales
       where customer_id = 'CUST-002' and dc_id = 'ZX-DC-JINJIANG'`,
    )
    expect(history.rows[0].count).toBe(2)
    expect(history.rows[0].years).toEqual([2025, 2024])
    expect(
      history.rows[0].dates.map((value: unknown) =>
        value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10),
      ),
    ).toEqual(['2025-06-10', '2024-06-10'])
  })

  it('creates inventory and shipment with expected available date', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const inventory = await agent
      .post('/api/inventories')
      .send({ id: 'INV-001', warehouseId: 'WH-003', productId: 'SKU-001', batchNo: 'LEGACY-BATCH', onHandQtyTon: 300 })
      .expect(201)
    expect(inventory.body.row.availableQtyTon).toBe('300.000')
    expect(inventory.body.row).not.toHaveProperty('batchNo')

    const visibleInventories = await agent.get('/api/inventories').expect(200)
    const visibleInventory = visibleInventories.body.rows.find((row: { id: string }) => row.id === 'INV-001')
    expect(visibleInventory).toBeTruthy()
    expect(visibleInventory).not.toHaveProperty('batch_no')

    const shipment = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-001',
        shipmentCode: 'SHIP-001',
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '南沙港',
        targetWarehouseId: 'WH-003',
        eta: '2026-06-01',
        customsDays: 7,
        inspectionDelayDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)
    expect(shipment.body.row.expectedAvailableDate).toBe('2026-06-11')

    const logs = await pool.query('select count(*)::int as count from operation_logs')
    expect(logs.rows[0].count).toBeGreaterThanOrEqual(2)
  })

  it('updates inventory and allows one vessel to carry multiple product lines', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-EDIT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    const inventory = await agent
      .patch('/api/inventories/INV-EDIT')
      .send({ onHandQtyTon: 120, allocatedQtyTon: 20, frozenQtyTon: 5, safetyStockQtyTon: 10, status: 'normal' })
      .expect(200)
    expect(inventory.body.row.availableQtyTon).toBe('90.000')
    expect(inventory.body.row).not.toHaveProperty('frozenQtyTon')

    const sharedVessel = 'VESSEL-ALPHA-01'
    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-LINE-001',
        shipmentCode: 'SHIP-LINE-001',
        vesselCode: sharedVessel,
        productId: 'SKU-001',
        quantityTon: 100,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 7,
        inspectionDelayDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)

    const secondLine = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-LINE-002',
        shipmentCode: 'SHIP-LINE-002',
        vesselCode: sharedVessel,
        productId: 'SKU-002',
        quantityTon: 60,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 7,
        inspectionDelayDays: 0,
        portToWarehouseDays: 3,
      })
      .expect(201)
    expect(secondLine.body.row.vesselCode).toBe(sharedVessel)

    const updatedShipment = await agent
      .patch('/api/shipments/SHIP-LINE-002')
      .send({ eta: '2026-06-03', inspectionDelayDays: 2, status: 'inspection' })
      .expect(200)
    expect(updatedShipment.body.row.expectedAvailableDate).toBe('2026-06-15')
    expect(updatedShipment.body.row.status).toBe('inspection')
  })

  it('creates multiple shipment lines in one bulk request', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const sharedVessel = 'VESSEL-BULK-01'

    const result = await agent
      .post('/api/shipments/bulk')
      .send({
        vesselCode: sharedVessel,
        destinationPort: '外部传入港口',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        lines: [
          { productId: 'SKU-001', quantityTon: 100 },
          { productId: 'SKU-002', quantityTon: 60 },
        ],
      })
      .expect(201)

    expect(result.body.rows).toHaveLength(2)
    expect(result.body.rows.every((row: { origin: string; destinationPort: string }) => row.origin === '印尼')).toBe(true)
    expect(result.body.rows.every((row: { origin: string; destinationPort: string }) => row.destinationPort === '上海')).toBe(true)
    const visibleShipments = await agent.get('/api/shipments').expect(200)
    expect(visibleShipments.body.rows.filter((row: { vessel_code: string }) => row.vessel_code === sharedVessel)).toHaveLength(2)
    expect(
      visibleShipments.body.rows
        .filter((row: { vessel_code: string }) => row.vessel_code === sharedVessel)
        .every((row: { origin: string; destination_port: string }) => row.origin === '印尼' && row.destination_port === '上海'),
    ).toBe(true)
  })

  it('rejects invalid inventory quantity updates instead of coercing them to zero', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-BAD-QTY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)

    await agent
      .patch('/api/inventories/INV-BAD-QTY')
      .send({ onHandQtyTon: 'abc' })
      .expect(400)
  })

  it('deletes inventory and shipment records', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-DELETE', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-DELETE',
        shipmentCode: 'SHIP-DELETE',
        productId: 'SKU-001',
        quantityTon: 40,
        destinationPort: '上海港',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
      })
      .expect(201)

    await agent.delete('/api/inventories/INV-DELETE').expect(200)
    await agent.delete('/api/shipments/SHIP-DELETE').expect(200)

    const inventory = await pool.query("select 1 from inventories where id = 'INV-DELETE'")
    expect(inventory.rowCount).toBe(0)
    const shipment = await pool.query("select 1 from shipments where id = 'SHIP-DELETE'")
    expect(shipment.rowCount).toBe(0)

    const visibleInventories = await agent.get('/api/inventories').expect(200)
    expect(visibleInventories.body.rows.some((row: { id: string }) => row.id === 'INV-DELETE')).toBe(false)
    const visibleShipments = await agent.get('/api/shipments').expect(200)
    expect(visibleShipments.body.rows.some((row: { id: string }) => row.id === 'SHIP-DELETE')).toBe(false)
  })
})
