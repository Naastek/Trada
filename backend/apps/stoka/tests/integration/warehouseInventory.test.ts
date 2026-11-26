// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { insertCurrentWeeklyShipmentFixture } from '../fixtures/weeklyShipments'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { getForecastWarningsForCustomerPlans } from '../../server/modules/warehouseInventory/warehouseInventoryService'
import {
  createCurrentFeishuOrderFixture,
  createCurrentFeishuPlanFixture,
  installCurrentFeishuTestSource,
} from '../fixtures/feishuSource'
import {
  createCurrentFeishuInventoryFixture,
  installCurrentFeishuInventorySource,
} from '../fixtures/feishuInventorySource'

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

async function insertEmptyCurrentTransitSnapshot(
  pool: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  id: string,
  inventoryIds: string[] = [],
) {
  await pool.query('update shipment_schedule_snapshots set is_current = false')
  await pool.query(
    `insert into shipment_schedule_snapshots
       (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
        file_sha256, is_current, confirmed_by)
     values ($1, '2026-06-09', 2026, 'INV-IMPORT-TPL-AASTAR', 'AAStar 库存模板',
       '{}'::jsonb, $2, true, 'USER-ADMIN')`,
    [id, `fixture-${id}`],
  )
  await installCurrentFeishuInventorySource(pool, { snapshotId: id, snapshotDate: '2026-06-09', inventoryIds })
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
         (id, warehouse_id, product_id, on_hand_qty_ton, status)
       values ('INV-OVERVIEW-MARKER', 'WH-001', 'SKU-001', 16, 'normal')`,
    )
    await installCurrentFeishuInventorySource(pool, {
      inventoryIds: ['INV-OVERVIEW-MARKER'], historyIds: ['SNAP-OVERVIEW-MARKER'],
    })
    await pool.query(
      `insert into inventory_snapshots
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, snapshot_at, source)
       values ('SNAP-OVERVIEW-MARKER', 'WH-001', 'SKU-001', 16,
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
      currentInventoryQtyTon: '16.000',
      futureInboundQtyTon: '0.000',
    })
  })

  it('returns an unknown current inventory fact as null and does not total it in its product pool', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query('delete from inventories')
    await pool.query("update products set product_family = '库存事实待确认测试' where id in ('SKU-001', 'SKU-002')")
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, source_snapshot_id, status)
       values ('INV-OVERVIEW-KNOWN', 'WH-001', 'SKU-001', 12, '2026-06-09', 'feishu_sheets',
        'SCHEDULE-OVERVIEW-UNKNOWN-FACT', 'normal')`,
    )
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-UNKNOWN-FACT',
      lineId: 'LINE-OVERVIEW-UNKNOWN-FACT',
      productId: 'SKU-002',
      warehouseId: 'WH-001',
      quantityTon: 4,
      scheduleYear: 2026,
      scheduleWeek: 24,
      availableDate: '2026-06-14',
      snapshotDate: '2026-06-09',
    })
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-UNKNOWN-FACT',
      snapshotDate: '2026-06-09',
      inventoryIds: ['INV-OVERVIEW-KNOWN'],
    })

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=10').expect(200)
    const knownRow = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    const unknownRow = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-002',
    )
    const poolRow = overview.body.pools.find((item: { warehouseId: string; productFamily: string }) =>
      item.warehouseId === 'WH-001' && item.productFamily === '库存事实待确认测试',
    )

    expect(knownRow).toMatchObject({ currentInventoryQtyTon: '12.000' })
    expect(unknownRow).toMatchObject({ currentInventoryQtyTon: null })
    expect(unknownRow).not.toHaveProperty('currentOnHandQtyTon')
    expect(unknownRow).not.toHaveProperty('currentAvailableQtyTon')
    expect(poolRow).toMatchObject({ currentInventoryQtyTon: null })
  })

  it('lets an older D baseline cover today’s order before a future plan uses the same balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('CUST-OVERVIEW-HISTORY', 'CUST-OVERVIEW-HISTORY', '回放计划客户')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-OVERVIEW-HISTORY', 'SKU-001', 'CUST-OVERVIEW-HISTORY')`,
    )
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-OVERVIEW-EFFECTIVE-DATE',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 100,
        balanceDate: '2026-09-01',
    })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      id: 'ORDER-OVERVIEW-TODAY', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
      arrivalDate: '2026-09-02', qtyTon: 80,
    })
    for (const [id, start, end, quantity] of [
      ['PLAN-OVERVIEW-FUTURE', '2026-09-03', '2026-09-03', 50],
    ] as const) {
      await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
          id,
          customerId: 'CUST-OVERVIEW-HISTORY',
          productId: 'SKU-001',
          planStartDate: start,
          planEndDate: end,
          totalQtyTon: quantity,
          splits: [{ warehouseId: 'WH-001', splitQtyTon: quantity }],
      })
    }

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-HISTORY-EMPTY', ['INV-OVERVIEW-EFFECTIVE-DATE'])

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-09-02&horizonDays=10').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )

    // An older D=09-01 balance is available on 09-02: 100 - 80 (today's order)
    // leaves 20 for the 09-03 plan, so its 50-ton requirement has a 30-ton gap.
    expect(row).toMatchObject({
      currentInventoryQtyTon: '100.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '30.000',
      nearestShortageDate: '2026-09-03',
      riskLevel: 'warning',
    })
    expect(row.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-001'))
      .toMatchObject({ requiredQtyTon: '80.000', allocatedQtyTon: '80.000', shortageQtyTon: '0.000' })
    expect(row.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-OVERVIEW-HISTORY'))
      .toMatchObject({ requiredQtyTon: '50.000', allocatedQtyTon: '20.000', shortageQtyTon: '30.000' })
  })

  it('makes a current-day arrival usable for an older D baseline', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query('delete from inventories')
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-OVERVIEW-TODAY-ARRIVAL',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 100,
        balanceDate: '2026-09-05',
    })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      id: 'ORDER-OVERVIEW-TODAY-ARRIVAL', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
      arrivalDate: '2026-09-06', qtyTon: 110,
    })
    await pool.query('update shipment_schedule_snapshots set is_current = false')
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-TODAY-ARRIVAL',
      lineId: 'SCHEDULE-LINE-OVERVIEW-TODAY-ARRIVAL',
      productId: 'SKU-001',
      warehouseId: 'WH-001',
      quantityTon: 20,
      scheduleYear: 2026,
      scheduleWeek: 36,
      availableDate: '2026-09-06',
      snapshotDate: '2026-09-05',
    })
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-TODAY-ARRIVAL', snapshotDate: '2026-09-05', inventoryIds: ['INV-OVERVIEW-TODAY-ARRIVAL'],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-OVERVIEW-TODAY-ARRIVAL',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-09-07',
        planEndDate: '2026-09-07',
        totalQtyTon: 20,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 20 }],
    })

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-09-06&horizonDays=10').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(row).toMatchObject({
      futureInboundQtyTon: '20.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '10.000',
      nearestShortageDate: '2026-09-07',
      riskLevel: 'warning',
    })
  })

  it('uses the confirmed Feishu current inventory fact without a retired allocation debt', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, status)
       values ('INV-OVERVIEW-NEGATIVE-DATE', 'WH-001', 'SKU-001', 5,
        '2026-09-05', 'normal')`,
    )
    const source = await installCurrentFeishuTestSource(pool)
    await pool.query('update shipment_schedule_snapshots set is_current = false')
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-NEGATIVE-DATE',
      lineId: 'SCHEDULE-LINE-OVERVIEW-NEGATIVE-DATE',
      productId: 'SKU-001',
      warehouseId: 'WH-001',
      quantityTon: 3,
      scheduleYear: 2026,
      scheduleWeek: 36,
      availableDate: '2026-09-06',
      snapshotDate: '2026-09-05',
    })
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-NEGATIVE-DATE', snapshotDate: '2026-09-05', inventoryIds: ['INV-OVERVIEW-NEGATIVE-DATE'],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-OVERVIEW-NEGATIVE-DATE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-09-07',
        planEndDate: '2026-09-07',
        totalQtyTon: 3.2,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 3.2 }],
    })

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-09-06&horizonDays=10').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )

    // Current inventory is the confirmed 5-ton Feishu fact. Retired allocation
    // debt is not carried forward, so the 3.2-ton plan remains covered.
    expect(row).toMatchObject({
      currentInventoryQtyTon: '5.000',
      futureInboundQtyTon: '3.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: null,
      riskLevel: 'ok',
    })
  })

  it('clips ISO-week historical plan demand at each SKU’s own effective date', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('CUST-OVERVIEW-ISO-ORDER', 'CUST-OVERVIEW-ISO-ORDER', 'ISO 周订单客户')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-OVERVIEW-ISO-ORDER', 'SKU-002', 'CUST-OVERVIEW-ISO-ORDER')`,
    )
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-OVERVIEW-ISO-EARLY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 1, balanceDate: '2026-09-01' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-OVERVIEW-ISO-LATE', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100, balanceDate: '2026-09-04' })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-OVERVIEW-ISO-LATE',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-09-01',
        planEndDate: '2026-09-07',
        totalQtyTon: 70,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 70 }],
    })
    await createCurrentFeishuOrderFixture(pool, 'USER-ADMIN', source, {
      id: 'ORDER-OVERVIEW-ISO', customerId: 'CUST-OVERVIEW-ISO-ORDER', warehouseId: 'WH-001', productId: 'SKU-002',
      arrivalDate: '2026-09-08', qtyTon: 80,
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-ISO-EMPTY', ['INV-OVERVIEW-ISO-EARLY', 'INV-OVERVIEW-ISO-LATE'])

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-09-08&horizonDays=10').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-002',
    )
    // The plan ended before the observation date and was not fulfilled; it is
    // not replayed against the physical D-day inventory. Only the 09-08 order
    // is considered from the 100-ton balance.
    expect(row).toMatchObject({
      currentShortageQtyTon: '0.000',
      nearestShortageDate: null,
      riskLevel: 'ok',
    })
  })

  it('marks a stock record without an effective date as forecast-unknown', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, status)
       values ('INV-OVERVIEW-UNKNOWN-DATE', 'WH-001', 'SKU-001', 10, 'normal')`,
    )
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-OVERVIEW-UNKNOWN-DATE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-10',
        planEndDate: '2026-06-10',
        totalQtyTon: 3.2,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 3.2 }],
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-UNKNOWN-DATE-EMPTY', ['INV-OVERVIEW-UNKNOWN-DATE'])
    await installCurrentFeishuInventorySource(pool, { inventoryIds: ['INV-OVERVIEW-UNKNOWN-DATE'] })

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=10').expect(200)
    const row = overview.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(row).toMatchObject({
      currentInventoryQtyTon: '10.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: null,
      riskLevel: 'unknown',
      forecastKnown: false,
    })
    expect(row.suggestedAction).toContain('库存有效日期待确认')
  })

  it('does not turn a missing transit snapshot into zero-supply shortages and accepts an explicit empty snapshot', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from actual_pickups')
    await pool.query('delete from customer_plans')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    await pool.query('delete from inventories')
    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
      id: 'INV-OVERVIEW-MISSING-TRANSIT', warehouseId: 'WH-001', productId: 'SKU-001',
      onHandQtyTon: 10, balanceDate: '2026-06-09',
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
      id: 'PLAN-OVERVIEW-MISSING-TRANSIT', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: '2026-06-10', planEndDate: '2026-06-10', totalQtyTon: 20,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 20 }],
    })
    await pool.query('update feishu_inventory_settings set last_snapshot_id = null')
    await pool.query('update shipment_schedule_snapshots set is_current = false')

    const missing = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=10').expect(200)
    const missingRow = missing.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(missing.body.transitSnapshotAvailable).toBe(false)
    // Without a confirmed batch, the Sheets-only reader must not surface the
    // last source-owned balance as a fallback fact.
    expect(missingRow).toBeUndefined()

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-EXPLICIT-EMPTY', ['INV-OVERVIEW-MISSING-TRANSIT'])
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-EXPLICIT-EMPTY', snapshotDate: '2026-06-09', inventoryIds: ['INV-OVERVIEW-MISSING-TRANSIT'],
    })
    const explicitEmpty = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=10').expect(200)
    const knownRow = explicitEmpty.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(explicitEmpty.body.transitSnapshotAvailable).toBe(true)
    expect(knownRow).toMatchObject({
      forecastKnown: true,
      futureInboundQtyTon: '0.000',
      futureShortageQtyTon: '10.000',
      nearestShortageDate: '2026-06-10',
      riskLevel: 'warning',
    })

    await pool.query(
      "update shipment_schedule_snapshots set sheet_sources = $1::jsonb where id = 'SCHEDULE-OVERVIEW-EXPLICIT-EMPTY'",
      [JSON.stringify([{ sheetName: '其他产品', productId: 'SKU-002', inventoryDate: '2026-06-09', transitDate: '2026-06-09', scheduleYear: 2026 }])],
    )
    const partial = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=10').expect(200)
    const partialRow = partial.body.rows.find((item: { warehouseId: string; productId: string }) =>
      item.warehouseId === 'WH-001' && item.productId === 'SKU-001',
    )
    expect(partial.body.transitSnapshotAvailable).toBe(true)
    expect(partialRow).toMatchObject({ forecastKnown: false, riskLevel: 'unknown', futureShortageQtyTon: '0.000' })
    expect(partialRow.suggestedAction).toContain('未包含该 SKU')
  })

  it('keeps a main SKU shortage visible when a configured backup SKU has sufficient stock', async () => {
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
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-WH-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 100, balanceDate: '2026-06-09' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-WH-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 80, balanceDate: '2026-06-09' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-WH-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 30, balanceDate: '2026-06-09' })

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-WH-TASTIEN',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 120,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 120 }],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-WH-A',
        customerId: 'CUST-A',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 70,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 70 }],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-WH-B',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 50,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 50 }],
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-SUBSTITUTION-EMPTY', ['INV-WH-TWY', 'INV-WH-ZWY', 'INV-WH-NON-SUB'])

    const overview = await agent.get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60').expect(200)
    expect(overview.body.summary).toMatchObject({
      currentShortageCount: 0,
      futureShortageCount: 1,
      okCount: 0,
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '90.000',
      earliestShortageDate: '2026-06-20',
      affectedCustomerCount: 2,
    })
    const poolRow = overview.body.pools.find((row: { warehouseId: string; productFamily: string }) =>
      row.warehouseId === 'WH-001' && row.productFamily === '起酥油',
    )
    expect(poolRow).toMatchObject({
      warehouseId: 'WH-001',
      productFamily: '起酥油',
      productIds: ['SKU-001', 'SKU-002', 'SKU-003'],
      acceptedCoverageProductIds: ['SKU-001'],
      currentInventoryQtyTon: '210.000',
      futureShortageQtyTon: '90.000',
      nearestShortageDate: '2026-06-20',
      riskLevel: 'warning',
      demandCustomerCount: 3,
      affectedCustomerCount: 2,
    })
    expect(poolRow.productLabels).toEqual([
      expect.stringContaining('土维艺'),
      expect.stringContaining('紫维艺'),
      expect.stringContaining('同系列不可替代'),
    ])
    expect(poolRow.acceptedCoverageProductLabels).toEqual([
      expect.stringContaining('土维艺'),
    ])
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('同系列不可替代')
    expect(poolRow.acceptedCoverageProductLabels.join('、')).not.toContain('紫维艺')
    expect(poolRow.suggestedAction).not.toContain('同系列不可替代')
    expect(poolRow.suggestedAction).not.toContain('备选')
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
      currentInventoryQtyTon: '100.000',
      futureShortageQtyTon: '90.000',
      nearestShortageDate: '2026-06-20',
      nearestShortageCustomerId: 'CUST-001',
      riskLevel: 'warning',
    })
    expect(soilRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual([
      'CUST-001',
      'CUST-A',
    ])
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-A'))
      .toMatchObject({ requiredQtyTon: '70.000', allocatedQtyTon: '0.000', shortageQtyTon: '70.000', acceptedProductIds: ['SKU-001'] })
    expect(soilRow.demandCustomers.find((customer: { customerId: string }) => customer.customerId === 'CUST-001'))
      .toMatchObject({ requiredQtyTon: '120.000', allocatedQtyTon: '100.000', shortageQtyTon: '20.000', acceptedProductIds: ['SKU-001'] })
    expect(soilRow.suggestedAction).toContain('2026-06-20')
    expect(soilRow.suggestedAction).not.toContain('备选')

    expect(purpleRow).toMatchObject({
      warehouseId: 'WH-001',
      productId: 'SKU-002',
      currentInventoryQtyTon: '80.000',
      futureShortageQtyTon: '0.000',
      riskLevel: 'ok',
    })
    expect(purpleRow.acceptedCustomers.map((customer: { customerId: string }) => customer.customerId).sort()).toEqual(['CUST-002'])

    const warnings = await getForecastWarningsForCustomerPlans(pool, [{
      id: 'PLAN-WH-TASTIEN', customerId: 'CUST-001', productId: 'SKU-001',
      splits: [{ warehouseId: 'WH-001', productId: 'SKU-001' }],
    }], { today: '2026-06-09', horizonDays: 60 })
    expect(warnings).toEqual([expect.objectContaining({
      productId: 'SKU-001', suggestedProductIds: ['SKU-001'],
    })])
    expect(warnings[0].suggestedAction).not.toContain('备选')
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
    const source = await installCurrentFeishuTestSource(pool)

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-LIMIT-TWY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10, balanceDate: '2026-06-09' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-FLEX-ZWY', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 100, balanceDate: '2026-06-09' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-NON-SUB', warehouseId: 'WH-001', productId: 'SKU-003', onHandQtyTon: 10, balanceDate: '2026-06-09' })

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-LIMIT',
        customerId: 'CUST-LIMIT',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-FLEX',
        customerId: 'CUST-FLEX',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 10,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 10 }],
    })
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-NON-SUB',
        customerId: 'CUST-NON-SUB',
        productId: 'SKU-003',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 30,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 30 }],
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-OVERVIEW-COVERAGE-EMPTY', ['INV-LIMIT-TWY', 'INV-FLEX-ZWY', 'INV-NON-SUB'])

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

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-HISTORY-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
    })

    await pool.query(
      `insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, snapshot_at, source)
       values
        ('IS-HISTORY-SHIP', 'WH-001', 'SKU-001', 26, '2026-06-02', '2026-06-02T08:00:00Z', 'shipment:SHIP-ENTERED'),
        ('IS-HISTORY-ALIGN', 'WH-001', 'SKU-001', 30, '2026-06-03', '2026-06-03T08:00:00Z', 'manual_alignment'),
        ('IS-HISTORY-UNDO', 'WH-001', 'SKU-001', 14, '2026-06-04', '2026-06-04T08:00:00Z', 'shipment:SHIP-ENTERED:undo')`,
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
    await pool.query('update shipment_schedule_snapshots set is_current = false')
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
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-HISTORY-EXPECTED', snapshotDate: '2026-06-01',
      inventoryIds: ['INV-HISTORY-001'], historyIds: ['IS-HISTORY-SHIP', 'IS-HISTORY-ALIGN', 'IS-HISTORY-UNDO'],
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
        source: 'feishu_sheets',
        qtyTon: '26.000',
        balanceQtyTon: '26.000',
      }),
      expect.objectContaining({
        kind: 'confirmed',
        source: 'feishu_sheets',
        reason: '盘点差异对齐',
        qtyTon: '30.000',
        balanceQtyTon: '30.000',
      }),
      expect.objectContaining({
        kind: 'confirmed',
        source: 'feishu_sheets',
        qtyTon: '14.000',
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
    await loginAdmin(app)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    await pool.query(
      `insert into user_customer_scopes (id, user_id, customer_id)
       values ('UCS-HISTORY-JESSIE', 'USER-JESSIE', 'CUST-001')
       on conflict (user_id, customer_id) do nothing`,
    )

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-HISTORY-SCOPE-IN',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
    })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
        id: 'INV-HISTORY-SCOPE-OUT',
        warehouseId: 'WH-001',
        productId: 'SKU-002',
        onHandQtyTon: '20.000',
        balanceDate: '2026-06-01',
    })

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

  it('filters scoped overview inventory and shipments to primary bound products only', async () => {
    const { app, pool } = await createSeededTestApp()
    await loginAdmin(app)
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

    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-OVERVIEW-SCOPE-REQ', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10, balanceDate: '2026-06-01' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-OVERVIEW-SCOPE-SUB', warehouseId: 'WH-001', productId: 'SKU-002', onHandQtyTon: 20, balanceDate: '2026-06-01' })
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', { id: 'INV-OVERVIEW-SCOPE-OUT', warehouseId: 'WH-001', productId: 'SKU-SCOPE-OUT', onHandQtyTon: 999, balanceDate: '2026-06-01' })
    await pool.query('update shipment_schedule_snapshots set is_current = false')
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
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCHEDULE-OVERVIEW-SCOPE-OUT', snapshotDate: '2026-06-01',
      inventoryIds: ['INV-OVERVIEW-SCOPE-REQ', 'INV-OVERVIEW-SCOPE-SUB', 'INV-OVERVIEW-SCOPE-OUT'],
    })

    const overview = await jessie
      .get('/api/warehouse-inventory/overview?today=2026-06-09&horizonDays=60')
      .expect(200)
    const productIds = overview.body.rows.map((row: { productId: string }) => row.productId)

    expect(productIds).toContain('SKU-001')
    expect(productIds).not.toContain('SKU-002')
    expect(productIds).not.toContain('SKU-SCOPE-OUT')
    expect(overview.body.rows.reduce((sum: number, row: { currentInventoryQtyTon: string; futureInboundQtyTon: string }) =>
      sum + Number(row.currentInventoryQtyTon) + Number(row.futureInboundQtyTon),
    0)).toBe(10)
    expect((await pool.query(
      `select count(*)::int as count
       from product_customer_substitutions
       where id = 'PCS-OVERVIEW-SCOPE-SUB'`,
    )).rows[0].count).toBe(1)
  })
})
