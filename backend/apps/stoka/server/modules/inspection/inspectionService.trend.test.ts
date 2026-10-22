import { describe, expect, it } from 'vitest'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from './inspectionService'
import { createInspectionServiceFixture } from '../../../tests/fixtures/inspectionServiceFixture'

const { FEISHU_INVENTORY_SNAPSHOT_ID, FEISHU_PLAN_SOURCE, FEISHU_ORDER_SOURCE, createTestPool, addSkuTrendContributorRows, addSecondWarehouseInventory } = createInspectionServiceFixture()

describe('getSkuTrend', () => {
  it('excludes orders whose customer-product binding is no longer active', async () => {
    const pool = await createTestPool()
    await pool.query("delete from product_customer_bindings where id = 'PCB-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17',
      today: '2026-06-17', planModel: 'daily_linear',
    })

    expect(trend.points[0]).toMatchObject({ customerOrderQtyTon: '0.000', customerOrders: [] })
  })

  it('uses the parent matrix D+1 plan clipping in weekly drilldown details', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, amplification_pct,
         status, source, feishu_record_id)
       values ('PLAN-DETAIL-D-CLIP', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-21', 70, 7000, 100, 'active', '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-DETAIL-D-CLIP')`,
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('PLAN-DETAIL-D-CLIP-SPLIT', 'PLAN-DETAIL-D-CLIP', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000)`,
    )

    const query = {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-15', to: '2026-06-21',
      today: '2026-06-17', planModel: 'iso_week_linear', grain: 'week',
    }
    const matrix = await getFullMatrix(pool, query)
    const detail = await getFullMatrixDetail(pool, query)
    const parentQty = Number(matrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')!.cells['2026-06-15'].uncoveredPlannedQtyTon)
    const detailQty = detail.plans.reduce((sum, plan) => sum + Number(plan.periodPlannedQtyTon), 0)

    // 70t over 6/17..21 = 14t/day; clip settled 6/17.
    expect(parentQty).toBe(56)
    expect(detailQty).toBe(parentQty)
    expect(detail.plans.map((plan) => plan.periodStart)).toEqual(['2026-06-18'])
  })

  it('does not replay expired unfulfilled plans as historical inventory consumption', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)
    await pool.query("update inventories set on_hand_qty_ton = 100, balance_date = '2026-09-01' where id in ('INV-1', 'INV-2')")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
       values
         ('PLAN-SH-REPLAY', 'CUST-1', 'PROD-1', '2026-09-02', '2026-09-06', 50, 5000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-SH-REPLAY'),
         ('PLAN-NB-REPLAY', 'CUST-1', 'PROD-1', '2026-09-02', '2026-09-06', 50, 5000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-NB-REPLAY')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values
         ('SPLIT-SH-REPLAY', 'PLAN-SH-REPLAY', 'CUST-1', 'WH-SH', 'PROD-1', 50, 5000),
         ('SPLIT-NB-REPLAY', 'PLAN-NB-REPLAY', 'CUST-1', 'WH-NB', 'PROD-1', 50, 5000)`,
    )

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-09-07', to: '2026-09-07', today: '2026-09-07', planModel: 'daily_linear',
    })

    expect(trend.openingInventoryQtyTon).toBe('200.000')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: '200.000', plannedQtyTon: '0.000', inventoryBalanceQtyTon: '200.000',
    })
  })

  it('uses a same-day current inventory balance as a day-end baseline without deducting that dates order', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-18', today: '2026-06-17',
      planModel: 'daily_linear',
    })

    expect(trend.inventoryBalanceDate).toBe('2026-06-17')
    expect(trend.projectionStartDate).toBe('2026-06-18')
    expect(trend.openingInventoryWarning).toBeNull()
    expect(trend.points).toEqual([
      expect.objectContaining({
        date: '2026-06-17', isInventoryBaseline: true, openingBalanceQtyTon: null,
        customerOrderQtyTon: '0.000', inboundQtyTon: '0.000', inventoryBalanceQtyTon: '50.000',
      }),
      expect.objectContaining({
        date: '2026-06-18', isInventoryBaseline: false, openingBalanceQtyTon: '50.000',
        customerOrderQtyTon: '0.000', inventoryBalanceQtyTon: '50.000',
      }),
    ])
  })

  it('rolls a stale current inventory balance from D+1 before the requested SKU trend date', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })

    expect(trend.openingInventoryWarning).toContain('中间为估算，不是历史事实')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: '-10.000', customerOrderQtyTon: '30.000', inventoryBalanceQtyTon: '-40.000',
    })
  })

  it('returns per-day shipment and customer order contributors while preserving aggregate fields', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-16' where id = 'INV-1'")
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-21',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBe('50.000')
    const orderDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(orderDay).toMatchObject({
      customerOrderQtyTon: '100.000',
      inboundQtyTon: '0.000',
    })
    expect(orderDay?.customerOrders).toEqual([
      expect.objectContaining({
        id: 'ORDER-2',
        customerId: 'CUST-1',
        customerName: '塔斯汀',
        qtyTon: '30.000',
      }),
      expect.objectContaining({
        id: 'ORDER-CUST-2',
        customerId: 'CUST-2',
        customerName: '正新鸡排',
        qtyTon: '70.000',
      }),
    ])

    const inboundDay = trend.points.find((point) => point.date === '2026-06-21')
    expect(inboundDay).toMatchObject({ inboundQtyTon: '100.000' })
    expect(inboundDay?.inboundShipments).toEqual([
      expect.objectContaining({ id: 'SCHEDULE-LINE-1', shipmentCode: '2026-W25', qtyTon: '100.000' }),
    ])
  })

  it('keeps scoped historical order contributors when the current inventory has no effective date', async () => {
    const pool = await createTestPool()
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-10',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const scopedDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(scopedDay).toMatchObject({ customerOrderQtyTon: '30.000' })
    expect(scopedDay?.customerOrders).toEqual([
      expect.objectContaining({
        id: 'ORDER-2',
        customerId: 'CUST-1',
        customerName: '塔斯汀',
        qtyTon: '30.000',
      }),
    ])
    expect(scopedDay?.customerOrders.some((order) => order.customerId === 'CUST-2')).toBe(false)
  })

  it('does not back-calculate a balance from orders when the current inventory has no effective date', async () => {
    const pool = await createTestPool()
    await pool.query('delete from inventory_snapshots')
    await addSkuTrendContributorRows(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-18',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const scopedDay = trend.points.find((point) => point.date === '2026-06-17')
    expect(scopedDay).toMatchObject({
      customerOrderQtyTon: '30.000',
      openingBalanceQtyTon: null,
      inventoryBalanceQtyTon: null,
    })
    expect(scopedDay?.customerOrders).toEqual([
      expect.objectContaining({ customerId: 'CUST-1', customerName: '塔斯汀', qtyTon: '30.000' }),
    ])
  })

  it('rejects scoped SKU trend requests for products outside explicit customer bindings', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
       values
         ('PROD-SUB', 'P-SUB', '可见替代品', '油脂', '10kg/箱', 0.01, 'active'),
         ('PROD-OUT', 'P-OUT', '越权产品', '油脂', '10kg/箱', 0.01, 'active')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
         (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('PCS-TREND-SUB', 'CUST-1', 'PROD-1', 'PROD-SUB', 1)`,
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, update_source, source_snapshot_id, status)
       values
         ('INV-SUB', 'WH-SH', 'PROD-SUB', 20, '2026-06-16',
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal'),
         ('INV-OUT', 'WH-SH', 'PROD-OUT', 999, '2026-06-16',
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
    )

    await expect(getSkuTrend(pool, {
      productId: 'PROD-OUT',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })).rejects.toThrow('该客户未供应该产品')

    await expect(getSkuTrend(pool, {
      productId: 'PROD-SUB',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })).rejects.toThrow('该客户未供应该产品')
  })

  it('limits omitted-product scoped trends to the scoped customers accepted products', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
       values
         ('PROD-SUB', 'P-SUB', '可见替代品', '油脂', '10kg/箱', 0.01, 'active'),
         ('PROD-OUT', 'P-OUT', '越权产品', '油脂', '10kg/箱', 0.01, 'active')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-OUT-CUST-2', 'PROD-OUT', 'CUST-2')`,
    )
    await pool.query(
      `insert into product_customer_substitutions
         (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('PCS-TREND-SUB-ALL', 'CUST-1', 'PROD-1', 'PROD-SUB', 1)`,
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, update_source, source_snapshot_id, status)
       values
         ('INV-SUB-ALL', 'WH-SH', 'PROD-SUB', 20,
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal'),
         ('INV-OUT-ALL', 'WH-SH', 'PROD-OUT', 999,
          'feishu_sheets', '${FEISHU_INVENTORY_SNAPSHOT_ID}', 'normal')`,
    )
    await pool.query(
      `insert into shipment_schedule_lines
         (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
          available_date, sheet_name, row_number, column_name)
       values
         ('SCHEDULE-LINE-SUB-ALL', 'SCHEDULE-SNAPSHOT-1', 'PROD-SUB', 'WH-SH', 7, 2026, 25,
          '2026-06-21', '紫维艺', 3, 'D'),
         ('SCHEDULE-LINE-OUT-ALL', 'SCHEDULE-SNAPSHOT-1', 'PROD-OUT', 'WH-SH', 300, 2026, 25,
          '2026-06-21', '紫维艺', 4, 'D')`,
    )

    const trend = await getSkuTrend(pool, {
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-21',
      today: '2026-06-17',
      customerIds: 'CUST-1',
      planModel: 'iso_week_linear',
    })

    expect(trend.productId).toBeNull()
    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    const inboundDay = trend.points.find((point) => point.date === '2026-06-21')
    expect(inboundDay).toMatchObject({ inboundQtyTon: '80.000' })
    expect(inboundDay?.inboundShipments.map((shipment) => shipment.id).sort()).toEqual([
      'SCHEDULE-LINE-1',
    ])
    expect(inboundDay?.inboundShipments.some((shipment) => shipment.id === 'SCHEDULE-LINE-OUT-ALL')).toBe(false)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-21', today: '2026-06-17',
      customerIds: 'CUST-1', warehouseIds: 'WH-SH',
    })
    expect(matrix.rows.some((row) => row.productId === 'PROD-SUB')).toBe(false)
    await expect(getFullMatrixDetail(pool, {
      productId: 'PROD-SUB', warehouseId: 'WH-SH', customerIds: 'CUST-1',
      from: '2026-06-17', to: '2026-06-21', today: '2026-06-17',
    })).rejects.toThrow('该客户未供应该产品')
  })

  it('aggregates each warehouse SKU from its own D and fails closed when any bucket lacks D', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query("update inventories set on_hand_qty_ton = 100, balance_date = '2026-06-16' where id = 'INV-2'")

    const dated = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(dated.openingInventoryQtyTon).toBe('90.000')
    expect(dated.points[0]).toMatchObject({
      openingBalanceQtyTon: '90.000', customerOrderQtyTon: '30.000', inventoryBalanceQtyTon: '60.000',
    })

    await pool.query("update inventories set balance_date = null where id = 'INV-2'")
    await pool.query(
      `insert into actual_pickups
         (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-NB-WITHOUT-D', 'CUST-1', 'WH-NB', 'PROD-1', '2026-06-17', 7, 700,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-NB-WITHOUT-D')`,
    )
    const missing = await getSkuTrend(pool, {
      productId: 'PROD-1', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(missing.openingInventoryQtyTon).toBeNull()
    expect(missing.openingInventoryWarning).toContain('日期缺失')
    expect(missing.points[0]).toMatchObject({
      openingBalanceQtyTon: null, customerOrderQtyTon: '37.000', inventoryBalanceQtyTon: null,
    })
    expect(missing.points[0]?.customerOrders).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ORDER-2', qtyTon: '30.000' }),
      expect.objectContaining({ id: 'ORDER-NB-WITHOUT-D', qtyTon: '7.000' }),
    ]))
  })

  it('accepts a 366-day D replay but fails closed beyond that limit', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2025-06-16' where id = 'INV-1'")

    const atLimit = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })
    expect(atLimit.openingInventoryQtyTon).not.toBeNull()
    expect(atLimit.openingInventoryWarning).toContain('中间为估算')

    await pool.query("update inventories set balance_date = '2025-06-15' where id = 'INV-1'")
    const beyondLimit = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-17', today: '2026-06-17',
      planModel: 'daily_linear',
    })
    expect(beyondLimit.openingInventoryQtyTon).toBeNull()
    expect(beyondLimit.openingInventoryWarning).toContain('366')
    expect(beyondLimit.points[0]).toMatchObject({ openingBalanceQtyTon: null, inventoryBalanceQtyTon: null })
  })

  it('falls back with warning when historical snapshot coverage is partial for an all-warehouse view', async () => {
    const pool = await createTestPool()
    await addSecondWarehouseInventory(pool)

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      from: '2026-06-10',
      to: '2026-06-10',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

  it('falls back with warning when the latest snapshot is stale before the requested start date', async () => {
    const pool = await createTestPool()

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-17',
      to: '2026-06-17',
      today: '2026-06-18',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

  it('does not turn a historical snapshot into a current forecast baseline', async () => {
    const pool = await createTestPool()
    await pool.query(
      `update inventory_snapshots
       set snapshot_at = '2026-06-12T08:00:00Z'
       where id = 'SNAP-PAST'`,
    )

    const trend = await getSkuTrend(pool, {
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-10',
      to: '2026-06-10',
      today: '2026-06-17',
      planModel: 'iso_week_linear',
    })

    expect(trend.openingInventoryQtyTon).toBeNull()
    expect(trend.openingInventoryWarning).toContain('日期缺失')
    expect(trend.points[0]).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '30.000',
      inventoryBalanceQtyTon: null,
    })
  })

})
