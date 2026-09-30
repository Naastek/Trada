import { installCurrentFeishuTestSource, markPlanOrderFixturesAsCurrentFeishu } from '../fixtures/feishuSource.js'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../fixtures/testDb.js'
import { insertInventoryProjectionFixture } from '../fixtures/inventoryProjection.js'
import { listCustomerPlans } from '../../server/modules/customerPlan/customerPlanService.js'
import { getWarehouseInventoryOverview } from '../../server/modules/warehouseInventory/warehouseInventoryService.js'
import { getDynamicInventory } from '../../server/modules/inspection/dynamicInventoryService.js'
import { getMatrixRiskBadges } from '../../server/modules/inspection/matrixRiskBadges.js'
import { runWithPersonalPlanViewForTest } from '../../server/modules/customerPlan/personalPlanView.js'
import { monthlyPlanProgress, planProgressForPeriods } from '../../server/modules/inspection/monthlyPlanProgress.js'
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
    set on_hand_qty_ton = 100, balance_date = '2026-09-06'
    where id = 'PROJECTION-INV-EAST'`)
  await pool.query(`update actual_pickups set status = 'cancelled'
    where id in ('PROJECTION-ORDER-OLD', 'PROJECTION-ORDER-NEXT')`)
  await pool.query(`update actual_pickups
    set outbound_date = '2026-09-06', qty_ton = 19.980, box_qty = 1998, status = 'posted'
    where id = 'PROJECTION-ORDER-BASE'`)
  await pool.query(`update customer_plans
    set total_qty_ton = 100, total_box_qty = 10000, amplification_pct = 100
    where id = 'PROJECTION-PLAN'`)
  await pool.query(`update customer_plan_splits
    set split_qty_ton = 100, split_box_qty = 10000
    where id = 'PROJECTION-SPLIT-EAST'`)
  await pool.query(`delete from customer_plan_splits where id = 'PROJECTION-SPLIT-SOUTH'`)
  await pool.query(`update shipment_schedule_lines
    set quantity_ton = 40, available_date = '2026-09-06'
    where id = 'PROJECTION-ARRIVAL-NEXT'`)
}

describe('whole-package plan forecast contract', () => {
  it('compares the effective full month with registered orders and preserves scope and missing-base semantics', async () => {
    const pool = await createTestPool(false)
    try {
      await installWholePackageBaseline(pool)
      await pool.query(`update customer_plans set amplification_pct = 200 where id = 'PROJECTION-PLAN'`)
      const reader = queryOnlyReader(pool)
      const result = await monthlyPlanProgress(reader, '2026-09-23', [])
      expect(result.elapsedPct).toBe(76.7)
      expect(result.forRow(`${productId}::${warehouseId}`)).toMatchObject({ month: '2026-09', planQtyTon: 100, orderQtyTon: 19.98, achievementPct: 20, status: 'ready' })
      const source = await installCurrentFeishuTestSource(pool)
      const amplified = await runWithPersonalPlanViewForTest({
        identity: 'test-monthly', ownerId: 'test', sessionFingerprint: 'test', planSource: source.planSource,
        expectedRevisions: new Map(), amplificationOverrides: new Map([['PROJECTION-PLAN', '200.00']]),
      }, () => monthlyPlanProgress(reader, '2026-09-23', []))
      expect(amplified.forRow(`${productId}::${warehouseId}`)).toMatchObject({ planQtyTon: 200, orderQtyTon: 19.98, achievementPct: 10 })
      const excluded = await monthlyPlanProgress(reader, '2026-09-23', ['NO-ACCESS'])
      expect(excluded.forRow(`${productId}::${warehouseId}`)).toMatchObject({ planQtyTon: 0, orderQtyTon: 0, achievementPct: null, status: 'no_plan' })
      await pool.query(`update actual_pickups set qty_ton = 125, box_qty = 12500 where id = 'PROJECTION-ORDER-BASE'`)
      expect((await monthlyPlanProgress(reader, '2026-09-30', [])).forRow(`${productId}::${warehouseId}`).achievementPct).toBe(125)
      await pool.query(`update customer_plan_splits set split_box_qty = 0, split_qty_ton = 0 where id = 'PROJECTION-SPLIT-EAST'`)
      expect((await monthlyPlanProgress(reader, '2026-09-30', [])).forRow(`${productId}::${warehouseId}`)).toMatchObject({ status: 'zero_plan', achievementPct: null })
      expect((await monthlyPlanProgress(reader, '2028-02-29', [])).elapsedPct).toBe(100)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-09-30T16:30:00Z'))
      const october = await monthlyPlanProgress(reader, undefined, [])
      expect(october.month).toBe('2026-10')
      expect(october.elapsedPct).toBe(3.2)
      expect((await getWarehouseInventoryOverview(reader, {})).today).toBe('2026-10-01')
      const matrix = await getFullMatrix(reader, { from: businessDate, to: monthEnd, today: '', grain: 'week' })
      expect(matrix).toMatchObject({ progressMonth: '2026-10', monthElapsedPct: 3.2 })
      expect(matrix.rows.length).toBeGreaterThan(0)
      expect(matrix.rows.every(row => !('monthlyPlanProgress' in row))).toBe(true)
      vi.useRealTimers()
    } finally { vi.useRealTimers(); await pool.end() }
  })

  it('reports full labeled-week plan progress independently from forecast clipping and inventory baselines', async () => {
    const pool = await createTestPool(false)
    try {
      const reader = queryOnlyReader(pool)
      const periods = [
        { key: 'settled', start: '2026-09-01', end: '2026-09-06' },
        { key: 'W37', start: '2026-09-07', end: '2026-09-13' },
        { key: 'next-month', start: '2026-10-01', end: '2026-10-04' },
      ]
      const unavailable = await planProgressForPeriods(reader, { observationDate: businessDate, customerIds: [], periods })
      expect(unavailable.forCell(`${productId}::${warehouseId}`, 'W37')).toEqual({
        planQtyTon: null, orderQtyTon: null, achievementPct: null, status: 'unavailable',
      })

      await installWholePackageBaseline(pool)
      // This current-source order falls before the queried matrix window but
      // inside its displayed W37 label. It must count toward the full week.
      await pool.query(`update actual_pickups
        set status = 'posted', outbound_date = '2026-09-08', qty_ton = 20, box_qty = 2000
        where id = 'PROJECTION-ORDER-NEXT'`)
      const matrix = await getFullMatrix(reader, {
        productIds: productId, warehouseIds: warehouseId,
        from: '2026-09-09', to: '2026-09-10', today: '2026-09-10', grain: 'week', planModel: 'daily_linear',
      })
      const week = matrix.rows[0].cells['2026-09-07'].planProgress
      expect(week).toEqual({ planQtyTon: 23.31, orderQtyTon: 20, achievementPct: 85.8, status: 'ready' })
      // The 9/6 physical closing balance does not erase its source order from
      // execution progress, because progress is not an inventory forecast.
      const progress = await planProgressForPeriods(reader, { observationDate: businessDate, customerIds: [], periods })
      expect(progress.forCell(`${productId}::${warehouseId}`, 'settled')).toEqual({
        planQtyTon: 19.98, orderQtyTon: 19.98, achievementPct: 100, status: 'ready',
      })
      expect(progress.forCell(`${productId}::${warehouseId}`, 'W37')).toEqual(week)
      expect(progress.forCell(`${productId}::${warehouseId}`, 'next-month')).toEqual({
        planQtyTon: 0, orderQtyTon: 0, achievementPct: null, status: 'no_plan',
      })
      expect((await planProgressForPeriods(reader, { observationDate: businessDate, customerIds: ['NO-ACCESS'], periods }))
        .forCell(`${productId}::${warehouseId}`, 'W37')).toMatchObject({ planQtyTon: 0, orderQtyTon: 0, status: 'no_plan' })
    } finally { await pool.end() }
  })

  it('keeps the physical closing balance and quantity remainder identical at all four forecast entrances', async () => {
    const pool = await createTestPool(false)
    await installWholePackageBaseline(pool)
    const reader = queryOnlyReader(pool)

    // 10,000 - 1,998 = 8,002 remaining boxes over 24 days. Balanced integer
    // shares start at 333 and end at 334; the full 80.02t remains in this month.
    const dynamic = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: businessDate,
    })
    const dynamicRow = dynamic.warehouses.find((row) => row.warehouseId === warehouseId)!
    expect(dynamicRow.points.find((point) => point.date === businessDate)).toMatchObject({
      orderQtyTon: 0, inboundQtyTon: 0, planQtyTon: 3.33, balanceQtyTon: 96.67,
    })
    expect(dynamicRow.points.find((point) => point.date === monthEnd)).toMatchObject({
      planQtyTon: 3.34, balanceQtyTon: 19.98,
    })
    expect(dynamicRow.points.filter((point) => point.date >= businessDate && point.date <= monthEnd)
      .reduce((sum, point) => sum + point.planQtyTon, 0)).toBeCloseTo(80.02, 8)

    const trend = await getSkuTrend(reader, {
      productId, warehouseId, from: businessDate, to: monthEnd, today: businessDate, planModel: 'daily_linear',
    })
    expect(trend.points.at(-1)).toMatchObject({ plannedQtyTon: '3.340', inventoryBalanceQtyTon: '19.980' })

    const matrix = await getFullMatrix(reader, {
      productIds: productId, warehouseIds: warehouseId, from: businessDate, to: monthEnd,
      grain: 'day', today: businessDate, planModel: 'daily_linear',
    })
    const matrixRow = matrix.rows.find((row) => row.rowKey === `${productId}::${warehouseId}`)!
    expect(matrixRow.cells[monthEnd]).toMatchObject({
      customerOrderQtyTon: '0.000', uncoveredPlannedQtyTon: '3.340', inboundQtyTon: '0.000', projectedBalanceQtyTon: '19.980',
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

  it('subtracts customer orders independently after amplifying each complete plan', async () => {
    const pool = await createTestPool(false)
    await installWholePackageBaseline(pool)
    await pool.query(`update inventories set on_hand_qty_ton = 500 where id = 'PROJECTION-INV-EAST'`)
    await pool.query(`insert into customers (id, customer_code, customer_name)
      values ('PROJECTION-CUSTOMER-B', 'PROJECTION-C-B', 'PROJECTION 客户乙')`)
    await pool.query(`insert into product_customer_bindings (id, product_id, customer_id)
      values ('PROJECTION-BINDING-B', 'PROJECTION-SKU', 'PROJECTION-CUSTOMER-B')`)
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
       amplification_pct, status)
      values ('PROJECTION-PLAN-B', 'PROJECTION-CUSTOMER-B', 'PROJECTION-SKU', '2026-09-01', '2026-09-30',
       100.010, 10001, 150, 'active')`)
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
      values ('PROJECTION-SPLIT-B', 'PROJECTION-PLAN-B', 'PROJECTION-CUSTOMER-B', 'PROJECTION-EAST', 'PROJECTION-SKU',
       100.010, 10001)`)
    const source = await installCurrentFeishuTestSource(pool)
    await markPlanOrderFixturesAsCurrentFeishu(pool, source, {planIds: ['PROJECTION-PLAN-B']})
    await pool.query(`insert into plan_amplification_publications
      (id, version, revision, published_by, publisher_name, source_key, settings_json)
      values (1,1,'00000000-0000-4000-8000-000000000001','PROJECTION-ADMIN','PROJECTION 管理员',$1,$2::jsonb)`,
    [source.planSource, JSON.stringify({'PROJECTION-PLAN-B': '150.00'})])
    const reader = queryOnlyReader(pool)

    // A has 8,002 boxes left. B has no orders: ceil(10,001 * 150%) =
    // 15,002 boxes left. Total demand is 230.04t, ending balance 269.96t.
    // Changing the business day redistributes the same remaining quantity.
    const dynamicAtSeven = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: '2026-09-07',
    })
    const dynamicAtTen = await getDynamicInventory(reader, {
      productId, days: 30, planModel: 'daily_linear', today: '2026-09-10',
    })
    const atSeven = dynamicAtSeven.warehouses.find((row) => row.warehouseId === warehouseId)!
    const atTen = dynamicAtTen.warehouses.find((row) => row.warehouseId === warehouseId)!
    expect(atSeven.points.find((point) => point.date === monthEnd)).toMatchObject({ planQtyTon: 9.6, balanceQtyTon: 269.96 })
    expect(atSeven.points.at(-1)?.balanceQtyTon).toBe(269.96)
    expect(atTen.points.at(-1)?.balanceQtyTon).toBe(269.96)

    // Unlike the forecast readers above, the plan list uses the current date.
    // Keep its remaining-window comparison on this fixture's business day.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${businessDate}T12:00:00.000Z`))
    try {
      const plans = await listCustomerPlans(reader, { planIds: ['PROJECTION-PLAN', 'PROJECTION-PLAN-B'] })
      const customerA = plans.find((plan) => plan.id === 'PROJECTION-PLAN')!
      const customerB = plans.find((plan) => plan.id === 'PROJECTION-PLAN-B')!
      expect(customerA.splits[0]).toMatchObject({ remainingStartDate: '2026-09-07', remainingQtyTon: '80.020', adjustedQtyTon: '80.020', extraQtyTon: '0.000' })
      expect(customerB.splits[0]).toMatchObject({ remainingStartDate: '2026-09-07', remainingQtyTon: '100.010', adjustedQtyTon: '150.020', extraQtyTon: '50.010' })
    } finally {
      vi.useRealTimers()
    }
  })
  it('marks plan-driven shortage separately without replacing stockout urgency', async () => {
    const pool = await createTestPool(false)
    try {
      await installWholePackageBaseline(pool)
      const reader = queryOnlyReader(pool)
      await pool.query(`update inventories set on_hand_qty_ton = 10 where id = 'PROJECTION-INV-EAST'`)
      const query = { productIds: productId, warehouseIds: warehouseId, from: businessDate, to: monthEnd, today: businessDate, grain: 'week', planModel: 'daily_linear' }
      const planned = await getFullMatrix(reader, query)
      const row = planned.rows[0]
      expect(row.cells['2026-09-07']).toMatchObject({ status: 'missing', orderOnlyProjectedBalanceQtyTon: '10.000', orderOnlyStockoutDate: null })
      expect(row.cells['2026-09-07'].planRisk).toBe(true)
      expect(row.cells['2026-09-07']).not.toHaveProperty('riskBasis')
      const badges = await getMatrixRiskBadges(reader, { planModel: 'daily_linear' }, businessDate)
      expect(badges.counts.missing).toBeGreaterThan(0)
      expect(badges.counts.plan_risk).toBe(1)
      const highlighted = await getFullMatrix(reader, { ...query, alertKind: 'plan_risk' })
      expect(highlighted.rows.map(row => row.rowKey)).toEqual([row.rowKey])
      expect(highlighted.rows[0].cells['2026-09-07'].planProgress).toEqual(row.cells['2026-09-07'].planProgress)
      const excluded = await getMatrixRiskBadges(reader, { customerIds: ['NO-ACCESS'] }, businessDate)
      expect(excluded.counts).toEqual({ missing: 0, plan_risk: 0, critical: 0, risk: 0 })
      // The future order also reduces the complete plan before redistribution.
      await pool.query(`update actual_pickups set status = 'posted', outbound_date = '2026-09-08', qty_ton = 20, box_qty = 2000 where id = 'PROJECTION-ORDER-NEXT'`)
      // Late arrival fixes the period-end balance but cannot erase the earlier gap.
      await pool.query(`update shipment_schedule_lines set available_date = '2026-09-13', quantity_ton = 40 where id = 'PROJECTION-ARRIVAL-NEXT'`)
      const ordered = await getFullMatrix(reader, query)
      expect(ordered.rows[0].cells['2026-09-07']).toMatchObject({ status: 'missing', orderOnlyProjectedBalanceQtyTon: '30.000', orderOnlyStockoutDate: '2026-09-08', orderOnlyLowestBalanceQtyTon: '-10.000', planRisk: false })
      const future = await getFullMatrix(reader, { ...query, from: '2026-09-14', grain: 'day' })
      const allDays = await getFullMatrix(reader, { ...query, grain: 'day' })
      expect(future.rows[0].cells['2026-09-14']).toEqual(allDays.rows[0].cells['2026-09-14'])
      await pool.query(`update shipment_schedule_snapshots set is_current = false`)
      const unknown = await getFullMatrix(reader, query)
      expect(unknown.rows[0].projectionAvailable).toBe(false)
      expect(unknown.rows[0].cells['2026-09-07']).toMatchObject({ orderOnlyProjectedBalanceQtyTon: null })
      expect(unknown.rows[0].cells['2026-09-07'].planRisk).toBeNull()
      expect(unknown.rows[0].cells['2026-09-07']).not.toHaveProperty('riskBasis')
    } finally { await pool.end() }
  })

  it('replays real orders since the last physical balance without consuming unfulfilled historical plans', async () => {
    const pool = await createTestPool(false)
    try {
      await installWholePackageBaseline(pool)
      await pool.query(`update inventories set balance_date = '2026-09-04' where id = 'PROJECTION-INV-EAST'`)
      await pool.query(`delete from shipment_schedule_lines where id = 'PROJECTION-ARRIVAL-NEXT'`)
      const reader = queryOnlyReader(pool)
      // 100t at D, then the 19.98t order before today. No historical plan deduction.
      const matrix = await getFullMatrix(reader, { productIds: productId, warehouseIds: warehouseId, from: businessDate, to: monthEnd, today: businessDate, grain: 'day', planModel: 'daily_linear' })
      expect(matrix.rows[0].cells[businessDate].openingBalanceQtyTon).toBe('80.020')
      expect(matrix.rows[0].cells[monthEnd].projectedBalanceQtyTon).toBe('0.000')
      const dataset = await loadSupplyDemandDataset(reader, supplyDemandQuery(), [{ key: 'month', label: '9月剩余', start: businessDate, end: monthEnd }], businessDate)
      const row = dataset.rows.find(row => row.rowKey === `${productId}::${warehouseId}`)!
      expect(row.projectedCurrentInventoryQtyTon).toBe(80.02)
      expect(row.cells.month).toMatchObject({ openingBalanceQtyTon: 80.02, uncoveredPlannedQtyTon: 80.02, projectedBalanceQtyTon: 0 })
    } finally { await pool.end() }
  })

})
