// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { insertInventoryProjectionFixture } from '../../../tests/fixtures/inventoryProjection.js'
import { installCurrentFeishuTestSource } from '../../../tests/fixtures/feishuSource.js'
import { runCalculation } from '../calculation/calculationService.js'
import { runWithPersonalPlanViewForTest } from '../customerPlan/personalPlanView.js'
import {
  getCoverageDrill,
  getCoverageOverview,
  getCoveragePeriodDetail,
  getShortageWorklist,
} from './coverageService.js'

async function prepareFixture() {
  const pool = await createTestPool(false)
  await insertInventoryProjectionFixture(pool)
  const source = await installCurrentFeishuTestSource(pool)
  await pool.query(
    `update customer_plans
     set source = $1, feishu_record_id = id
     where id = 'PROJECTION-PLAN'`,
    [source.planSource],
  )
  for (const id of ['PROJECTION-ORDER-OLD', 'PROJECTION-ORDER-BASE', 'PROJECTION-ORDER-NEXT']) {
    await pool.query(
      'update actual_pickups set source = $1, feishu_record_id = id where id = $2',
      [source.orderSource, id],
    )
  }
  return { pool, source }
}

async function persistedCalculationState(pool: Awaited<ReturnType<typeof createTestPool>>) {
  const tables = [
    'allocations',
    'shortages',
    'alerts',
    'warehouse_replenishment_requirements',
    'coverage_period_cells',
    'calculation_runs',
    'operation_logs',
  ]
  const rows = await Promise.all(tables.map(async (table) => ({
    table,
    rows: (await pool.query(`select * from ${table} order by id`)).rows,
  })))
  return JSON.stringify(rows)
}

function privateView(source: string) {
  return {
    identity: 'coverage-personal-view',
    ownerId: 'PROJECTION-ADMIN',
    sessionFingerprint: 'coverage-session',
    planSource: source,
    expectedRevisions: new Map([['PROJECTION-PLAN', 0]]),
    amplificationOverrides: new Map([['PROJECTION-PLAN', '400.00']]),
  }
}

describe('Coverage personal plan view', () => {
  it('projects an overview before the first formal calculation without creating shared rows', async () => {
    const { pool, source } = await prepareFixture()
    const runDate = '2026-09-02'
    const baseline = await getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
    expect(baseline).toMatchObject({ calculationRunId: null, rows: [], isPersonalView: false, readOnly: false })
    const beforePrivateRead = await persistedCalculationState(pool)

    const personal = await runWithPersonalPlanViewForTest(privateView(source.planSource), () => (
      getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
    ))

    expect(personal).toMatchObject({ calculationRunId: null, isPersonalView: true, readOnly: true })
    expect(personal.rows.find((row) => row.rowKey === 'PROJECTION-EAST::PROJECTION-SKU'))
      .toMatchObject({ warehouseId: 'PROJECTION-EAST', productId: 'PROJECTION-SKU' })
    expect(await persistedCalculationState(pool)).toBe(beforePrivateRead)
  })

  it('recalculates all coverage reads in memory and cannot contaminate the formal calculation', async () => {
    const { pool, source } = await prepareFixture()
    const runDate = '2026-09-02'
    const formal = await runCalculation(pool, {
      trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: runDate,
    })
    const baseline = await getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
    const baselineRow = baseline.rows.find((row) => row.rowKey === 'PROJECTION-EAST::PROJECTION-SKU')
    expect(baselineRow).toBeDefined()
    const beforePrivateRead = await persistedCalculationState(pool)

    const personal = await runWithPersonalPlanViewForTest(privateView(source.planSource), async () => {
      const overview = await getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
      const row = overview.rows.find((candidate) => candidate.rowKey === 'PROJECTION-EAST::PROJECTION-SKU')
      expect(row).toBeDefined()
      const thisWeek = row!.cells.this_week
      const periodQuery = {
        planModel: 'iso_week_linear',
        periodKey: 'this_week',
        from: thisWeek.periodStart,
        to: thisWeek.periodEnd,
        asOf: runDate,
      }
      const periodDetail = await getCoveragePeriodDetail(pool, 'warehouse_product', periodQuery)
      const drill = await getCoverageDrill(pool, 'warehouse_product', {
        ...periodQuery,
        rowKey: row!.rowKey,
      })
      const worklist = await getShortageWorklist(pool, {
        planModel: 'iso_week_linear',
        asOf: runDate,
        customerId: 'PROJECTION-CUSTOMER',
        productId: 'PROJECTION-SKU',
      })
      return { overview, row: row!, periodDetail, drill, worklist }
    })

    expect(personal.overview).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(personal.periodDetail).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(personal.drill).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(personal.worklist).toMatchObject({ isPersonalView: true, readOnly: true })
    expect(Number(personal.row.cells.this_week.requiredQtyTon))
      .toBeGreaterThan(Number(baselineRow!.cells.this_week.requiredQtyTon))
    expect(Number(personal.row.cells.this_week.shortageQtyTon))
      .toBeGreaterThan(Number(baselineRow!.cells.this_week.shortageQtyTon))
    expect(personal.periodDetail.demands.length).toBeGreaterThan(0)
    expect(personal.drill.shortages.length).toBeGreaterThan(0)
    expect(personal.worklist.rows.length).toBeGreaterThan(0)
    expect(await persistedCalculationState(pool)).toBe(beforePrivateRead)

    const afterPrivate = await getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
    expect(afterPrivate).toMatchObject({ isPersonalView: false, readOnly: false })
    expect(afterPrivate.rows).toEqual(baseline.rows)

    const rerun = await runWithPersonalPlanViewForTest(privateView(source.planSource), () => (
      runCalculation(pool, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: runDate })
    ))
    expect(rerun.resultsByModel).toEqual(formal.resultsByModel)
    const afterFormalRerun = await getCoverageOverview(pool, 'warehouse_product', { asOf: runDate })
    expect(afterFormalRerun.rows).toEqual(baseline.rows)
  })
})
