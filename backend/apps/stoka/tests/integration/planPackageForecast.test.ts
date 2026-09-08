import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../fixtures/feishuSource.js'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../fixtures/testDb.js'
import { insertInventoryProjectionFixture } from '../fixtures/inventoryProjection.js'
import { listCustomerPlans } from '../../server/modules/customerPlan/customerPlanService.js'
import { getDynamicInventory } from '../../server/modules/inspection/dynamicInventoryService.js'
import { getFullMatrix, getSkuTrend } from '../../server/modules/inspection/inspectionService.js'
import { loadSupplyDemandDataset } from '../../server/modules/inspection/supplyDemandDataset.js'
import type { SupplyDemandQuery } from '../../server/modules/inspection/supplyDemandTypes.js'

const productId = 'PROJECTION-SKU'
const warehouseId = 'PROJECTION-EAST'
const businessDate = '2026-09-07'
const monthEnd = '2026-09-30'

/** pg-mem cannot parse PostgreSQL repeatable-read transaction syntax.  These
 * forecast readers are query-only, so use the real pool's query contract only. */
function queryOnlyReader(pool: Awaited<ReturnType<typeof createTestPool>>) {
  return { query: pool.query.bind(pool) }
}

function supplyDemandQuery(overrides: Partial<SupplyDemandQuery> = {}): SupplyDemandQuery {
  return {
    planModel: 'daily_linear', from: businessDate, to: monthEnd, mode: 'custom', horizonEnds: [], customEnds: [],
    layout: 'wide', customerIds: [], productIds: [productId], warehouseIds: [warehouseId], includeEmpty: false,
    filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [], pageSize: 100,
    ...overrides,
  }
}

async function installWholePackageBaseline(pool: Awaited<ReturnType<typeof createTestPool>>) {
  await insertInventoryProjectionFixture(pool)
  // 9/6 is an end-of-day physical fact.  The historical cancelled records and
  // the 9/6 arrival must therefore not be replayed after this baseline.
  await pool.query(`update inventories
    set on_hand_qty_ton = 100, available_qty_ton = 100, allocated_qty_ton = 0, frozen_qty_ton = 0, balance_date = '2026-09-06'
    where id = 'PROJECTION-INV-EAST'`)
  await pool.query(`update actual_pickups set status = 'cancelled'
    where id in ('PROJECTION-ORDER-OLD', 'PROJECTION-ORDER-NEXT')`)
  await pool.query(`update actual_pickups
    set outbound_date = '2026-09-06', qty_ton = 19.980, box_qty = 1998, status = 'posted'
    where id = 'PROJECTION-ORDER-BASE'`)
  await pool.query(`update customer_plans
    set total_qty_ton = 100, total_box_qty = 10000, planning_buffer_pct = 100, amplification_pct = 100,
        total_buffered_qty_ton = 100, total_buffer_extra_qty_ton = 0
    where id = 'PROJECTION-PLAN'`)
  await pool.query(`update customer_plan_splits
    set split_qty_ton = 100, split_box_qty = 10000, buffered_qty_ton = 100, buffered_box_qty = 10000, buffer_extra_qty_ton = 0
    where id = 'PROJECTION-SPLIT-EAST'`)
  await pool.query(`delete from customer_plan_splits where id = 'PROJECTION-SPLIT-SOUTH'`)
  await pool.query(`update shipment_schedule_lines
    set quantity_ton = 40, available_date = '2026-09-06'
    where id = 'PROJECTION-ARRIVAL-NEXT'`)
}

