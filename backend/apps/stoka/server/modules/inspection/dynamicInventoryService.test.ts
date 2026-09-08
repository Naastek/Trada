// @vitest-environment node
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import type { Queryable } from '../../shared/types.js'
import { installCurrentFeishuInventorySource } from '../../../tests/fixtures/feishuInventorySource.js'
import { installCurrentFeishuTestSource } from '../../../tests/fixtures/feishuSource.js'
import { insertCurrentWeeklyShipmentFixture } from '../../../tests/fixtures/weeklyShipments.js'
import { dynamicInventoryBusinessDate, getDynamicInventory } from './dynamicInventoryService.js'

async function createTestPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char', args: ['date', 'text'] as never, returns: 'text' as never,
    implementation: (value: Date, format: string) => {
      if (format !== 'YYYY-MM-DD') throw new Error('Unsupported test date format')
      return value.toISOString().slice(0, 10)
    },
  })
  db.public.none(schemaSql)
  // pg-mem misplans IS NOT NULL through these non-unique partial indexes.
  db.public.none('drop index if exists idx_customer_plans_feishu_record_id')
  db.public.none('drop index if exists idx_actual_pickups_feishu_record_id')
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query(
    `insert into users (id, username, display_name, role, password_hash)
     values ('USER-1', 'planner', '计划员', 'planner', 'hash'),
            ('USER-ADMIN', 'admin', '管理员', 'admin', 'hash')`,
  )
  await pool.query(
    `insert into inventory_import_templates
       (id, name, is_default, total_row_policy, sheet_product_mappings,
        warehouse_column, quantity_column, data_start_row, quantity_unit, warehouse_mappings)
     values ('INV-IMPORT-TPL-AASTAR', 'fixture inventory template', true, 'ignore', '{}'::jsonb,
       'B', 'C', 3, 'ton', '{}'::jsonb)`,
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-1', 'C001', '客户甲'), ('CUST-2', 'C002', '客户乙')`,
  )
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
     values ('PROD-1', 'P001', '起酥油', '油脂', '10kg/箱', 0.01, 'active')`,
  )
  await pool.query(
    `insert into warehouses
     (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-1', 'WH001', '上海仓', '上海', '华东', '星双耀港口大仓', 'active'),
            ('WH-2', 'WH002', '青岛仓', '青岛', '华北', '星双耀港口大仓', 'active'),
            ('WH-3', 'WH003', '广州仓', '广州', '华南', '星双耀港口大仓', 'active')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ('BIND-1', 'PROD-1', 'CUST-1'), ('BIND-2', 'PROD-1', 'CUST-2')`,
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, balance_date, update_time, status)
     values ('INV-1', 'WH-1', 'PROD-1', 100, 100, 0, 0, 0, '2026-06-15', '2026-06-15T08:00:00Z', 'normal')`,
  )
  await pool.query(
    `insert into inventories
       (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
        safety_stock_qty_ton, balance_date, update_time, status)
     values ('INV-2', 'WH-2', 'PROD-1', 0, 0, 0, 0, 0, '2026-06-15', '2026-06-15T08:00:00Z', 'normal')`,
  )
  await pool.query(
    `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
     values ('ORDER-1', 'CUST-1', 'WH-1', 'PROD-1', '2026-06-15', 20, 2000, 'posted', 'manual'),
            ('ORDER-1B', 'CUST-1', 'WH-1', 'PROD-1', '2026-06-15', 2, 200, 'posted', 'manual'),
            ('ORDER-2', 'CUST-2', 'WH-1', 'PROD-1', '2026-06-16', 5, 500, 'posted', 'manual')`,
  )
  await pool.query(
    `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
     values ('PLAN-1', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-16', 20, 2000,
       100, 150, 20, 0, 'manual', 'active')`,
  )
  await pool.query(
    `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
     values ('SPLIT-1', 'PLAN-1', 'CUST-1', 'WH-1', 'PROD-1', 20, 2000, 20, 2000, 0)`,
  )
  await insertCurrentWeeklyShipmentFixture(pool, {
    snapshotId: 'SNAPSHOT-1', lineId: 'LINE-1', productId: 'PROD-1', warehouseId: 'WH-1',
    quantityTon: 30, scheduleYear: 2026, scheduleWeek: 25, availableDate: '2026-06-21', snapshotDate: '2026-06-15',
  })
  const source = await markCurrentPlanOrder(pool, {
    planIds: ['PLAN-1'],
    orderIds: ['ORDER-1', 'ORDER-1B', 'ORDER-2'],
  })
  await pool.query(
    `insert into plan_amplification_publications
       (id, version, revision, published_by, publisher_name, source_key, settings_json)
     values (1, 1, 'FIXTURE-PUBLICATION', 'USER-ADMIN', '管理员', $1, $2::jsonb)`,
    [source.planSource, JSON.stringify({ 'PLAN-1': '150.00' })],
  )
  await installCurrentFeishuInventorySource(pool, {
    snapshotId: 'SNAPSHOT-1',
    snapshotDate: '2026-06-15',
    inventoryIds: ['INV-1', 'INV-2'],
  })
  return pool
}

