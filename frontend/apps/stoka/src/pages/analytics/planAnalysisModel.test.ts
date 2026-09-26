import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildPivot, csvCell, defaultView, filterRows, groupSummaries, loadViews, metricLabels, normalizeResponse, parseView, rangeError, readAnalysisUrl, sortRows, statusLabels, summarize, viewStorageKey, writeAnalysisUrl } from './planAnalysisModel'

import { analysisPayload, analysisRow } from './planAnalysisTestFixtures'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), clear: () => storage.clear() })
})
afterEach(() => { localStorage.clear(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals() })
describe('plan analysis fixed-grain metrics', () => {
  it('uses explicit fulfillment labels and a difference quantity without changing the original-plan basis', () => {
    expect(metricLabels.varianceQtyTon).toBe('差额量')
    expect(statusLabels).toMatchObject({ over_ordered: '超出计划', matched: '正好', under_ordered: '不足计划' })
    expect(summarize([analysisRow({ planQtyTon: 100, orderQtyTon: 100, varianceQtyTon: 0, absoluteErrorQtyTon: 0, status: 'matched' })])).toMatchObject({ planQtyTon: 100, orderQtyTon: 100, varianceQtyTon: 0 })
  })
  it('does not cancel opposite warehouse errors, average percentages, or ignore unplanned orders', () => {
    const rows = normalizeResponse(analysisPayload()).rows
    expect(summarize(rows.slice(0, 2))).toMatchObject({ planQtyTon: 200, orderQtyTon: 200, attainmentRatePct: 100, accuracyRatePct: 50 })
    expect(summarize(rows)).toMatchObject({ planQtyTon: 200, orderQtyTon: 225, absoluteErrorQtyTon: 125, attainmentRatePct: 112.5, accuracyRatePct: 37.5 })
    const unequal = [analysisRow({ planQtyTon: 100, orderQtyTon: 200, absoluteErrorQtyTon: 100 }), analysisRow({ customerId: 'c2', planQtyTon: 900, orderQtyTon: 900, absoluteErrorQtyTon: 0 })]
    expect(summarize(unequal)).toMatchObject({ attainmentRatePct: 110.00000000000001, accuracyRatePct: 90 })
  })
  it('evaluates accuracy only for closed months while retaining current attainment', () => {
    const closed = analysisRow()
    const current = analysisRow({ month: '2026-09', periodStatus: 'in_progress', orderQtyTon: 0, absoluteErrorQtyTon: 100 })
    expect(summarize([closed, current])).toMatchObject({ planQtyTon: 200, orderQtyTon: 150, attainmentRatePct: 75, accuracyRatePct: 50 })
    expect(summarize([current]).accuracyRatePct).toBeNull()
  })
  it('distinguishes empty results, zero denominators and errors beyond 100%', () => {
    expect(summarize([])).toMatchObject({ count: 0, planQtyTon: null, accuracyRatePct: null })
    expect(summarize([analysisRow({ planQtyTon: 0 })]).accuracyRatePct).toBeNull()
    expect(summarize([analysisRow({ absoluteErrorQtyTon: 200 })]).accuracyRatePct).toBe(0)
  })
  it('rejects invalid numeric source values and duplicate atomic rows', () => {
    const payload = analysisPayload(); payload.rows[0].planQtyTon = ''
    expect(() => normalizeResponse(payload)).toThrow()
    payload.rows[0].planQtyTon = '0'
    expect(normalizeResponse(payload).rows[0].planQtyTon).toBe(0)
    payload.rows.push(payload.rows[0]); expect(() => normalizeResponse(payload)).toThrow()
  })
  it('keeps every subtotal and pivot on the same atomic accuracy basis', () => {
    const rows = normalizeResponse(analysisPayload()).rows
    const groups = groupSummaries(rows, ['product'])
    expect([...groups.values()][0].accuracyRatePct).toBe(37.5)
    const pivot = buildPivot(rows, { ...defaultView('2026-09'), groupBy: ['product'], pivotColumn: 'month' })
    expect(summarize(pivot.rows[0].cells.get('2026-08')!).accuracyRatePct).toBe(37.5)
    expect(pivot.columns.map(([key]) => key)).toEqual(['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'])
    expect(summarize(pivot.rows[0].cells.get('2026-09') ?? []).accuracyRatePct).toBeNull()
  })
  it('filters all atoms before aggregating and groups by identity even for identical names', () => {
    const rows = normalizeResponse(analysisPayload()).rows
    const selected = filterRows(rows, { ...defaultView('2026-09'), filters: { warehouse: ['w2'] } })
    expect(summarize(selected)).toMatchObject({ planQtyTon: 100, orderQtyTon: 50, attainmentRatePct: 50 })
    const duplicateNames = [analysisRow(), analysisRow({ customerId: 'c2' })]
    expect(groupSummaries(duplicateNames, ['customer']).size).toBe(2)
    expect(sortRows(duplicateNames, { ...defaultView('2026-09'), groupBy: ['customer'] }).map((row) => row.customerId)).toEqual(['c1', 'c2'])
  })
})
describe('plan analysis personal views', () => {
  it('validates months and limits while preserving unrelated URL state and detail', () => {
    expect(rangeError('2026-13', '2026-09')).not.toBe('')
    expect(rangeError('2026-10', '2026-09')).not.toBe('')
    expect(rangeError('2024-10', '2026-09')).toBe('')
    expect(rangeError('2024-09', '2026-09')).not.toBe('')
    window.history.replaceState(null, '', '/?view=plan_analysis&unrelated=keep&paDetail=test#anchor')
    const state = { ...defaultView('2026-09'), search: '客户甲', groupBy: ['warehouse' as const] }
    writeAnalysisUrl(state, 'warehouses')
    expect(readAnalysisUrl(defaultView('2026-08'))).toMatchObject(state)
    expect(window.location.search).toContain('unrelated=keep')
    expect(window.location.search).toContain('paDetail=test')
    expect(window.location.hash).toBe('#anchor')
  })
  it('saves preferences per user and excludes business results from normalized state', () => {
    const base = defaultView('2026-09')
    const value = parseView({ ...base, groupBy: ['warehouse', 'unknown', 'warehouse'], planQtyTon: 999, numbers: { accuracyRatePct: { op: 'lte', value: '80' } } }, base)
    expect(value.groupBy).toEqual(['warehouse'])
    expect(value).not.toHaveProperty('planQtyTon')
    localStorage.setItem(viewStorageKey('user1'), JSON.stringify([{ id: 'custom', name: '仓库复盘', state: value }]))
    expect(loadViews('user1', base)).toHaveLength(1)
    expect(loadViews('user2', base)).toEqual([])
  })
  it('neutralizes spreadsheet formulas in labels but keeps numeric negative values numeric', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
    expect(csvCell(-12)).toBe('"-12"')
  })
})
