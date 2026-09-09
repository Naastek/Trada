import { describe, expect, it } from 'vitest'
import { createTestPool } from '../fixtures/testDb.js'
import { insertInventoryProjectionFixture } from '../fixtures/inventoryProjection.js'
import { getDynamicInventory } from '../../server/modules/inspection/dynamicInventoryService.js'
import { loadSupplyDemandDataset } from '../../server/modules/inspection/supplyDemandDataset.js'
import { runCalculation } from '../../server/modules/calculation/calculationService.js'
import { getFullMatrix, getSkuTrend } from '../../server/modules/inspection/inspectionService.js'
import { getWarehouseInventoryOverview } from '../../server/modules/warehouseInventory/warehouseInventoryService.js'
import type { SupplyDemandQuery } from '../../server/modules/inspection/supplyDemandTypes.js'

const query: SupplyDemandQuery = {
  planModel: 'daily_linear', from: '2026-09-07', to: '2026-09-07', mode: 'day',
  horizonEnds: [], customEnds: [], layout: 'wide', customerIds: [], productIds: ['PROJECTION-SKU'],
  warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: [],
  groupSort: [], pageSize: 100,
}

describe('end-of-day inventory baseline across forecast entry points', () => {
  it('keeps the same clipped historical baseline across ISO-week forecast readers', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    const reader = { query: pool.query.bind(pool) }
    const dynamic = await getDynamicInventory(reader, {
      productId: 'PROJECTION-SKU', days: 30, planModel: 'iso_week_linear', today: '2026-09-07',
    })
    expect(dynamic.warehouses.find((row) => row.warehouseId === 'PROJECTION-EAST')?.points[0])
      .toMatchObject({ openingQtyTon: 80, planQtyTon: 70, balanceQtyTon: 10 })
    const weeklyQuery = { ...query, planModel: 'iso_week_linear' as const }
    const dataset = await loadSupplyDemandDataset(reader, weeklyQuery,
      [{ key: 'today', label: '当日', start: query.from, end: query.to }], '2026-09-07')
    expect(dataset.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')?.cells.today)
      .toMatchObject({ openingBalanceQtyTon: 80, projectedBalanceQtyTon: 10 })
    const options = {
      productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to,
      planModel: 'iso_week_linear', today: '2026-09-07',
    }
    const trend = await getSkuTrend(reader, options)
    expect(Number(trend.openingInventoryQtyTon)).toBe(80)
    expect(Number(trend.points[0].inventoryBalanceQtyTon)).toBe(10)
    const matrix = await getFullMatrix(reader, { ...options, grain: 'day' })
    const cell = Object.values(matrix.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells)[0]
    expect(Number(cell.openingBalanceQtyTon)).toBe(80)
    expect(Number(cell.projectedBalanceQtyTon)).toBe(10)
  })

  it('keeps the effective day as the observed closing balance and starts consumption on the next day', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await pool.query(`update inventories set balance_date = '2026-09-07' where id = 'PROJECTION-INV-EAST'`)
    const reader = { query: pool.query.bind(pool) }
    const dynamic = await getDynamicInventory(reader, {
      productId: 'PROJECTION-SKU', days: 30, planModel: 'daily_linear', today: '2026-09-07',
    })
    const east = dynamic.warehouses.find((warehouse) => warehouse.warehouseId === 'PROJECTION-EAST')!
    expect(east.projectionStartDate).toBe('2026-09-08')
    expect(east.points[0]).toMatchObject({ orderQtyTon: 0, planQtyTon: 0, inboundQtyTon: 0, balanceQtyTon: 100 })
    expect(east.points[1]).toMatchObject({ date: '2026-09-08', openingQtyTon: 100, planQtyTon: 10, balanceQtyTon: 90 })
    const dataset = await loadSupplyDemandDataset(reader, query,
      [{ key: 'today', label: '当日', start: query.from, end: query.to }], '2026-09-07')
    expect(dataset.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')?.cells.today)
      .toMatchObject({ customerOrderQtyTon: 0, uncoveredPlannedQtyTon: 0, inboundQtyTon: 0, projectedBalanceQtyTon: 100 })
  })

  it('shares future stock between orders and the remaining plan instead of supplying each line twice', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await runCalculation(pool, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-02' })
    // 100 opening + 40 Sunday arrival - 20 confirmed-order forecast leaves 120 for the plan tail.
    const allocation = await pool.query<{ qty: number }>(`select coalesce(sum(allocated_qty_ton), 0) as qty
      from allocations where plan_model = 'daily_linear' and source_warehouse_id = 'PROJECTION-EAST'`)
    expect(Number(allocation.rows[0]?.qty)).toBe(120)
  })

  it('replays the same orders, unclaimed plans and Sunday arrivals without mutating the physical balance', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    const before = (await pool.query(`select * from inventories order by id`)).rows
    // Query-only adapter: pg-mem cannot execute PostgreSQL's repeatable-read syntax.
    const reader = { query: pool.query.bind(pool) }
    const dynamic = await getDynamicInventory(reader, {
      productId: 'PROJECTION-SKU', days: 30, planModel: 'daily_linear', today: '2026-09-07',
    })
    const east = dynamic.warehouses.find((warehouse) => warehouse.warehouseId === 'PROJECTION-EAST')!
    expect(east.points[0]).toMatchObject({
      date: '2026-09-07', openingQtyTon: 80, orderQtyTon: 0, planQtyTon: 10, inboundQtyTon: 0, balanceQtyTon: 70,
    })
    const south = dynamic.warehouses.find((warehouse) => warehouse.warehouseId === 'PROJECTION-SOUTH')!
    expect(south.points[0]).toMatchObject({ openingQtyTon: 50, planQtyTon: 10, balanceQtyTon: 40 })
    const dataset = await loadSupplyDemandDataset(reader, query,
      [{ key: 'today', label: '当日', start: query.from, end: query.to }], '2026-09-07')
    expect(dataset.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')?.cells.today)
      .toMatchObject({ openingBalanceQtyTon: 80, projectedBalanceQtyTon: 70 })
    expect(dataset.rows.find((row) => row.warehouseId === 'PROJECTION-SOUTH')?.cells.today)
      .toMatchObject({ openingBalanceQtyTon: 50, projectedBalanceQtyTon: 40 })
    const trend = await getSkuTrend(reader, {
      productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to,
      planModel: 'daily_linear', today: '2026-09-07',
    })
    expect(Number(trend.openingInventoryQtyTon)).toBe(80)
    expect(Number(trend.points[0].inventoryBalanceQtyTon)).toBe(70)
    const matrix = await getFullMatrix(reader, {
      productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to,
      grain: 'day', planModel: 'daily_linear', today: '2026-09-07',
    })
    const matrixCell = Object.values(matrix.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells)[0]
    expect(Number(matrixCell.openingBalanceQtyTon)).toBe(80)
    expect(Number(matrixCell.projectedBalanceQtyTon)).toBe(70)
    const overview = await getWarehouseInventoryOverview(reader, {
      today: '2026-09-07', horizonDays: 30, planModel: 'daily_linear',
    })
    const eastOverview = overview.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!
    expect(eastOverview.currentInventoryQtyTon).toBe('100.000')
    expect(eastOverview.demandCustomers[0]).toMatchObject({
      requiredQtyTon: '240.000', allocatedQtyTon: '80.000', shortageQtyTon: '160.000',
    })
    await runCalculation(pool, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-07' })
    const allocation = await pool.query<{ qty: number }>(`select coalesce(sum(allocated_qty_ton), 0) as qty
      from allocations where plan_model = 'daily_linear' and source_warehouse_id = 'PROJECTION-EAST'`)
    expect(Number(allocation.rows[0]?.qty)).toBe(80)
    expect((await pool.query(`select * from inventories order by id`)).rows).toEqual(before)
  })
})
