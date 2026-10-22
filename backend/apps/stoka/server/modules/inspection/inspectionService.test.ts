import { describe, expect, it } from 'vitest'
import { currentSourceFingerprint, PLAN_CALCULATION_SEMANTICS } from '../calculation/calculationFreshness'
import { getFullMatrix, getFullMatrixDetail, getSkuTrend } from './inspectionService'
import { createInspectionServiceFixture } from '../../../tests/fixtures/inspectionServiceFixture'

const { FEISHU_PLAN_SOURCE, FEISHU_ORDER_SOURCE, createTestPool, publishFixturePlanAmplification, insertEmptyCurrentTransitSnapshot, addUrgencySortRows, addUrgencyVectorRows } = createInspectionServiceFixture()

describe('getFullMatrix', () => {
  it('orders individual warehouse/SKU rows by earliest stockout, then unknown before safe rows', async () => {
    const pool = await createTestPool()
    try {
      await addUrgencyVectorRows(pool)
      const query = { from: '2026-06-15', to: '2026-07-05', grain: 'day', today: '2026-06-15' }
      const baseline = await getFullMatrix(pool, query)
      const baselineRows = new Map(baseline.rows.map((row) => [row.rowKey, row]))
      expect(baseline.transitSnapshotAvailable).toBe(true)
      expect(baselineRows.get('URG-V-M::URG-V-M')?.cells['2026-06-15']?.status).toBe('missing')
      expect(baselineRows.get('URG-V-C::URG-V-C')?.cells['2026-06-15']?.status).toBe('critical')
      expect(baselineRows.get('URG-V-R::URG-V-R')?.cells['2026-06-15']?.status).toBe('risk')
      expect(baselineRows.get('URG-V-W::URG-V-W')?.cells['2026-06-15']?.status).toBe('warning')
      expect(baselineRows.get('URG-V-P::URG-V-P')?.projectionAvailable).toBe(false)
      expect(baselineRows.get('URG-V-P::URG-V-P')?.cells['2026-06-15']).toMatchObject({
        status: 'none', projectedBalanceQtyTon: null,
      })
      expect(baselineRows.get('URG-V-COVERED::URG-V-COVERED')?.cells['2026-06-15']?.status).toBe('none')

      const urgency = await getFullMatrix(pool, { ...query, sort: 'urgency' })
      expect(urgency.rows.slice(0, 5).map((row) => row.rowKey)).toEqual([
        'URG-V-M::URG-V-M',
        'URG-V-C::URG-V-C',
        'URG-V-R::URG-V-R',
        'URG-V-W::URG-V-W',
        'URG-V-P::URG-V-P',
      ])
      expect(urgency.rows.slice(5).map((row) => row.rowKey)).toEqual(
        baseline.rows.filter((row) => row.productId.includes('COVERED')).map((row) => row.rowKey),
      )
    } finally {
      await pool.end()
    }
  })

  it('uses exact stockout dates across warehouses even within the same week and despite larger later gaps', async () => {
    const pool = await createTestPool()
    try {
      await addUrgencyVectorRows(pool)
      await pool.query("update actual_pickups set outbound_date = '2026-06-19', qty_ton = 500 where product_id = 'URG-V-M'")
      await pool.query("update actual_pickups set outbound_date = '2026-06-16' where product_id = 'URG-V-C'")
      for (const grain of ['day', 'week']) {
        const result = await getFullMatrix(pool, {
          from: '2026-06-15', to: '2026-07-05', today: '2026-06-15', grain, sort: 'urgency',
        })
        expect(result.rows.slice(0, 4).map((row) => row.productId)).toEqual([
          'URG-V-C', 'URG-V-M', 'URG-V-R', 'URG-V-W',
        ])
      }
    } finally {
      await pool.end()
    }
  })

  it('sorts individual rows before the 300-row cap without pulling a safe SKU along with its warehouse', async () => {
    const pool = await createTestPool()
    try {
      await addUrgencySortRows(pool)
      const query = { from: '2026-06-15', to: '2026-06-15', grain: 'day', today: '2026-06-15' }
      const [defaultMatrix, urgencyMatrix] = await Promise.all([
        getFullMatrix(pool, query),
        getFullMatrix(pool, { ...query, sort: 'urgency' }),
      ])

      expect(defaultMatrix.rows[1]?.warehouseId).toBe('URG-B')
      expect(urgencyMatrix).toMatchObject({
        truncated: true,
        totalRowCount: 303,
      })
      expect(urgencyMatrix.rows).toHaveLength(300)
      expect(urgencyMatrix.rows.slice(0, 1).map((row) => row.rowKey)).toEqual([
        'URG-A-MISSING::URG-A',
      ])
      expect(urgencyMatrix.rows.slice(1).every((row) => row.warehouseId === 'URG-B')).toBe(true)
      expect(urgencyMatrix.rows.slice(1).map((row) => row.rowKey)).toEqual(
        defaultMatrix.rows.slice(1, 300).map((row) => row.rowKey),
      )

      const filtered = await getFullMatrix(pool, { ...query, sort: 'urgency', warehouseIds: 'URG-B' })
      expect(filtered).toMatchObject({ truncated: false, totalRowCount: 301 })
      expect(filtered.rows).toHaveLength(301)
      expect(filtered.rows.every((row) => row.warehouseId === 'URG-B')).toBe(true)

      const riskOnly = await getFullMatrix(pool, { ...query, sort: 'urgency', riskOnly: true })
      expect(riskOnly.rows.map((row) => row.rowKey)).toEqual(['URG-A-MISSING::URG-A'])

      await pool.query('update shipment_schedule_snapshots set is_current = false')
      const unknown = await getFullMatrix(pool, {
        ...query,
        sort: 'urgency',
        productIds: 'URG-A-MISSING,URG-A-COVERED',
      })
      expect(unknown.transitSnapshotAvailable).toBe(false)
      expect(unknown.rows.map((row) => row.rowKey)).toEqual([
        'URG-A-MISSING::URG-A',
      ])
      expect(unknown.rows[0]?.cells['2026-06-15']).toMatchObject({
        status: 'none',
        projectedBalanceQtyTon: null,
      })

      await expect(getFullMatrix(pool, { ...query, sort: 'priority' })).rejects.toThrow('全盘透视排序方式无效')
    } finally {
      await pool.end()
    }
  })

  it('keeps overstock separate from stockout colors, dates and risk filtering when the query start moves', async () => {
    const pool = await createTestPool()
    try {
      await pool.query("update inventories set on_hand_qty_ton = 1855, balance_date = '2026-06-14'")
      await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
        planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
        sourceFingerprint: await currentSourceFingerprint(pool),
        runDate: '2026-06-12',
      })])
      await pool.query(`insert into alerts
        (id, calculation_run_id, alert_type, risk_level, warehouse_id, product_id, affected_qty_ton, reason, suggested_action)
        values ('OVERSTOCK', 'RUN-1', 'overstock', 'P2', 'WH-SH', 'PROD-1', 1000, '库存积压', 'fixture')`)

      const query = { from: '2026-06-15', to: '2026-06-28', grain: 'week', today: '2026-06-15' }
      const full = await getFullMatrix(pool, query)
      const shifted = await getFullMatrix(pool, { ...query, from: '2026-06-22' })
      for (const matrix of [full, shifted]) {
        expect(matrix.calculationFreshness.status).toBe('current')
        expect(matrix.summary).toMatchObject({ riskComboCount: 0, p0p1ComboCount: 0, openAlertCount: 0, earliestStockoutDate: null })
        expect(matrix.rows[0]).toMatchObject({ hasRisk: false, nearestRiskLevel: null, earliestRiskDate: null, earliestStockoutDate: null })
      }
      expect(shifted.rows[0].cells['2026-06-22'].status).toBe(full.rows[0].cells['2026-06-22'].status)
      expect(shifted.rows[0].cells['2026-06-22'].projectedBalanceQtyTon).toBe(full.rows[0].cells['2026-06-22'].projectedBalanceQtyTon)
      expect((await getFullMatrix(pool, { ...query, riskOnly: true })).rows).toEqual([])
      // This is a read-model correction, not deletion or acknowledgement of the stored alert.
      expect((await pool.query("select status from alerts where id = 'OVERSTOCK'")).rows).toEqual([{ status: 'open' }])
    } finally { await pool.end() }
  })

  it('does not treat saved shortages or an open warning as a stockout absent from the current forecast', async () => {
    const pool = await createTestPool()
    try {
      await pool.query("update inventories set on_hand_qty_ton = 1855, balance_date = '2026-06-14'")
      await pool.query('update calculation_runs set summary_json = $1', [JSON.stringify({
        planCalculationSemantics: PLAN_CALCULATION_SEMANTICS,
        sourceFingerprint: await currentSourceFingerprint(pool),
        runDate: '2026-06-12',
      })])
      await pool.query(`insert into alerts
        (id, calculation_run_id, alert_type, risk_level, warehouse_id, product_id, affected_date, affected_qty_ton, reason, suggested_action)
        values ('SAVED-WARNING', 'RUN-1', 'plan_supply_shortage', 'P0', 'WH-SH', 'PROD-1', '2026-06-16', 20, 'fixture', 'fixture')`)
      await pool.query(`insert into shortages
        (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
         required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
        values ('SAVED-SHORTAGE', 'RUN-1', 'DEMAND', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-16',
          20, 0, 20, 'fixture', 'P0', 'fixture')`)
      const matrix = await getFullMatrix(pool, { from: '2026-06-15', to: '2026-06-21', grain: 'week', today: '2026-06-15' })
      expect(matrix.rows[0].cells['2026-06-15']).toMatchObject({
        shortageQtyTon: '20.000', openAlertCount: 1, status: 'covered', riskLevel: null, intraPeriodStockoutDate: null,
      })
      expect(matrix.rows[0]).toMatchObject({ hasRisk: false, earliestStockoutDate: null })
      expect(matrix.summary.riskComboCount).toBe(0)
    } finally { await pool.end() }
  })

  it('keeps missing transit unknown across matrix and SKU trend while accepting an explicit empty snapshot', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-17' where id = 'INV-1'")
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')

    const missingMatrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-18', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })
    const missingRow = missingMatrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')!
    expect(missingMatrix.transitSnapshotAvailable).toBe(false)
    expect(missingRow.projectionAvailable).toBe(false)
    expect(missingRow.cells['2026-06-17']).toMatchObject({
      openingBalanceQtyTon: null,
      inboundQtyTon: null,
      netChangeQtyTon: null,
      projectedBalanceQtyTon: null,
    })
    expect(missingRow.cells['2026-06-18']).toMatchObject({
      openingBalanceQtyTon: null,
      inboundQtyTon: null,
      netChangeQtyTon: null,
      projectedBalanceQtyTon: null,
    })

    const missingTrend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-17', to: '2026-06-18',
      today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(missingTrend.transitSnapshotAvailable).toBe(false)
    expect(missingTrend.openingInventoryWarning).toContain('无当前库存余额')
    expect(missingTrend.points[0]).toMatchObject({
      inboundQtyTon: null,
      openingBalanceQtyTon: null,
      inventoryBalanceQtyTon: null,
    })
    expect(missingTrend.points[1]).toMatchObject({
      inboundQtyTon: null,
      netChangeQtyTon: null,
      inventoryBalanceQtyTon: null,
    })

    await insertEmptyCurrentTransitSnapshot(pool, 'SCHEDULE-SNAPSHOT-EMPTY')
    const knownMatrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-18', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(knownMatrix.transitSnapshotAvailable).toBe(true)
    expect(knownMatrix.rows.find((row) => row.rowKey === 'PROD-1::WH-SH')).toMatchObject({
      projectionAvailable: true,
      cells: { '2026-06-18': { inboundQtyTon: '0.000' } },
    })
    const knownTrend = await getSkuTrend(pool, {
      productId: 'PROD-1', warehouseId: 'WH-SH', from: '2026-06-18', to: '2026-06-18',
      today: '2026-06-17', planModel: 'daily_linear',
    })
    expect(knownTrend.transitSnapshotAvailable).toBe(true)
    expect(knownTrend.points[0]).toMatchObject({ inboundQtyTon: '0.000' })
    expect(knownTrend.points[0].inventoryBalanceQtyTon).not.toBeNull()
  })

  it('keeps only the D+1 remainder of an ISO week plan after a current inventory baseline', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-09-10' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
       values ('PLAN-WEEKLY-D-REMAINDER', 'CUST-1', 'PROD-1', '2026-09-07', '2026-09-13', 70, 7000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-WEEKLY-D-REMAINDER')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT-WEEKLY-D-REMAINDER', 'PLAN-WEEKLY-D-REMAINDER', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000)`,
    )

    const matrix = await getFullMatrix(pool, {
      from: '2026-09-07', to: '2026-09-13', grain: 'week', today: '2026-09-10', planModel: 'iso_week_linear',
    })

    expect(matrix.rows[0]?.cells['2026-09-07']).toMatchObject({
      // 70t / 4 remaining days; D is settled, retain 3 * 17.5t.
      plannedQtyTon: '52.500',
      bufferedPlannedQtyTon: '52.500',
      projectedDemandQtyTon: '52.500',
      projectedBalanceQtyTon: '-2.500',
    })
  })

  it('treats the current inventory effective date as an end-of-day baseline and skips that date events', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query("update inventories set balance_date = '2026-06-21' where id = 'INV-1'")
    await pool.query(
      `insert into actual_pickups
         (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-ON-BASELINE', 'CUST-2', 'WH-SH', 'PROD-1', '2026-06-21', 10, 1000,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-ON-BASELINE')`,
    )
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
       values ('PLAN-ON-BASELINE', 'CUST-1', 'PROD-1', '2026-06-21', '2026-06-21', 10, 1000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-ON-BASELINE')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT-ON-BASELINE', 'PLAN-ON-BASELINE', 'CUST-1', 'WH-SH', 'PROD-1', 10, 1000)`,
    )

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-21', to: '2026-06-21', grain: 'day', today: '2026-06-21', planModel: 'daily_linear',
    })

    const cell = matrix.rows[0].cells['2026-06-21']
    // 6/21's physical stock is already its day-end quantity.  Its order,
    // plan and Sunday weekly-arrival supply may not be applied again. It is
    // not evidence for a start-of-day opening balance.
    expect(cell).toMatchObject({
      openingBalanceQtyTon: null,
      customerOrderQtyTon: '0.000',
      plannedQtyTon: '0.000',
      inboundQtyTon: '0.000',
      projectedBalanceQtyTon: '50.000',
    })
    expect(cell.inboundEvents).toEqual([])
  })

  it('rolls a stale current inventory balance forward from D+1 before the selected matrix window', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-17', to: '2026-06-17', grain: 'day', today: '2026-06-17', planModel: 'daily_linear',
    })

    // 6/16's 60-ton order is after D and therefore part of the read-only
    // carry-in estimate.  6/17 then deducts its own 30-ton order.
    expect(matrix.rows[0].cells['2026-06-17']).toMatchObject({
      openingBalanceQtyTon: '-10.000',
      customerOrderQtyTon: '30.000',
      projectedBalanceQtyTon: '-40.000',
    })
  })

  it('marks a weekly cell missing when outbound demand causes stockout before later inbound arrives', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const matrix = await getFullMatrix(pool, {
      from: '2026-06-15',
      to: '2026-06-21',
      grain: 'week',
      today: '2026-06-15',
      planModel: 'iso_week_linear',
    })

    expect(matrix.summary.earliestStockoutDate).toBe('2026-06-16')
    expect(matrix.summary.riskComboCount).toBe(1)
    expect(matrix.rows).toHaveLength(1)

    const row = matrix.rows[0]
    expect(row.rowKey).toBe('PROD-1::WH-SH')
    expect(row.productName).toBe('起酥油')
    expect(row.warehouseName).toBe('上海仓')
    expect(row.earliestRiskDate).toBe('2026-06-16')
    expect(row.hasRisk).toBe(true)

    const cell = row.cells['2026-06-15']
    expect(cell).toMatchObject({
      periodLabel: 'W25 06-15~06-21',
      openingBalanceQtyTon: '50.000',
      customerOrderQtyTon: '90.000',
      inboundQtyTon: '80.000',
      projectedBalanceQtyTon: '40.000',
      intraPeriodLowestBalanceQtyTon: '-40.000',
      intraPeriodStockoutDate: '2026-06-16',
      intraPeriodStockoutGapQtyTon: '10.000',
      runwayDays: 1,
      status: 'missing',
      riskLevel: 'P1',
    })
    expect(cell.inboundEvents).toEqual([{ date: '2026-06-21', qtyTon: '80.000' }])
  })

  it('counts forward to the W42 stockout from W37, even with no historical consumption', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-09-06' where id = 'INV-1'")
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
      values ('ORDER-W42', 'CUST-1', 'WH-SH', 'PROD-1', '2026-10-12', 60, 6000,
        'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-W42')`)
    await pool.query(`insert into shortages
      (id, calculation_run_id, demand_id, customer_id, warehouse_id, product_id, demand_date,
       required_qty_ton, allocated_qty_ton, shortage_qty_ton, reason, risk_level, suggested_action)
      values ('LOW-RISK', 'RUN-1', 'DEMO-DEMAND', 'CUST-1', 'WH-SH', 'PROD-1', '2026-10-05',
        1, 0, 1, 'fixture', 'P2', 'fixture')`)
    const matrix = await getFullMatrix(pool, {
      from: '2026-09-07', to: '2026-10-18', today: '2026-09-07', grain: 'week',
    })
    const row = matrix.rows[0]
    expect(row.currentRunwayDays).toBeNull()
    expect(row.cells['2026-09-07']).toMatchObject({ runwayDays: 35, runwayCensored: false, projectedBalanceQtyTon: '50.000' })
    expect(row.cells['2026-10-05']).toMatchObject({ runwayDays: 7, status: 'critical' })
    expect(row.cells['2026-10-12']).toMatchObject({ runwayDays: 0, status: 'missing', projectedBalanceQtyTon: '-10.000' })
    expect(matrix.summary.earliestStockoutDate).toBe('2026-10-12')
  })

  it('keeps runway independent of display grain while preserving the selected plan model', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-06-14' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
         (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
       values ('PLAN-RUNWAY-GRAIN', 'CUST-1', 'PROD-1', '2026-06-15', '2026-06-21', 70, 7000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-RUNWAY-GRAIN')`,
    )
    await pool.query(
      `insert into customer_plan_splits
         (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('SPLIT-RUNWAY-GRAIN', 'PLAN-RUNWAY-GRAIN', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000)`,
    )

    const range = { from: '2026-06-15', to: '2026-06-21', today: '2026-06-15' }
    for (const planModel of ['iso_week_linear', 'daily_linear'] as const) {
      const [weekly, daily] = await Promise.all([
        getFullMatrix(pool, { ...range, grain: 'week', planModel }),
        getFullMatrix(pool, { ...range, grain: 'day', planModel }),
      ])
      const weeklyCell = weekly.rows[0]!.cells['2026-06-15']
      const dailyCell = daily.rows[0]!.cells['2026-06-15']

      // Both views replay the same dated demand events.  Only the card
      // grouping changes, so the first weekly card must agree with its D0
      // daily card rather than rounding to a seven-day display interval.
      expect(weeklyCell).toMatchObject({
        runwayDays: dailyCell.runwayDays,
        runwayCensored: dailyCell.runwayCensored,
      })
    }

    const weeklyModel = await getFullMatrix(pool, { ...range, grain: 'day', planModel: 'iso_week_linear' })
    const dailyModel = await getFullMatrix(pool, { ...range, grain: 'day', planModel: 'daily_linear' })
    expect(weeklyModel.rows[0]!.cells['2026-06-15']).toMatchObject({
      runwayDays: 0,
      intraPeriodStockoutDate: '2026-06-15',
    })
    expect(dailyModel.rows[0]!.cells['2026-06-15']).toMatchObject({
      runwayDays: 5,
    })
    expect(dailyModel.summary.earliestStockoutDate).toBe('2026-06-20')
  })

  it('uses the visible midweek start, and only claims a lower bound when no stockout is observed', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set balance_date = '2026-09-06' where id = 'INV-1'")
    const matrix = await getFullMatrix(pool, {
      from: '2026-09-09', to: '2026-09-11', today: '2026-09-07', grain: 'week',
    })
    expect(matrix.rows[0].cells['2026-09-07']).toMatchObject({ runwayDays: 3, runwayCensored: true })
    expect(matrix.rows[0].cells['2026-09-07'].status).not.toBe('critical')
    expect(matrix.summary.earliestStockoutDate).toBeNull()
  })

  it('starts a recovered period runway at the next stockout instead of a prior interruption', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")
    await pool.query(`insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
      values ('ORDER-RECOVERY', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-23', 60, 6000,
        'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-RECOVERY')`)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-15', to: '2026-06-28', today: '2026-06-15', grain: 'week',
    })
    expect(matrix.rows[0].cells['2026-06-15']).toMatchObject({ runwayDays: 1, projectedBalanceQtyTon: '40.000' })
    expect(matrix.rows[0].cells['2026-06-22']).toMatchObject({ runwayDays: 1, intraPeriodStockoutDate: '2026-06-23' })
  })

  it('does not report a stockout from fractional percentage rounding noise', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query("update inventories set on_hand_qty_ton = 0.3, balance_date = '2026-05-31' where id = 'INV-1'")
    await pool.query(`insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
      values ('PLAN-ROUNDING', 'CUST-1', 'PROD-1', '2026-06-01', '2026-06-01', 0.2, 20, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-ROUNDING')`)
    await pool.query(`insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
      values ('SPLIT-ROUNDING', 'PLAN-ROUNDING', 'CUST-1', 'WH-SH', 'PROD-1', 0.2, 20)`)
    await pool.query("update customer_plans set amplification_pct = 150 where id = 'PLAN-ROUNDING'")
    await publishFixturePlanAmplification(pool, 'PLAN-ROUNDING', 150)
    const result = await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-01', today: '2026-06-01', grain: 'day',
      planModel: 'daily_linear',
    })
    expect(result.rows[0].cells['2026-06-01']).toMatchObject({
      projectedBalanceQtyTon: '0.000', status: 'covered', riskLevel: null, intraPeriodStockoutDate: null,
    })
    expect(result.summary.earliestStockoutDate).toBeNull()
  })

  it('keeps historical consumption estimates separate from the observed forecast runway', async () => {
    const pool = await createTestPool()
    await pool.query("update inventories set balance_date = '2026-06-15' where id = 'INV-1'")

    const query = {
      from: '2026-06-15',
      to: '2026-06-15',
      today: '2026-06-15',
      grain: 'day' as const,
    }
    const sourceDataBefore = await pool.query<{ inventory: string; pickups: string }>(
      `select
         (select on_hand_qty_ton::text from inventories where id = 'INV-1') as inventory,
         (select sum(qty_ton)::text from actual_pickups) as pickups`,
    )
    const baseline = await getFullMatrix(pool, query)
    const baselineRow = baseline.rows[0]
    const baselineCell = baselineRow.cells['2026-06-15']

    expect(baselineRow.dailyConsumptionQtyTon).toBe('1.000')
    expect(baselineRow.currentRunwayDays).toBe(50)
    expect(baselineCell.projectedBalanceQtyTon).toBe('50.000')

    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values ('demand_consumption_lookback_days', '6'::jsonb, '消耗速率回看天数', 'inventory')`,
    )
    const configured = await getFullMatrix(pool, query)
    const configuredRow = configured.rows[0]
    const configuredCell = configuredRow.cells['2026-06-15']

    expect(configuredRow.dailyConsumptionQtyTon).toBe('5.000')
    expect(configuredRow.currentRunwayDays).toBe(10)
    expect(configuredCell.runwayDays).toBe(1)
    expect(configuredCell.runwayCensored).toBe(true)
    expect(configuredCell.runwayDays).toBe(baselineCell.runwayDays)
    expect(configuredCell.projectedBalanceQtyTon).toBe(baselineCell.projectedBalanceQtyTon)
    expect(configuredRow.currentInventoryQtyTon).toBe(baselineRow.currentInventoryQtyTon)
    expect(await pool.query(
      `select
         (select on_hand_qty_ton::text from inventories where id = 'INV-1') as inventory,
         (select sum(qty_ton)::text from actual_pickups) as pickups`,
    )).toEqual(sourceDataBefore)
  })

  it('simulates only the uncovered plan tail without adding historical reserve quantities', async () => {
    const pool = await createTestPool()
    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query("update inventories set on_hand_qty_ton = 60, balance_date = '2026-05-31' where id = 'INV-1'")
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, source, feishu_record_id)
       values ('PLAN-SCENARIO-SERVICE', 'CUST-1', 'PROD-1', '2026-06-01', '2026-06-07', 70, 7000, '${FEISHU_PLAN_SOURCE}', 'REC-PLAN-SCENARIO-SERVICE')`,
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty)
       values ('PLAN-SCENARIO-SERVICE-SPLIT', 'PLAN-SCENARIO-SERVICE', 'CUST-1', 'WH-SH', 'PROD-1', 70, 7000)`,
    )
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-SCENARIO-TAKEOVER', 'CUST-1', 'WH-SH', 'PROD-1', '2026-06-02', 10, 1000,
         'posted', '${FEISHU_ORDER_SOURCE}', 'REC-ORDER-SCENARIO-TAKEOVER')`,
    )
    const before = await pool.query<{ plans: string; orders: string; inventory: string }>(
      `select
         (select count(*) from customer_plans)::text as plans,
         (select count(*) from actual_pickups)::text as orders,
         (select sum(on_hand_qty_ton)::text from inventories) as inventory`,
    )

    await pool.query("update customer_plans set amplification_pct = 150 where id = 'PLAN-SCENARIO-SERVICE'")
    await publishFixturePlanAmplification(pool, 'PLAN-SCENARIO-SERVICE', 150)
    const matrix = await getFullMatrix(pool, {
      from: '2026-06-01',
      to: '2026-06-07',
      grain: 'week',
      today: '2026-06-01',
    })
    const cell = matrix.rows[0].cells['2026-06-01']
    expect(matrix.planScenario).toEqual({})
    expect(cell).toMatchObject({
      customerOrderQtyTon: '10.000',
      // Complete amplified plan 70 * 150% - 10 posted = 95t.
      plannedQtyTon: '95.000',
      bufferedPlannedQtyTon: '95.000',
      projectedBalanceQtyTon: '-45.000',
      intraPeriodStockoutDate: '2026-06-01',
      status: 'missing',
    })

    const detail = await getFullMatrixDetail(pool, {
      customerId: 'CUST-1',
      productId: 'PROD-1',
      warehouseId: 'WH-SH',
      from: '2026-06-01',
      to: '2026-06-07',
      today: '2026-06-01',
    })
    expect(detail.context.planScenario).toEqual({})
    expect(detail.orders.map((order) => order.qtyTon)).toEqual(['10.000'])
    expect(detail.plans.reduce((sum, plan) => sum + Number(plan.periodPlannedQtyTon), 0)).toBe(95)
    expect(detail.plans.reduce((sum, plan) => sum + Number(plan.periodBufferedQtyTon), 0)).toBe(95)

    const trend = await getSkuTrend(pool, {
      customerId: 'CUST-1', productId: 'PROD-1', warehouseId: 'WH-SH',
      from: '2026-06-01', to: '2026-06-07', today: '2026-06-01',
    })
    expect(trend.planScenario).toEqual({})
    expect(trend.points.reduce((sum, point) => sum + Number(point.plannedQtyTon), 0)).toBe(95)
    expect(trend.points.reduce((sum, point) => sum + Number(point.customerOrderQtyTon), 0)).toBe(10)

    await pool.query("update customer_plans set amplification_pct = 100 where id = 'PLAN-SCENARIO-SERVICE'")
    await publishFixturePlanAmplification(pool, 'PLAN-SCENARIO-SERVICE', 100)
    const baseline = await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01',
    })
    expect(baseline.rows[0].cells['2026-06-01'].bufferedPlannedQtyTon).toBe('60.000')
    expect(await getFullMatrix(pool, {
      from: '2026-06-01', to: '2026-06-07', grain: 'week', today: '2026-06-01',
      planScenario: { 'CUST-1': '100' },
    })).toEqual(baseline)

    const after = await pool.query<{ plans: string; orders: string; inventory: string }>(
      `select
         (select count(*) from customer_plans)::text as plans,
         (select count(*) from actual_pickups)::text as orders,
         (select sum(on_hand_qty_ton)::text from inventories) as inventory`,
    )
    expect(after.rows).toEqual(before.rows)
  })
})
