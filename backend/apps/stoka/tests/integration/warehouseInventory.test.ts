// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { insertCurrentWeeklyShipmentFixture } from '../fixtures/weeklyShipments'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('warehouse inventory overview', () => {
  it('does not add marker-only inventory-entered shipments to future inbound supply', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
          allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, status)
       values ('INV-OVERVIEW-MARKER', 'WH-001', 'SKU-001', 16, 16, 0, 0, 0, 'normal')`,
    )
    await pool.query(
      `insert into inventory_snapshots
         (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, balance_date, snapshot_at, source)
       values ('SNAP-OVERVIEW-MARKER', 'WH-001', 'SKU-001', 16, 0, 0, 0,
        '2026-06-01', '2026-06-01T08:00:00Z', 'shipment:SHIP-OVERVIEW-MARKER')`,
    )
    await pool.query(
      `insert into shipments
         (id, shipment_code, product_id, quantity_ton, destination_port, target_warehouse_id,
          expected_warehouse_date, expected_available_date, status, inventory_entry_snapshot_id)
       values ('SHIP-OVERVIEW-MARKER', 'SHIP-OVERVIEW-MARKER', 'SKU-001', 16, '上海', 'WH-001',
        '2026-06-05', '2026-06-05', 'planned', 'SNAP-OVERVIEW-MARKER')`,
    )

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-01&horizonDays=60').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(row).toMatchObject({
      currentOnHandQtyTon: '16.000',
      currentAvailableQtyTon: '16.000',
      futureInboundQtyTon: '0.000',
    })
  })

  it('shows warehouse SKU stock and substitutable customer shortage risk', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('CUST-A', 'CUST-A', '客户A')
       on conflict (id) do nothing`,
    )
    await pool.query(
      `update products
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-003', 'SKU-003', '同系列不可替代起酥油', '起酥油', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-WH-TASTIEN-TWY', 'SKU-001', 'CUST-001'),
        ('PCB-WH-A-TWY', 'SKU-001', 'CUST-A'),
        ('PCB-WH-B-ZWY', 'SKU-002', 'CUST-002')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values
        ('PCS-WH-TASTIEN-ZWY', 'CUST-001', 'SKU-001', 'SKU-002', 1)`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-WH-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-WH-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 80 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-WH-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 30 })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-WH-TASTIEN',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 120,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 120 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-WH-A',
        customerId: 'CUST-A',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 70,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 70 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-WH-B',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 50,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 50 }],
      })
      .expect(201)

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60').expect(200)
    expect(overview.body.summary).toMatchObject({
      currentShortageCount: 0,
      futureShortageCount: 1,
      okCount: 0,
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '60.000',
      earliestShortageDate: '2026-06-20',
      affectedCustomerCount: 1,
    })
    const poolRow = overview.body.pools.find((row: { warehouseId: string; productFamily: string }) =>
      row.warehouseId === 'WH-001' && row.productFamily === '起酥油',
    )
    expect(poolRow).toMatchObject({
      warehouseId: 'WH-001',
      productFamily: '起酥油',
      productIds: ['SKU-001', 'SKU-002', 'SKU-003'],
      acceptedCoverageProductIds: ['SKU-001', 'SKU-002'],
      currentAvailableQtyTon: '210.000',
      futureShortageQtyTon: '60.000',
      nearestShortageDate: '2026-06-20',
      riskLevel: 'warning',
      demandCustomerCount: 3,
      affectedCustomerCount: 1,
    })
    expect(poolRow.productLabels).toEqual([
      expect.stringContaining('土维艺'),
      expect.stringContaining('紫维艺'),
      expect.stringContaining('同系列不可替代'),
    ])
    expect(poolRow.acceptedCoverageProductLabels).toEqual([
      expect.stringContaining('土维艺'),
      expect.stringContaining('紫维艺'),
    ])
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('同系列不可替代')
    expect(poolRow.suggestedAction).not.toContain('同系列不可替代')
    expect(poolRow.skuRows.map((row: { productId: string }) => row.productId).sort()).toEqual(['SKU-001', 'SKU-002', 'SKU-003'])

    const soilRow = overview.body.rows.find((row: { warehouseId: string; productId: string }) =>
      row.warehouseId === 'WH-001' && row.productId === 'SKU-001',
    )
    const purpleRow = overview.body.rows.find((row: { warehouseId: string; productId: string }) =>
      row.warehouseId === 'WH-001' && row.productId === 'SKU-002',
    )

    expect(soilRow).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      productFamily: '起酥油',
      currentAvailableQtyTon: '100.000',
      futureShortageQtyTon: '60.000',
      nearestShortageDate: '2026-06-20',
      nearestShortageCustomerId: 'CUST-001',
      riskLevel: 'warning',
    })
    expect(soilRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual([
      'CUST-001',
      'CUST-A',
    ])
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-A'))
      .toMatchObject({ requiredQtyTon: '70.000', shortageQtyTon: '0.000' })
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-001'))
      .toMatchObject({ requiredQtyTon: '120.000', allocatedQtyTon: '60.000', shortageQtyTon: '60.000' })
    expect(soilRow.suggestedAction).toContain('2026-06-20')

    expect(purpleRow).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-002',
      currentAvailableQtyTon: '80.000',
      futureShortageQtyTon: '0.000',
      riskLevel: 'ok',
    })
    expect(purpleRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual(['CUST-002'])
  })

  it('does not overstate accepted coverage SKUs from unaffected pool rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values
        ('CUST-LIMIT', 'CUST-LIMIT', '只认土维艺客户'),
        ('CUST-FLEX', 'CUST-FLEX', '已覆盖灵活客户'),
        ('CUST-NON-SUB', 'CUST-NON-SUB', '独立需求客户')
       on conflict (id) do nothing`,
    )
    await pool.query(
      `update products
       set product_family = '起酥油'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-003', 'SKU-003', '同系列独立需求起酥油', '起酥油', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-LIMIT-TWY', 'SKU-001', 'CUST-LIMIT'),
        ('PCB-FLEX-TWY', 'SKU-001', 'CUST-FLEX'),
        ('PCB-FLEX-ZWY', 'SKU-002', 'CUST-FLEX'),
        ('PCB-NON-SUB', 'SKU-003', 'CUST-NON-SUB')`,
    )

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-LIMIT-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-FLEX-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100 })
      .expect(201)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 10 })
      .expect(201)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-LIMIT',
        customerId: 'CUST-LIMIT',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-FLEX',
        customerId: 'CUST-FLEX',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 10,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 10 }],
      })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-NON-SUB',
        customerId: 'CUST-NON-SUB',
        productId: 'SKU-003',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
      })
      .expect(201)

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60').expect(200)
    const poolRow = overview.body.pools.find((row: { warehouseId: string; productFamily: string }) =>
      row.warehouseId === 'WH-001' && row.productFamily === '起酥油',
    )

    expect(poolRow.productIds).toEqual(['SKU-001', 'SKU-002', 'SKU-003'])
    expect(poolRow.productLabels.join('、')).toContain('紫维艺')
    expect(poolRow.productLabels.join('、')).toContain('同系列独立需求')
    expect(poolRow.acceptedCoverageProductIds).toEqual(['SKU-001', 'SKU-003'])
    expect(poolRow.acceptedCoverageProductLabels.join('、')).toContain('土维艺')
    expect(poolRow.acceptedCoverageProductLabels.join('、')).toContain('同系列独立需求')
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('紫维艺')
    expect(poolRow.suggestedAction).not.toContain('紫维艺')
  })

  it('merges confirmed snapshots and excludes marker-only entered shipments from expected history', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-HISTORY-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)

    await pool.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
         safety_stock_qty_ton, balance_date, snapshot_at, source)
       values
        ('IS-HISTORY-SHIP', 'WH-001', 'SKU-001', 26, 0, 0, 0, '2026-06-02', '2026-06-02T08:00:00Z', 'shipment:SHIP-ENTERED'),
        ('IS-HISTORY-ALIGN', 'WH-001', 'SKU-001', 30, 0, 0, 0, '2026-06-03', '2026-06-03T08:00:00Z', 'manual_alignment'),
        ('IS-HISTORY-UNDO', 'WH-001', 'SKU-001', 14, 0, 0, 0, '2026-06-04', '2026-06-04T08:00:00Z', 'shipment:SHIP-ENTERED:undo')`,
    )

    await pool.query(
      `insert into shipments
        (id, shipment_code, product_id, quantity_ton, origin, destination_port, target_warehouse_id,
         eta, expected_arrival_date, expected_customs_inspection_complete_date,
         expected_customs_complete_date, expected_ciq_certification_date, expected_warehouse_date,
         expected_available_date, status)
       values
        ('SHIP-ENTERED', 'SHIP-ENTERED', 'SKU-001', 16, '印尼', '上海', 'WH-001',
         '2026-06-01', '2026-06-01', '2026-06-01', '2026-06-01', '2026-06-01',
         '2026-06-02', '2026-06-02', 'planned'),
        ('SHIP-EXPECTED', 'SHIP-EXPECTED', 'SKU-001', 12, '印尼', '上海', 'WH-001',
         '2026-07-01', '2026-07-01', '2026-07-01', '2026-07-01', '2026-07-01',
         '2026-07-03', '2026-07-03', 'planned')`,
    )
    await pool.query(
      `update shipments
       set inventory_entered_by = 'USER-ADMIN',
           inventory_entry_snapshot_id = 'IS-HISTORY-SHIP'
       where id = 'SHIP-ENTERED'`,
    )
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-HISTORY-EXPECTED',
      lineId: 'SCHEDULE-LINE-HISTORY-EXPECTED',
      productId: 'SKU-001',
      warehouseId: 'WH-001',
      quantityTon: 12,
      scheduleYear: 2026,
      scheduleWeek: 23,
      availableDate: '2026-06-07',
      snapshotDate: '2026-06-01',
    })
    await pool.query(
      `insert into operation_logs
        (id, user_id, action_type, object_type, object_id, new_value, reason, created_at)
       values
        ('LOG-HISTORY-ALIGN', 'USER-ADMIN', 'inventory_manual_alignment', 'inventory', 'INV-HISTORY-001',
         '{"inventorySnapshotId":"IS-HISTORY-ALIGN"}'::jsonb, '盘点差异对齐', '2026-06-03T08:00:01Z')`,
    )

    const history = await agent
      .get('/api/warehouses/WH-001/inventory-history?productId=SKU-001')
      .expect(200)

    expect(history.body).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-001',
    })
    expect(history.body.points).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'confirmed',
        source: 'shipment:SHIP-ENTERED',
        shipmentId: 'SHIP-ENTERED',
        qtyTon: '16.000',
        balanceQtyTon: '26.000',
      }),
      expect.objectContaining({
        kind: 'confirmed',
        source: 'manual_alignment',
        reason: '盘点差异对齐',
        qtyTon: '30.000',
        balanceQtyTon: '30.000',
      }),
      expect.objectContaining({
        kind: 'confirmed',
        source: 'shipment:SHIP-ENTERED:undo',
        sourceLabel: '船期撤销库存录入',
        shipmentId: 'SHIP-ENTERED',
        qtyTon: '16.000',
        balanceQtyTon: '14.000',
      }),
      expect.objectContaining({
        kind: 'expected',
        source: 'shipment:SCHEDULE-LINE-HISTORY-EXPECTED',
        shipmentId: 'SCHEDULE-LINE-HISTORY-EXPECTED',
        shipmentCode: '2026-W23',
        qtyTon: '12.000',
      }),
    ]))
    expect(history.body.points
      .filter((point: { kind: string }) => point.kind === 'expected')
      .map((point: { shipmentId: string }) => point.shipmentId)).toEqual(['SCHEDULE-LINE-HISTORY-EXPECTED'])
  })

  it('filters inventory history by the current user customer scope', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('UCS-HISTORY-JESSIE', 'USER-JESSIE', 'CUST-001')
       on conflict (user_id, customer_id) do nothing`,
    )

    await admin
      .post('/api/inventories')
      .send({
        id: 'INV-HISTORY-SCOPE-IN',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)
    await admin
      .post('/api/inventories')
      .send({
        id: 'INV-HISTORY-SCOPE-OUT',
        warehouseId: 'WH-001',
        productId: 'SKU-002',
        onHandQtyTon: '20.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)

    const inScope = await jessie
      .get('/api/warehouses/WH-001/inventory-history?productId=SKU-001')
      .expect(200)
    const outOfScope = await jessie
      .get('/api/warehouses/WH-001/inventory-history?productId=SKU-002')
      .expect(200)

    expect(inScope.body.points).toEqual(expect.arrayContaining([
      expect.objectContaining({
        productId: 'SKU-001',
        balanceQtyTon: '10.000',
      }),
    ]))
    expect(outOfScope.body.points).toEqual([])
  })

  it('filters scoped overview inventory and shipments to bound or substitute products only', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')
    await pool.query('delete from product_customer_substitutions')
    await pool.query('delete from product_customer_bindings')
    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('UCS-OVERVIEW-JESSIE', 'USER-JESSIE', 'CUST-001')
       on conflict (user_id, customer_id) do nothing`,
    )
    await pool.query(
      `update products
       set product_family = '范围过滤系列'
       where id in ('SKU-001', 'SKU-002')`,
    )
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-SCOPE-OUT', 'SKU-SCOPE-OUT', '越权库存 SKU', '范围过滤系列', '16kg/箱', 16, 62.5)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
        ('PCB-OVERVIEW-SCOPE-REQ', 'SKU-001', 'CUST-001'),
        ('PCB-OVERVIEW-SCOPE-OTHER', 'SKU-SCOPE-OUT', 'CUST-002')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('PCS-OVERVIEW-SCOPE-SUB', 'CUST-001', 'SKU-001', 'SKU-002', 1)`,
    )

    await admin
      .post('/api/inventories')
      .send({ id: 'INV-OVERVIEW-SCOPE-REQ', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10, balanceDate: '2026-06-01' })
      .expect(201)
    await admin
      .post('/api/inventories')
      .send({ id: 'INV-OVERVIEW-SCOPE-SUB', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 20, balanceDate: '2026-06-01' })
      .expect(201)
    await admin
      .post('/api/inventories')
      .send({ id: 'INV-OVERVIEW-SCOPE-OUT', warehouseId: 'WH-001', productId: 'SKU-SCOPE-OUT', onHandQtyTon: 999, balanceDate: '2026-06-01' })
      .expect(201)
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-SCOPE-OUT',
      lineId: 'SCHEDULE-LINE-OVERVIEW-SCOPE-OUT',
      productId: 'SKU-SCOPE-OUT',
      warehouseId: 'WH-001',
      quantityTon: 888,
      scheduleYear: 2026,
      scheduleWeek: 23,
      availableDate: '2026-06-07',
      snapshotDate: '2026-06-01',
    })

    const overview = await jessie
      .get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60')
      .expect(200)
    const productIds = overview.body.rows.map((row: { productId: string }) => row.productId)

    expect(productIds).toContain('SKU-001')
    expect(productIds).toContain('SKU-002')
    expect(productIds).not.toContain('SKU-SCOPE-OUT')
    expect(overview.body.rows.reduce((sum: number, row: { currentAvailableQtyTon: string; futureInboundQtyTon: string }) =>
      sum + Number(row.currentAvailableQtyTon) + Number(row.futureInboundQtyTon),
    0)).toBe(30)
  })
})