describe('whole-package plan forecast contract', () => {
  it('keeps a 9/6 physical closing balance, its order takeover, and package remainder identical at all four forecast entrances', async () => {
    const pool = await createTestPool(false)
    await installWholePackageBaseline(pool)
    const reader = queryOnlyReader(pool)

    // Hand calculation: 10,000 boxes / 30 days = 333 boxes/day, leaving 338 on each of 9/29 and 9/30.
    // The posted 1,998-box order is already inside the 9/6 closing balance and takes over through 9/6.
    // Thus only 9/7..9/30 remains: 22 * 333 + 2 * 338 = 8,002 boxes = 80.02t; 100 - 80.02 = 19.98t.
    const dynamic = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: businessDate,
    })
    const dynamicRow = dynamic.warehouses.find((row) => row.warehouseId === warehouseId)!
    expect(dynamicRow.points.find((point) => point.date === businessDate)).toMatchObject({
      orderQtyTon: 0, inboundQtyTon: 0, planQtyTon: 3.33, balanceQtyTon: 96.67,
    })
    expect(dynamicRow.points.find((point) => point.date === monthEnd)).toMatchObject({
      planQtyTon: 3.38, balanceQtyTon: 19.98,
    })
    expect(dynamicRow.points.filter((point) => point.date >= businessDate && point.date <= monthEnd)
      .reduce((sum, point) => sum + point.planQtyTon, 0)).toBeCloseTo(80.02, 8)

    const trend = await getSkuTrend(reader, {
      productId, warehouseId, from: businessDate, to: monthEnd, today: businessDate, planModel: 'daily_linear',
    })
    expect(trend.points.at(-1)).toMatchObject({ plannedQtyTon: '3.380', inventoryBalanceQtyTon: '19.980' })

    const matrix = await getFullMatrix(reader, {
      productIds: productId, warehouseIds: warehouseId, from: businessDate, to: monthEnd,
      grain: 'day', today: businessDate, planModel: 'daily_linear',
    })
    const matrixRow = matrix.rows.find((row) => row.rowKey === `${productId}::${warehouseId}`)!
    expect(matrixRow.cells[monthEnd]).toMatchObject({
      customerOrderQtyTon: '0.000', uncoveredPlannedQtyTon: '3.380', inboundQtyTon: '0.000', projectedBalanceQtyTon: '19.980',
    })

    const dataset = await loadSupplyDemandDataset(reader, supplyDemandQuery(), [
      { key: 'month', label: '9月剩余', start: businessDate, end: monthEnd },
    ], businessDate)
    const datasetRow = dataset.rows.find((row) => row.rowKey === `${productId}::${warehouseId}`)!
    expect(datasetRow.cells.month).toMatchObject({
      customerOrderQtyTon: 0, uncoveredPlannedQtyTon: 80.02, inboundQtyTon: 0, projectedBalanceQtyTon: 19.98,
    })
    expect(dataset.sources.find((source) => source.kind === 'order')).toBeUndefined()
    expect(dataset.sources.find((source) => source.kind === 'inbound' && source.id === 'PROJECTION-ARRIVAL-NEXT')).toBeUndefined()
  })

  it('keeps customer horizons independent and applies a 150% package amplification with the final-day remainder once', async () => {
    const pool = await createTestPool(false)
    await installWholePackageBaseline(pool)
    await pool.query(`update inventories set on_hand_qty_ton = 500, available_qty_ton = 500 where id = 'PROJECTION-INV-EAST'`)
    await pool.query(`insert into customers (id, customer_code, customer_name)
      values ('PROJECTION-CUSTOMER-B', 'PROJECTION-C-B', 'PROJECTION 客户乙')`)
    await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
      values ('PROJECTION-BINDING-B', 'PROJECTION-SKU', 'PROJECTION-CUSTOMER-B')`)
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
       planning_buffer_pct, amplification_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, status)
      values ('PROJECTION-PLAN-B', 'PROJECTION-CUSTOMER-B', 'PROJECTION-SKU', '2026-09-01', '2026-09-30',
       100.010, 10001, 100, 150, 100.010, 0, 'active')`)
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
       buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
      values ('PROJECTION-SPLIT-B', 'PROJECTION-PLAN-B', 'PROJECTION-CUSTOMER-B', 'PROJECTION-EAST', 'PROJECTION-SKU',
       100.010, 10001, 100.010, 10001, 0)`)
    const source = await installCurrentFeishuTestSource(pool)
    await markPlanOrderFixturesAsCurrentFeishu(pool, source, {planIds: ['PROJECTION-PLAN-B']})
    await pool.query(`insert into plan_amplification_publications
      (id, version, revision, published_by, publisher_name, source_key, settings_json)
      values (1,1,'00000000-0000-4000-8000-000000000001','PROJECTION-ADMIN','PROJECTION 管理员',$1,$2::jsonb)`,
    [source.planSource, JSON.stringify({'PROJECTION-PLAN-B': '150.00'})])
    const reader = queryOnlyReader(pool)

    // Customer A remains at 8,002 boxes after its own 9/6 takeover. Customer B has no order horizon.
    // Its 10,001 boxes at 150% are ceil(10,001 * 1.5) = 15,002 boxes: 500 boxes on days 1..28, then 501 on both final days.
    // From the 9/6 closing fact, B contributes 22 * 500 + 2 * 501 = 12,002 boxes, so the shared tail is
    // 8,002 + 12,002 = 20,004 boxes = 200.04t and 500 - 200.04 = 299.96t.
    const dynamicAtSeven = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: '2026-09-07',
    })
    const dynamicAtTen = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: '2026-09-10',
    })
    const atSeven = dynamicAtSeven.warehouses.find((row) => row.warehouseId === warehouseId)!
    const atTen = dynamicAtTen.warehouses.find((row) => row.warehouseId === warehouseId)!
    expect(atSeven.points.find((point) => point.date === monthEnd)).toMatchObject({ planQtyTon: 8.39, balanceQtyTon: 299.96 })
    expect(atSeven.points.at(-1)?.balanceQtyTon).toBe(299.96)
    expect(atTen.points.at(-1)?.balanceQtyTon).toBe(299.96)

    // Unlike the forecast readers above, the plan list uses the current date.
    // Keep its remaining-window comparison on this fixture's business day.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${businessDate}T12:00:00.000Z`))
    try {
      const plans = await listCustomerPlans(reader, { planIds: ['PROJECTION-PLAN', 'PROJECTION-PLAN-B'] })
      const customerA = plans.find((plan) => plan.id === 'PROJECTION-PLAN')!
      const customerB = plans.find((plan) => plan.id === 'PROJECTION-PLAN-B')!
      expect(customerA.splits[0]).toMatchObject({ remainingStartDate: '2026-09-07', remainingQtyTon: '80.020', adjustedQtyTon: '80.020', extraQtyTon: '0.000' })
      expect(customerB.splits[0]).toMatchObject({ remainingStartDate: '2026-09-07', remainingQtyTon: '80.030', adjustedQtyTon: '120.020', extraQtyTon: '39.990' })
    } finally {
      vi.useRealTimers()
    }
  })
})