async function markCurrentPlanOrder(
  pool: Queryable,
  input: { planIds?: string[]; orderIds?: string[] },
) {
  const source = await installCurrentFeishuTestSource(pool)
  // pg-mem does not apply the shared fixture's `id = any($2::text[])` update.
  for (const id of input.planIds ?? []) {
    await pool.query(
      'update customer_plans set source = $1, feishu_record_id = coalesce(feishu_record_id, id) where id = $2',
      [source.planSource, id],
    )
  }
  for (const id of input.orderIds ?? []) {
    await pool.query(
      'update actual_pickups set source = $1, feishu_record_id = coalesce(feishu_record_id, id) where id = $2',
      [source.orderSource, id],
    )
  }
  return source
}

describe('getDynamicInventory', () => {
  it('does not revive a fully order-claimed plan when bounding the forecast window', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-09-06' where id = 'INV-1'")
    await pool.query("update customer_plans set plan_start_date = '2026-09-01', plan_end_date = '2026-09-30' where id = 'PLAN-1'")
    await pool.query('delete from actual_pickups')
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
      values ('ORDER-HORIZON', 'CUST-1', 'WH-1', 'PROD-1', '2026-09-30', 20, 2000, 'posted', 'manual')`)
    await markCurrentPlanOrder(pool, { orderIds: ['ORDER-HORIZON'] })
    for (const planModel of ['daily_linear', 'iso_week_linear'] as const) {
      const result = await getDynamicInventory(pool, { productId: 'PROD-1', today: '2026-09-07', planModel })
      const east = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
      expect(east.points.every((point) => point.planQtyTon === 0)).toBe(true)
      expect(east.points.flatMap((point) => point.events).filter((event) => event.type === 'plan')).toEqual([])
      expect(east.points.find((point) => point.date === '2026-09-30')?.orderQtyTon).toBe(20)
    }
  })
  it('preserves DATE columns when the driver returns unformatted dates at Shanghai midnight', async () => {
    const pool = await createTestPool()
    // pg-mem returns DATE at UTC midnight. node-postgres in TZ=Asia/Shanghai
    // instead produces the previous UTC day at 16:00. Only native DATE fields
    // are adapted here; SQL-formatted text and actual timestamps stay untouched.
    const dateFields = new Set(['balance_date', 'snapshot_date', 'inbound_date', 'outbound_date', 'plan_start_date', 'plan_end_date', 'horizon'])
    const shanghaiDriver: Queryable = {
      query: async (sql, values) => {
        const result = await pool.query(sql, values)
        return { ...result, rows: result.rows.map((row: Record<string, unknown>) => Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, dateFields.has(key) && value instanceof Date
            ? new Date(`${value.toISOString().slice(0, 10)}T00:00:00+08:00`)
            : value]),
        )) }
      },
    }
    const nativeDate = await shanghaiDriver.query<{ balance_date: Date }>("select balance_date from inventories where id = 'INV-1'")
    expect(nativeDate.rows[0].balance_date.toISOString()).toBe('2026-06-14T16:00:00.000Z')
    const expected = await getDynamicInventory(pool, { productId: 'PROD-1', today: '2026-06-15', planModel: 'daily_linear' })
    const actual = await getDynamicInventory(shanghaiDriver, { productId: 'PROD-1', today: '2026-06-15', planModel: 'daily_linear' })
    expect(actual.transitSnapshot).toEqual(expected.transitSnapshot)
    expect(actual.warehouses).toEqual(expected.warehouses)
    const east = actual.warehouses[0]
    expect(east.inventoryDate).toBe('2026-06-15')
    expect(east.projectionStartDate).toBe('2026-06-16')
    expect(east.points[0].isInventoryBaseline).toBe(true)
    expect(east.points.find((point) => point.date === '2026-06-21')?.inboundQtyTon).toBe(30)
  })
  it('uses a same-day inventory balance as an end-of-day baseline and starts forecasting on the following day', async () => {
    const pool = await createTestPool()

    const result = await getDynamicInventory(pool, {
      productId: 'PROD-1', days: 30, planModel: 'daily_linear', today: '2026-06-15',
    })

    expect(result).toMatchObject({
      productId: 'PROD-1', from: '2026-06-15', to: '2026-07-14', days: 30,
      planModel: 'daily_linear', scoped: false,
      transitSnapshot: { id: 'SNAPSHOT-1', snapshotDate: '2026-06-15', warning: null },
    })
    expect(result.warehouses).toHaveLength(3)
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(shanghai).toMatchObject({ openingQtyTon: null, inventoryDate: '2026-06-15', warning: null })
    expect(shanghai.points.slice(0, 2)).toEqual([
      expect.objectContaining({
        date: '2026-06-15', isInventoryBaseline: true, openingQtyTon: null,
        inboundQtyTon: 0, orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 100, events: [],
      }),
      expect.objectContaining({
        date: '2026-06-16', isInventoryBaseline: false,
        openingQtyTon: 100, inboundQtyTon: 0, orderQtyTon: 5, planQtyTon: 15, balanceQtyTon: 80,
        events: [
          expect.objectContaining({ type: 'order', id: 'ORDER-2', qtyTon: 5 }),
          expect.objectContaining({ type: 'plan', id: 'SPLIT-1:daily_linear:2026-06-16', label: expect.stringContaining('2026-06-15~2026-06-16'), qtyTon: 15 }),
        ],
      }),
    ])
    const inboundPoint = shanghai.points.find((point) => point.date === '2026-06-21')!
    expect(inboundPoint).toMatchObject({ inboundQtyTon: 30, balanceQtyTon: 110 })
    expect(inboundPoint.events).toEqual([expect.objectContaining({ type: 'inbound', id: 'LINE-1', qtyTon: 30 })])

    const qingdao = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-2')!
    expect(qingdao).toMatchObject({
      openingQtyTon: null,
      warning: null,
    })
    expect(qingdao.points[0]).toMatchObject({
      isInventoryBaseline: true, openingQtyTon: null, inboundQtyTon: 0,
      orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 0, events: [],
    })
    const guangzhou = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-3')!
    expect(guangzhou).toMatchObject({ openingQtyTon: null, warning: '缺少该仓该 SKU 的库存余额，预计库存待确认' })
    expect(guangzhou.points[0]).toMatchObject({ openingQtyTon: null, balanceQtyTon: null })
  })

  it('never treats a future-dated inventory balance as current and marks a scoped demand view explicitly', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-16' where id = 'INV-1'")

    const result = await getDynamicInventory(pool, {
      productId: 'PROD-1', days: 30, today: '2026-06-15', customerIds: ['CUST-1'],
    })

    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(result).toMatchObject({
      scoped: true,
      scopeCustomerIds: ['CUST-1'],
      scopeWarning: expect.stringContaining('库存与在途仍是整仓 SKU 数据'),
    })
    expect(shanghai).toMatchObject({
      openingQtyTon: null,
      warning: expect.stringContaining('库存余额日期晚于观察日'),
    })
    expect(shanghai.points[0]).toMatchObject({ openingQtyTon: null, balanceQtyTon: null, orderQtyTon: 0 })
    expect(shanghai.points[1]).toMatchObject({ orderQtyTon: 0, planQtyTon: 15 })
  })

  it('suppresses same-day inbound, orders and plans on the inventory end-of-day baseline', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-21' where id = 'INV-1'")
    await pool.query("update inventories set balance_date = '2026-06-20' where id = 'INV-2'")
    await pool.query(
      `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
       values ('ORDER-BASELINE', 'CUST-1', 'WH-1', 'PROD-1', '2026-06-21', 9, 900, 'posted', 'manual')`,
    )
    await pool.query(
      `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
       values ('PLAN-BASELINE', 'CUST-1', 'PROD-1', '2026-06-21', '2026-06-21', 12, 1200,
         100, 100, 12, 0, 'manual', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-BASELINE', 'PLAN-BASELINE', 'CUST-1', 'WH-1', 'PROD-1', 12, 1200, 12, 1200, 0)`,
    )
    await markCurrentPlanOrder(pool, { planIds: ['PLAN-BASELINE'], orderIds: ['ORDER-BASELINE'] })

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-06-21' })
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!

    expect(shanghai).toMatchObject({ openingQtyTon: null, projectionStartDate: '2026-06-22' })
    expect(shanghai.points[0]).toMatchObject({
      date: '2026-06-21', isInventoryBaseline: true, openingQtyTon: null,
      inboundQtyTon: 0, orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 100, events: [],
    })
    expect(shanghai.points[1]).toMatchObject({ date: '2026-06-22', isInventoryBaseline: false, openingQtyTon: 100 })
  })

  it('does not reuse inventory or fabricate projected balances after the current Feishu batch is removed', async () => {
    const pool = await createTestPool()
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')

    const result = await getDynamicInventory(pool, {
      productId: 'PROD-1', days: 30, planModel: 'daily_linear', today: '2026-06-15',
    })
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!

    expect(result).toMatchObject({ transitSnapshot: null, transitWarning: expect.stringContaining('快照缺失') })
    expect(shanghai).toMatchObject({
      inventoryDate: null,
      openingQtyTon: null,
      projectionStartDate: null,
      carriedInEstimate: false,
      warning: expect.stringContaining('快照缺失'),
    })
    expect(shanghai.points[0]).toMatchObject({
      isInventoryBaseline: false,
      openingQtyTon: null,
      inboundQtyTon: null,
      orderQtyTon: 22,
      planQtyTon: 0,
      balanceQtyTon: null,
    })
    expect(shanghai.points[0].events).toEqual([
      expect.objectContaining({ type: 'order', id: 'ORDER-1', qtyTon: 20 }),
      expect.objectContaining({ type: 'order', id: 'ORDER-1B', qtyTon: 2 }),
    ])
    expect(shanghai.points[1]).toMatchObject({ openingQtyTon: null, inboundQtyTon: null, balanceQtyTon: null })

    await pool.query("update inventories set balance_date = '2026-06-13' where id = 'INV-1'")
    const staleResult = await getDynamicInventory(pool, {
      productId: 'PROD-1', days: 30, planModel: 'daily_linear', today: '2026-06-15',
    })
    const staleShanghai = staleResult.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(staleShanghai).toMatchObject({
      inventoryDate: null,
      carriedInEstimate: false,
      rollforwardInboundQtyTon: null,
      openingQtyTon: null,
    })
    expect(staleShanghai.points[0]).toMatchObject({ openingQtyTon: null, inboundQtyTon: null, balanceQtyTon: null })
  })

  it('treats a current mixed-date snapshot without this SKU as unknown instead of using its watermark', async () => {
    const pool = await createTestPool()
    await pool.query(
      "update shipment_schedule_snapshots set sheet_sources = $1::jsonb where id = 'SNAPSHOT-1'",
      [JSON.stringify([{ sheetName: '其他产品', productId: 'PROD-OTHER', inventoryDate: '2026-06-15', transitDate: '2026-06-20', scheduleYear: 2026 }])],
    )

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-06-15' })
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(result).toMatchObject({ transitSnapshot: null, transitWarning: expect.stringContaining('未包含该 SKU') })
    expect(shanghai.points.find((point) => point.date === '2026-06-21')).toMatchObject({ inboundQtyTon: null, balanceQtyTon: null })
  })

  it('keeps a sourced zero-arrival SKU confirmed even when the snapshot has no shipment lines', async () => {
    const pool = await createTestPool()
    await pool.query('delete from shipment_schedule_lines')
    await pool.query(
      "update shipment_schedule_snapshots set sheet_sources = $1::jsonb where id = 'SNAPSHOT-1'",
      [JSON.stringify([{ sheetName: '起酥油', productId: 'PROD-1', inventoryDate: '2026-06-15', transitDate: '2026-06-15', scheduleYear: 2026 }])],
    )

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-06-15' })
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(result.transitSnapshot).toMatchObject({ id: 'SNAPSHOT-1', snapshotDate: '2026-06-15' })
    expect(shanghai.points.find((point) => point.date === '2026-06-16')).toMatchObject({ inboundQtyTon: 0, balanceQtyTon: 80 })
  })

  it('uses Asia/Shanghai as the dynamic inventory business-day boundary', () => {
    expect(dynamicInventoryBusinessDate(new Date('2026-06-15T15:59:59.999Z'))).toBe('2026-06-15')
    expect(dynamicInventoryBusinessDate(new Date('2026-06-15T16:00:00.000Z'))).toBe('2026-06-16')
  })

  it('rolls a stale warehouse balance forward from its effective date before projecting today', async () => {
    const pool = await createTestPool()
    await pool.query('delete from customer_plan_splits')
    await pool.query('delete from customer_plans')
    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query(
      `update inventories
       set on_hand_qty_ton = 100, allocated_qty_ton = 0, frozen_qty_ton = 0, balance_date = '2026-09-02'
       where id = 'INV-1'`,
    )
    await pool.query(
      `update inventories
       set on_hand_qty_ton = 50, allocated_qty_ton = 0, frozen_qty_ton = 0, balance_date = '2026-09-06'
       where id = 'INV-2'`,
    )
    await pool.query("update shipment_schedule_snapshots set snapshot_date = '2026-09-06' where id = 'SNAPSHOT-1'")
    await pool.query(
      `insert into actual_pickups
       (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
       values ('ORDER-ROLL', 'CUST-1', 'WH-1', 'PROD-1', '2026-09-04', 20, 2000, 'posted', 'manual')`,
    )
    await pool.query(
      `insert into shipment_schedule_lines
       (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
        available_date, sheet_name, row_number, column_name)
       values ('LINE-ROLL', 'SNAPSHOT-1', 'PROD-1', 'WH-1', 30, 2026, 36, '2026-09-06', 'fixture', 9, 'D')`,
    )
    await markCurrentPlanOrder(pool, { orderIds: ['ORDER-ROLL'] })

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-09-07' })
    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    const qingdao = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-2')!

    expect(shanghai).toMatchObject({
      projectionStartDate: '2026-09-03', carriedInEstimate: true,
      rollforwardOpeningQtyTon: 100, rollforwardInboundQtyTon: 30,
      rollforwardOrderQtyTon: 20, rollforwardPlanQtyTon: 0,
      openingQtyTon: 110,
      warning: expect.stringContaining('中间为估算，不是历史事实'),
    })
    expect(shanghai.points[0]).toMatchObject({ date: '2026-09-07', openingQtyTon: 110 })
    expect(qingdao).toMatchObject({
      projectionStartDate: '2026-09-07', carriedInEstimate: true,
      rollforwardOpeningQtyTon: 50, rollforwardInboundQtyTon: 0,
      openingQtyTon: 50, projectionNote: expect.stringContaining('中间为估算，不是历史事实'),
    })
  })

  it('includes the unclaimed plan tail in the stale-balance rollforward but refuses bases older than 366 days', async () => {
    const pool = await createTestPool()
    await pool.query('delete from customer_plan_splits')
    await pool.query('delete from customer_plans')
    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipment_schedule_lines')
    await pool.query("update inventories set on_hand_qty_ton = 100, balance_date = '2026-09-02' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
       values ('PLAN-ROLL', 'CUST-1', 'PROD-1', '2026-09-03', '2026-09-07', 50, 5000,
         100, 100, 50, 0, 'manual', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-ROLL', 'PLAN-ROLL', 'CUST-1', 'WH-1', 'PROD-1', 50, 5000, 50, 5000, 0)`,
    )
    await markCurrentPlanOrder(pool, { planIds: ['PLAN-ROLL'] })

    const estimated = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-09-07' })
    const shanghai = estimated.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(shanghai).toMatchObject({ rollforwardPlanQtyTon: 40, openingQtyTon: 60 })
    expect(shanghai.points[0]).toMatchObject({ planQtyTon: 10, balanceQtyTon: 50 })

    await pool.query("update inventories set balance_date = '2025-09-05' where id = 'INV-1'")
    const tooOld = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-09-07' })
    expect(tooOld.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')).toMatchObject({
      openingQtyTon: null,
      projectionStartDate: null,
      warning: expect.stringContaining('366 天上限'),
    })
  })

  it('allocates rounding tail to the final source event so displayed sources add up to the displayed daily plan', async () => {
    const pool = await createTestPool()
    // Three 333 g packages over three days: one whole package per day.
    await pool.query("update products set box_weight_kg = 0.333 where id = 'PROD-1'")
    await pool.query(
      `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
       values ('PLAN-SMALL-1', 'CUST-2', 'PROD-1', '2026-06-15', '2026-06-17', 0.001, 3, 100, 100, 0.001, 0, 'manual', 'active'),
              ('PLAN-SMALL-2', 'CUST-2', 'PROD-1', '2026-06-15', '2026-06-17', 0.001, 3, 100, 100, 0.001, 0, 'manual', 'active'),
              ('PLAN-SMALL-3', 'CUST-2', 'PROD-1', '2026-06-15', '2026-06-17', 0.001, 3, 100, 100, 0.001, 0, 'manual', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-SMALL-1', 'PLAN-SMALL-1', 'CUST-2', 'WH-1', 'PROD-1', 0.001, 3, 0.001, 3, 0),
              ('SPLIT-SMALL-2', 'PLAN-SMALL-2', 'CUST-2', 'WH-1', 'PROD-1', 0.001, 3, 0.001, 3, 0),
              ('SPLIT-SMALL-3', 'PLAN-SMALL-3', 'CUST-2', 'WH-1', 'PROD-1', 0.001, 3, 0.001, 3, 0)`,
    )
    await markCurrentPlanOrder(pool, { planIds: ['PLAN-SMALL-1', 'PLAN-SMALL-2', 'PLAN-SMALL-3'] })

    const result = await getDynamicInventory(pool, {
      productId: 'PROD-1', days: 30, planModel: 'daily_linear', today: '2026-06-15',
    })
    const point = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
      .points.find((item) => item.date === '2026-06-17')!
    const planEvents = point.events.filter((event) => event.type === 'plan' && event.id.includes('SPLIT-SMALL'))

    expect(point.planQtyTon).toBe(0.001)
    expect(planEvents).toHaveLength(3)
    expect(planEvents.reduce((sum, event) => sum + event.qtyTon, 0)).toBe(point.planQtyTon)
    expect(planEvents.map((event) => event.qtyTon)).toEqual([0, 0, 0.001])
  })

  it('re-expands weekly plans from each warehouse effective-date anchor instead of the earliest warehouse anchor', async () => {
    const pool = await createTestPool()
    await pool.query('delete from customer_plan_splits')
    await pool.query('delete from customer_plans')
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set on_hand_qty_ton = 100, balance_date = '2026-09-01' where id = 'INV-1'")
    await pool.query("update inventories set on_hand_qty_ton = 100, balance_date = '2026-09-03' where id = 'INV-2'")
    await pool.query(
      `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
       values ('PLAN-WH-B', 'CUST-1', 'PROD-1', '2026-09-02', '2026-09-07', 60, 6000, 100, 100, 60, 0, 'manual', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-WH-B', 'PLAN-WH-B', 'CUST-1', 'WH-2', 'PROD-1', 60, 6000, 60, 6000, 0)`,
    )
    await markCurrentPlanOrder(pool, { planIds: ['PLAN-WH-B'] })

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-09-07' })
    const qingdao = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-2')!

    expect(qingdao).toMatchObject({
      projectionStartDate: '2026-09-04', carriedInEstimate: true,
      rollforwardPlanQtyTon: 30, openingQtyTon: 70,
    })
    expect(qingdao.points[0]).toMatchObject({ date: '2026-09-07', planQtyTon: 10, balanceQtyTon: 60 })
  })

  it('keeps the common prefix of 30-day and 60-day weekly projections unchanged at a partial final week', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into customer_plans
       (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
        planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
       values ('PLAN-PREFIX', 'CUST-1', 'PROD-1', '2026-07-01', '2026-08-31', 62, 6200, 100, 100, 62, 0, 'manual', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_splits
       (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
        buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-PREFIX', 'PLAN-PREFIX', 'CUST-1', 'WH-1', 'PROD-1', 62, 6200, 62, 6200, 0)`,
    )
    await markCurrentPlanOrder(pool, { planIds: ['PLAN-PREFIX'] })

    const days30 = await getDynamicInventory(pool, { productId: 'PROD-1', days: 30, today: '2026-06-15' })
    const days60 = await getDynamicInventory(pool, { productId: 'PROD-1', days: 60, today: '2026-06-15' })
    const shanghai30 = days30.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    const shanghai60 = days60.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!

    expect(shanghai30.points).toEqual(shanghai60.points.slice(0, 30))
    expect(shanghai30.points.at(-2)).toMatchObject({ date: '2026-07-13', planQtyTon: 7 })
  })

  it('keeps the established weekly plan model across a 90-day daily display', async () => {
    const pool = await createTestPool()

    const result = await getDynamicInventory(pool, { productId: 'PROD-1', days: 90, today: '2026-06-15' })

    const shanghai = result.warehouses.find((warehouse) => warehouse.warehouseId === 'WH-1')!
    expect(result).toMatchObject({ planModel: 'iso_week_linear', planModelLabel: '周线性', to: '2026-09-12' })
    expect(shanghai.points).toHaveLength(90)
    expect(shanghai.points[1]).toMatchObject({ date: '2026-06-16', planQtyTon: 15 })
  })

  it('rejects a customer-scoped read for an unbound SKU even when configured as a substitute', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into products
         (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
       values ('PROD-SECRET', 'P999', '非授权 SKU', '油脂', '10kg/箱', 0.01, 'active')`,
    )
    await pool.query(
      `insert into inventories
         (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
          safety_stock_qty_ton, balance_date, status)
       values ('INV-SECRET', 'WH-1', 'PROD-SECRET', 999, 999, 0, 0, 0, '2026-06-15', 'normal')`,
    )

    await expect(getDynamicInventory(pool, {
      productId: 'PROD-SECRET', days: 30, today: '2026-06-15', customerIds: ['CUST-1'],
    })).rejects.toThrow('该客户未供应该产品')

    await pool.query(
      `insert into product_customer_substitutions
         (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ('SUB-1', 'CUST-1', 'PROD-1', 'PROD-SECRET', 2)`,
    )
    await expect(getDynamicInventory(pool, {
      productId: 'PROD-SECRET', days: 30, today: '2026-06-15', customerIds: ['CUST-1'],
    })).rejects.toThrow('该客户未供应该产品')
  })

  it('reads all forecast inputs inside one repeatable-read snapshot', async () => {
    const pool = await createTestPool()
    const statements: string[] = []
    const readSnapshotPool = {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await pool.connect()
        return {
          query: async (text: string, values?: unknown[]) => {
            statements.push(text)
            return client.query(text, values)
          },
          release: client.release.bind(client),
        }
      },
    }

    await getDynamicInventory(readSnapshotPool as unknown as Queryable, {
      productId: 'PROD-1', days: 30, today: '2026-06-15',
    })

    expect(statements[0]).toBe('begin isolation level repeatable read read only')
    expect(statements).toContain('commit')
  })
})
