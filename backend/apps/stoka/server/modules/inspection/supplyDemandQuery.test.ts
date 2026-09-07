import { describe, expect, it } from 'vitest'
import { supplyDemandTestDataset } from '../../../tests/fixtures/supplyDemand.js'
import { buildSupplyDemandPeriods, cellColumnKey, materializeSupplyDemandItem, organizeSupplyDemand, parseSupplyDemandQuery, summarizeSupplyDemand, supplyDemandBusinessDate, supplyDemandFields, supplyDemandItems } from './supplyDemandQuery.js'
import { SupplyDemandSessions, supplyDemandResponse } from './supplyDemandSession.js'
import { selectSupplyDemandExport, supplyDemandSafeText } from './supplyDemandExport.js'
import type { SupplyDemandFilter } from './supplyDemandTypes.js'

const day = '2026-09-07'
const rule = (field: string, op: 'eq' | 'lt' | 'gt' | 'empty', value?: string | number | boolean | null): SupplyDemandFilter => ({ kind: 'rule', field, op, value })
const query = (value: Record<string, unknown> = {}) => parseSupplyDemandQuery(value, day)

describe('supply-demand date and query contracts', () => {
  it('pins the Shanghai business day and builds disjoint inclusive 7/30/90 horizons', () => {
    expect(supplyDemandBusinessDate(new Date('2026-09-06T16:00:00Z'))).toBe(day)
    expect(buildSupplyDemandPeriods(query())).toEqual([
      { key: day, label: '近期', start: day, end: '2026-09-13' },
      { key: '2026-09-14', label: '中期', start: '2026-09-14', end: '2026-10-06' },
      { key: '2026-10-07', label: '远期', start: '2026-10-07', end: '2026-12-05' },
    ])
    for (const invalid of [{ today: '2027-01-01' }, { from: '2026-09-06' }, { to: '2027-09-07' }, { horizonEnds: [30, 7, 90] }, { from: '2026-02-30' }]) expect(() => query(invalid)).toThrow()
  })
  it('clips natural weeks and months exactly and supports 365 daily periods without old caps', () => {
    expect(buildSupplyDemandPeriods(query({ mode: 'week', from: '2026-09-09', to: '2026-09-15' })).map(({ start, end }) => [start, end])).toEqual([
      ['2026-09-09', '2026-09-13'], ['2026-09-14', '2026-09-15'],
    ])
    expect(buildSupplyDemandPeriods(query({ mode: 'month', from: '2026-12-30', to: '2027-02-02' })).map(({ start, end }) => [start, end])).toEqual([
      ['2026-12-30', '2026-12-31'], ['2027-01-01', '2027-01-31'], ['2027-02-01', '2027-02-02'],
    ])
    expect(buildSupplyDemandPeriods(query({ mode: 'day', to: '2027-09-06' }))).toHaveLength(365)
    expect(() => query({ mode: 'custom', to: '2026-10-01', customEnds: ['2026-09-20', '2026-09-19', '2026-10-01'] })).toThrow()
  })
})

