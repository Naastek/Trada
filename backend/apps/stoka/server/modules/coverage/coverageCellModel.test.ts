import { describe, expect, it } from 'vitest'
import {
  buildCellsForPeriod,
  builtCellToRow,
  cellDto,
  coverageStatus,
  summarizeCells,
  type CoverageData,
  type Period,
} from './coverageCellModel'

const period: Period = { key: 'this_week', label: '本周', start: '2026-05-04', end: '2026-05-10' }
const demand: CoverageData['demands'][number] = {
  customer_id: 'C1', warehouse_id: 'W1', product_id: 'SKU1', demand_date: '2026-05-06',
  quantity_ton: '20', source_tier: 'customer_plan', source_demand_id: 'D1', source_demand_ids: ['D1'],
  customer_name: '客户', warehouse_name: '仓库', product_name: '产品',
}
const requirement: CoverageData['requirements'][number] = {
  id: 'R1', calculation_run_id: 'RUN1', plan_model: 'iso_week_linear', demand_id: 'D1',
  customer_id: 'C1', warehouse_id: 'W1', product_id: 'SKU1',
  period_start: period.start, period_end: period.end,
  required_qty_ton: '20', reserved_qty_ton: '8', shortage_qty_ton: '12',
  source: 'auto', status: 'open', customer_name: '客户', warehouse_name: '仓库', product_name: '产品',
}
const orderShortage: CoverageData['alerts'][number] = {
  id: 'A1', plan_model: 'iso_week_linear', alert_type: 'order_coverage_shortage', risk_level: 'P1',
  customer_id: 'C1', warehouse_id: 'W1', product_id: 'SKU1', affected_qty_ton: '5',
  affected_date: '2026-05-06', reason: '订单库存不足', suggested_action: '补货', status: 'open',
  created_at: '2026-05-06', customer_name: '客户', warehouse_name: '仓库', product_name: '产品',
}
const data = (known: boolean): CoverageData => ({
  demands: [demand], allocations: [], shortages: [], alerts: [], requirements: [requirement],
  transitSnapshotAvailable: known, transitKnownForProduct: () => known,
})

describe('coverage cell pure model', () => {
  it('keeps empty datasets distinct from unavailable forecast data', () => {
    const fixture = data(true)
    fixture.demands = []
    fixture.requirements = []
    expect(buildCellsForPeriod(fixture, period, 'warehouse_product')).toEqual([])
    expect(summarizeCells([], true)).toMatchObject({ requiredQtyTon: '0.000', allocatedQtyTon: '0.000', shortageQtyTon: '0.000', forecastKnown: true })
    expect(summarizeCells([], false)).toMatchObject({ requiredQtyTon: '0.000', allocatedQtyTon: null, shortageQtyTon: null, forecastKnown: false })
  })

  it('accumulates duplicate source rows in first appearance order without changing inputs', () => {
    const fixture = data(true)
    fixture.demands = []
    const second = { ...requirement, id: 'R2', warehouse_id: 'W2', product_id: 'SKU2' }
    fixture.requirements = [second, requirement, second]
    const before = JSON.stringify(fixture)
    const cells = buildCellsForPeriod(fixture, period, 'warehouse_product')
    expect(cells.map(cell => [cell.rowKey, cell.requiredQtyTon, cell.allocatedQtyTon])).toEqual([
      ['W2::SKU2', '40.000', '16.000'], ['W1::SKU1', '20.000', '8.000'],
    ])
    expect(JSON.stringify(fixture)).toBe(before)
  })

  it('keeps an unknown forecast pending and hides quantity conclusions in the public DTO', () => {
    const [cell] = buildCellsForPeriod(data(false), period, 'warehouse_product')
    expect(cell).toMatchObject({
      rowKey: 'W1::SKU1', requiredQtyTon: '20.000', allocatedQtyTon: '0.000',
      status: 'unknown', forecastKnown: false,
    })
    const publicCell = cellDto(builtCellToRow(cell, 'iso_week_linear'))
    expect(publicCell).toMatchObject({
      requiredQtyTon: '20.000', allocatedQtyTon: null, shortageQtyTon: null,
      coveragePercent: null, forecastKnown: false,
    })
    expect(summarizeCells([cell], false)).toMatchObject({
      requiredQtyTon: '20.000', allocatedQtyTon: null, shortageQtyTon: null,
      coveragePercent: null, forecastKnown: false,
    })
  })

  it('uses requirement quantities, adds order-only shortages, and excludes overstock', () => {
    const fixture = data(true)
    fixture.alerts = [orderShortage, { ...orderShortage, id: 'A2', alert_type: 'overstock', affected_qty_ton: '100' }]
    const [cell] = buildCellsForPeriod(fixture, period, 'warehouse_product')
    expect(cell).toMatchObject({
      requiredQtyTon: '25.000', allocatedQtyTon: '8.000', shortageQtyTon: '17.000',
      coveragePercent: '32.0', status: 'critical', openAlertCount: 1, totalAlertCount: 1,
    })
    expect(summarizeCells([cell], true)).toMatchObject({
      requiredQtyTon: '25.000', allocatedQtyTon: '8.000', shortageQtyTon: '17.000',
      coveragePercent: '32.0', openAlerts: 1, forecastKnown: true,
    })
  })

  it('keeps coverage threshold boundaries and zero-demand semantics', () => {
    expect(coverageStatus(0, 0)).toBe('none')
    expect(coverageStatus(0, 1)).toBe('missing')
    expect(coverageStatus(50, 1)).toBe('risk')
    expect(coverageStatus(80, 1)).toBe('warning')
    expect(coverageStatus(100, 1)).toBe('covered')
  })
})