describe('whole-result filtering, grouping, sorting and totals', () => {
  it('preserves zero and unknowns and sorts real numbers with nulls last in either direction', () => {
    const dataset = supplyDemandTestDataset()
    for (const direction of ['asc', 'desc']) {
      const q = query({ groupBy: [], sort: [{ field: 'currentInventoryQtyTon', direction }] })
      const fields = supplyDemandFields(dataset, 'wide'), items = supplyDemandItems(dataset, q, fields)
      organizeSupplyDemand(items, dataset, q, fields)
      expect(items.map((item) => item.values.currentInventoryQtyTon)).toEqual(direction === 'asc' ? [0, 100, null] : [100, 0, null])
    }
    const q = query({ filter: rule('currentInventoryQtyTon', 'eq', 0) })
    expect(supplyDemandItems(dataset, q, supplyDemandFields(dataset, 'wide')).map((item) => item.rowKey)).toEqual(['SKU-1::WH-1'])
    expect(() => supplyDemandItems(dataset, query({ filter: rule('currentInventoryQtyTon', 'gt', '0') }), supplyDemandFields(dataset, 'wide'))).toThrow('数量筛选')
    expect(() => supplyDemandItems(dataset, query({ filter: rule('__proto__', 'eq', 'x') }), supplyDemandFields(dataset, 'wide'))).toThrow('筛选字段')
  })
  it('distinguishes same-period AND from independent period matches and uses raw metric keys', () => {
    const dataset = supplyDemandTestDataset(1), row = dataset.rows[0]
    row.cells[dataset.periods[0].key].customerOrderQtyTon = 200
    row.cells[dataset.periods[0].key].projectedBalanceQtyTon = 10
    row.cells[dataset.periods[1].key].customerOrderQtyTon = 20
    row.cells[dataset.periods[1].key].projectedBalanceQtyTon = -10
    const filter: SupplyDemandFilter = { kind: 'group', logic: 'and', children: [rule('customerOrderQtyTon', 'gt', 100), rule('projectedBalanceQtyTon', 'lt', 0)] }
    const condition = { quantifier: 'any', samePeriod: true, filter }
    const fields = supplyDemandFields(dataset, 'wide')
    expect(supplyDemandItems(dataset, query({ periodFilter: condition }), fields)).toHaveLength(0)
    expect(supplyDemandItems(dataset, query({ periodFilter: { ...condition, samePeriod: false } }), fields)).toHaveLength(1)
    expect(supplyDemandItems(dataset, query({ periodFilter: { quantifier: 'all', samePeriod: true, filter: rule('projectedBalanceQtyTon', 'lt', 0) } }), fields)).toHaveLength(0)
  })
  it('sorts/filters all 350 combinations before pagination and maintains complete group counts', () => {
    const dataset = supplyDemandTestDataset(350), q = query({ pageSize: 10, groupBy: ['productFamily'], sort: [{ field: 'currentInventoryQtyTon', direction: 'desc' }] })
    const sessions = new SupplyDemandSessions(() => Date.parse('2026-09-07T04:00:00Z'))
    const result = sessions.create(dataset, q, 'owner')
    const first = supplyDemandResponse(result)
    expect(first.totalRecords).toBe(350)
    expect(first.items).toHaveLength(10)
    expect(first.items[0].values.currentInventoryQtyTon).toBe(449)
    expect(first.groups[0].summary.comboCount).toBe(350)
    expect(supplyDemandResponse(result, first.nextCursor!).page).toBe(2)
    expect(first.summary.totals.currentInventoryQtyTon).toBeNull()
    // Internal lazy references must not appear in public JSON.
    expect(JSON.stringify(first.items)).not.toContain('sourceRow')
    expect(first.items[0].values.productName).toBe('产品349')
  })
  it('does not merge same-name products or sum stock repeatedly across dates', () => {
    const dataset = supplyDemandTestDataset(2), q = query({ layout: 'long', groupBy: ['productName'] })
    const fields = supplyDemandFields(dataset, q.layout), items = supplyDemandItems(dataset, q, fields)
    const groups = organizeSupplyDemand(items, dataset, q, fields)
    expect(groups).toHaveLength(2)
    expect(groups.map((group) => group.label)).toEqual(['同名产品', '同名产品'])
    const summary = summarizeSupplyDemand(items, dataset, fields)
    expect(summary).toMatchObject({ comboCount: 2, recordCount: 6, openAlertCount: 2, undatedAlertCount: 1, stockoutComboCount: 1, earliestStockoutDate: '2026-09-08', lowestBalanceQtyTon: -45 })
    expect(summary.totals.currentInventoryQtyTon).toBe(100)
    expect(summary.totals['cell:customerOrderQtyTon']).toBe(120)
    expect(summary.totals['cell:projectedBalanceQtyTon']).toBeUndefined()
  })
  it('keeps raw overstock alerts visible without counting or sorting them as stockout risk', () => {
    const dataset = supplyDemandTestDataset(1)
    const row = dataset.rows[0]
    row.openAlertCount = 1
    row.alertTypes = ['overstock']
    row.alertStatuses = ['open']
    row.nearestRiskLevel = 'P0'
    row.hasRisk = true
    row.earliestRiskDate = day
    row.alertIds = ['alert-overstock']
    row.cells[day].openAlertCount = 1
    row.cells[day].alertTypes = ['overstock']
    row.cells[day].alertRiskLevel = 'P0'
    row.cells[day].alertIds = ['alert-overstock']
    dataset.alerts = [{
      id: 'alert-overstock', rowKey: row.rowKey, type: 'overstock', riskLevel: 'P0', status: 'open', affectedDate: day,
      qtyTon: 100, reason: '库存周转偏慢', suggestedAction: '暂不处理', customerId: null, customerName: null, owner: null, calculationRunId: 'test-run',
    }]

    const fields = supplyDemandFields(dataset, 'wide')
    const items = supplyDemandItems(dataset, query({ groupBy: [] }), fields)
    organizeSupplyDemand(items, dataset, query({ groupBy: [] }), fields)
    expect(summarizeSupplyDemand(items, dataset, fields)).toMatchObject({
      riskComboCount: 0,
      stockoutComboCount: 0,
      earliestStockoutDate: null,
      openAlertCount: 1,
    })
  })
  it('counts a selected pre-stockout period as risk when its daily forecast reaches a later stockout', () => {
    const dataset = supplyDemandTestDataset(2)
    const row = dataset.rows[1]
    row.cells[day].intraPeriodStockoutDate = null
    row.cells[day].intraPeriodStockoutGapQtyTon = null
    row.cells[day].status = 'warning'
    const fields = supplyDemandFields(dataset, 'long')
    const items = supplyDemandItems(dataset, query({ layout: 'long' }), fields)
      .filter((item) => item.rowKey === row.rowKey && item.periodKey === day)

    expect(summarizeSupplyDemand(items, dataset, fields)).toMatchObject({
      riskComboCount: 1,
      stockoutComboCount: 0,
      earliestStockoutDate: null,
    })
  })
  it('keeps undated alerts in row totals but outside period predicates', () => {
    const dataset = supplyDemandTestDataset(2)
    dataset.rows[1].cells[day].openAlertCount = 0
    dataset.rows[1].cells[day].alertIds = []
    dataset.alerts = dataset.alerts.filter((alert) => alert.affectedDate === null)
    dataset.rows[1].alertIds = ['alert-undated']
    const fields = supplyDemandFields(dataset, 'wide')
    const items = supplyDemandItems(dataset, query({ periodFilter: { quantifier: 'any', samePeriod: true, filter: rule('openAlertCount', 'gt', 0) } }), fields)
    expect(items).toHaveLength(0)
    const all = supplyDemandItems(dataset, query(), fields)
    expect(summarizeSupplyDemand(all, dataset, fields).openAlertCount).toBe(1)
  })
  it('uses actual dynamic dates rather than strings of displayed quantities', () => {
    const dataset = supplyDemandTestDataset(2)
    const q = query({ groupBy: [], sort: [{ field: cellColumnKey(day, 'projectedBalanceQtyTon'), direction: 'asc' }] })
    const fields = supplyDemandFields(dataset, 'wide'), items = supplyDemandItems(dataset, q, fields)
    organizeSupplyDemand(items, dataset, q, fields)
    expect(materializeSupplyDemandItem(items[0], fields).values[cellColumnKey(day, 'projectedBalanceQtyTon')]).toBe(-15)
  })
  it('counts only open undated alerts across layouts and keeps reported inventory at risk', () => {
    const dataset = supplyDemandTestDataset(2)
    dataset.alerts.find((alert) => alert.id === 'alert-undated')!.status = 'completed'
    dataset.rows[0].dataStatus = 'dated'
    for (const layout of ['wide', 'long'] as const) {
      const q = query({ layout }), fields = supplyDemandFields(dataset, layout)
      const summary = summarizeSupplyDemand(supplyDemandItems(dataset, q, fields), dataset, fields)
      expect(summary.undatedAlertCount).toBe(0)
      expect(summary.riskComboCount).toBeGreaterThanOrEqual(1)
    }
  })
  it('filters inventory update calendar dates in Shanghai while retaining the original timestamp', () => {
    const dataset = supplyDemandTestDataset(1)
    dataset.rows[0].inventoryUpdatedAt = '2026-09-06T17:30:00Z'
    const q = query({ filter: rule('inventoryUpdatedDate', 'eq', day) }), fields = supplyDemandFields(dataset, 'wide')
    const items = supplyDemandItems(dataset, q, fields)
    expect(items).toHaveLength(1)
    expect(items[0].values.inventoryUpdatedAt).toBe('2026-09-06T17:30:00Z')
    expect(items[0].values.inventoryUpdatedDate).toBe(day)
  })
})

describe('immutable results and export projection', () => {
  it('expires results, rejects other principals and keeps distinct filter versions immutable', () => {
    let now = Date.parse('2026-09-07T04:00:00Z')
    const sessions = new SupplyDemandSessions(() => now)
    const first = sessions.create(supplyDemandTestDataset(), query(), 'owner')
    expect(() => sessions.get(first.id, 'other')).toThrow('结果已失效')
    const filtered = sessions.reuse(first, query({ filter: rule('currentInventoryQtyTon', 'eq', 0) }), 'owner')
    expect(first.items).toHaveLength(3)
    expect(filtered.items).toHaveLength(1)
    expect(filtered.id).not.toBe(first.id)
    now += 300_001
    expect(() => sessions.get(first.id, 'owner')).toThrow('结果已失效')
  })
  it('exports all matched rows, respects page scope and flattens CSV without losing zero/negative/null', () => {
    const sessions = new SupplyDemandSessions(() => Date.parse('2026-09-07T04:00:00Z'))
    const session = sessions.create(supplyDemandTestDataset(), query({ pageSize: 1, groupBy: [], sort: [{ field: 'productCode', direction: 'asc' }] }), 'owner')
    const all = selectSupplyDemandExport(session, { queryId: session.id, format: 'xlsx', scope: 'all' })
    const page = selectSupplyDemandExport(session, { queryId: session.id, format: 'xlsx', scope: 'page', cursor: supplyDemandResponse(session).nextCursor })
    const csv = selectSupplyDemandExport(session, { queryId: session.id, format: 'csv', scope: 'all' })
    expect(all.items).toHaveLength(3)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].values.currentInventoryQtyTon).toBe(0)
    expect(csv.items).toHaveLength(9)
    expect(csv.items[3].values['cell:projectedBalanceQtyTon']).toBe(-15)
    expect(csv.items[6].values.currentInventoryQtyTon).toBeNull()
    expect(supplyDemandSafeText('=1+1')).toBe("'=1+1")
    expect(supplyDemandSafeText('   @SUM(A1)')).toBe("'   @SUM(A1)")
  })
})
