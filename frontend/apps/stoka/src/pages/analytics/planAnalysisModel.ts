import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import type { TableColumnSettingsState } from '../../components/TableSystem'
import { isNumberFilterActive, matchNumberFilter, matchTextQuery, type NumberColumnFilter } from '../../tableColumnFilters'

export const dimensions = ['customer', 'product', 'warehouse', 'month'] as const
export type Dimension = typeof dimensions[number]
export const dimensionLabels: Record<Dimension, string> = { customer: '客户', product: '产品', warehouse: '仓库', month: '月份' }
export const metrics = ['planQtyTon', 'orderQtyTon', 'varianceQtyTon', 'absoluteErrorQtyTon', 'attainmentRatePct', 'accuracyRatePct'] as const
export type Metric = typeof metrics[number]
export const metricLabels: Record<Metric, string> = { planQtyTon: '计划量', orderQtyTon: '订单量', varianceQtyTon: '差额量', absoluteErrorQtyTon: '绝对偏差', attainmentRatePct: '达成率', accuracyRatePct: '准确率' }
export const statusLabels: Record<string, string> = { matched: '正好', under_ordered: '不足计划', over_ordered: '超出计划', no_order: '不足计划（未叫货）', unplanned_order: '计划外订单', empty: '无数量' }

// Transport types are local to Stoka. The backend owns permissions, source identity
// and monthly baseline selection; display-only regrouping cannot change that basis.
export type PlanAnalysisRow = {
  key: string
  month: string
  periodStatus: 'closed' | 'in_progress' | 'future'
  customerId: string
  customerName: string
  productId: string
  productName: string
  productCode?: string
  warehouseId: string
  warehouseName: string
  planQtyTon: number
  orderQtyTon: number
  varianceQtyTon: number
  absoluteErrorQtyTon: number
  attainmentRatePct: number | null
  accuracyRatePct: number | null
  status: string
  baseline: { mode: 'frozen_month_start' | 'latest_plan_fallback'; frozenAt: string | null; warning: string | null }
  planDetails: Array<{ planId: string; splitId: string; planStartDate: string; planEndDate: string; qtyTon: string }>
  orderDetails: Array<{ orderId: string; outboundDate: string; qtyTon: string }>
}
export type PlanAnalysisResponse = { fromMonth: string; toMonth: string; asOfDate: string; rows: PlanAnalysisRow[] }
export type PlanAnalysisPayload = Omit<PlanAnalysisResponse, 'rows'> & { rows: Array<Omit<PlanAnalysisRow, 'key' | 'planQtyTon' | 'orderQtyTon' | 'varianceQtyTon' | 'absoluteErrorQtyTon'> & { planQtyTon: string; orderQtyTon: string; varianceQtyTon: string; absoluteErrorQtyTon: string }> }
export function normalizeResponse(payload: PlanAnalysisPayload): PlanAnalysisResponse {
  if (!Array.isArray(payload.rows) || !isMonth(payload.fromMonth) || !isMonth(payload.toMonth)) throw new Error('Invalid plan analysis response')
  const seen = new Set<string>()
  const rows = payload.rows.map((row) => {
    const values = [row.planQtyTon, row.orderQtyTon, row.varianceQtyTon, row.absoluteErrorQtyTon]
    if (values.some((value) => value === null || value === undefined || String(value).trim() === '' || !Number.isFinite(Number(value)))
      || !isMonth(row.month) || !row.customerId || !row.productId || !row.warehouseId
      || !['closed', 'in_progress', 'future'].includes(row.periodStatus)
      || !row.baseline || !['frozen_month_start', 'latest_plan_fallback'].includes(row.baseline.mode)) throw new Error('Invalid plan analysis row')
    const normalized = { ...row, planQtyTon: Number(row.planQtyTon), orderQtyTon: Number(row.orderQtyTon), varianceQtyTon: Number(row.varianceQtyTon), absoluteErrorQtyTon: Number(row.absoluteErrorQtyTon), key: '' }
    normalized.key = atomKey(normalized)
    if (row.periodStatus !== 'closed') normalized.accuracyRatePct = null
    if (seen.has(normalized.key) || normalized.planQtyTon < 0 || normalized.orderQtyTon < 0 || normalized.absoluteErrorQtyTon < 0) throw new Error('Invalid plan analysis atom')
    seen.add(normalized.key)
    return normalized
  })
  return { ...payload, rows }
}
export type AnalysisTotals = Record<Metric, number | null> & { count: number }
export type ViewState = {
  fromMonth: string
  toMonth: string
  layout: 'table' | 'pivot'
  groupBy: Dimension[]
  pivotColumn: Dimension
  pivotMetric: Metric
  search: string
  filters: Partial<Record<Dimension | 'status' | 'baseline', string[]>>
  numbers: Partial<Record<Metric, NumberColumnFilter>>
  sort: Array<{ field: Dimension | Metric | 'status'; direction: 'asc' | 'desc' }>
  columns: TableColumnSettingsState
  collapsed: string[]
}
export type AnalysisView = { id: string; name: string; state: ViewState }
export const presets: Array<{ id: string; name: string; groupBy: Dimension[]; layout?: 'pivot' }> = [
  { id: 'customers', name: '客户分析', groupBy: ['customer', 'product', 'warehouse'] },
  { id: 'products', name: '产品分析', groupBy: ['product', 'customer', 'warehouse'] },
  { id: 'warehouses', name: '仓库分析', groupBy: ['warehouse', 'product', 'customer'] },
  { id: 'months', name: '月度趋势', groupBy: ['month', 'customer'] },
  { id: 'pivot', name: '月份交叉表', groupBy: ['customer', 'product'], layout: 'pivot' },
]

export function monthOffset(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}
export function defaultView(month: string, preset = presets[0]): ViewState {
  return { fromMonth: monthOffset(month, -5), toMonth: month, layout: preset.layout ?? 'table', groupBy: [...preset.groupBy], pivotColumn: 'month', pivotMetric: 'accuracyRatePct', search: '', filters: {}, numbers: {}, sort: [], columns: {}, collapsed: [] }
}
export function isMonth(value: unknown): value is string { return typeof value === 'string' && /^(?:19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(value) }
export function rangeError(from: string, to: string) {
  if (!isMonth(from) || !isMonth(to)) return '请选择完整的起止月份。'
  if (from > to) return '结束月份不能早于开始月份。'
  if (to >= monthOffset(from, 24)) return '一次最多比较 24 个月，请缩短月份范围。'
  return ''
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function dimension(value: unknown): value is Dimension { return dimensions.includes(value as Dimension) }
function metric(value: unknown): value is Metric { return metrics.includes(value as Metric) }
export function parseView(value: unknown, fallback: ViewState): ViewState {
  if (!record(value)) return fallback
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length < 300).slice(0, 500) : []
  const filters: ViewState['filters'] = {}
  for (const key of [...dimensions, 'status', 'baseline'] as const) {
    const values = record(value.filters) ? strings(value.filters[key]) : []
    if (values.length) filters[key] = values
  }
  const numbers: ViewState['numbers'] = {}
  for (const key of metrics) {
    const item = record(value.numbers) ? value.numbers[key] : null
    if (record(item) && ['eq', 'gte', 'lte', 'between', 'empty'].includes(String(item.op))) {
      numbers[key] = { op: item.op as NumberColumnFilter['op'], value: typeof item.value === 'string' ? item.value.slice(0, 30) : undefined, min: typeof item.min === 'string' ? item.min.slice(0, 30) : undefined, max: typeof item.max === 'string' ? item.max.slice(0, 30) : undefined }
    }
  }
  const columns: TableColumnSettingsState = { order: record(value.columns) ? strings(value.columns.order) : [], columns: {} }
  if (record(value.columns) && record(value.columns.columns)) {
    columns.columns = Object.fromEntries(Object.entries(value.columns.columns).slice(0, 100).flatMap(([key, entry]) => record(entry) ? [[key, { visible: typeof entry.visible === 'boolean' ? entry.visible : undefined, pinned: typeof entry.pinned === 'boolean' ? entry.pinned : undefined, pixelWidth: typeof entry.pixelWidth === 'number' && Number.isFinite(entry.pixelWidth) ? Math.min(800, Math.max(70, entry.pixelWidth)) : undefined }]] : []))
  }
  const sort: ViewState['sort'] = Array.isArray(value.sort) ? value.sort.filter((item): item is ViewState['sort'][number] => record(item) && (dimension(item.field) || metric(item.field) || item.field === 'status') && ['asc', 'desc'].includes(String(item.direction))).slice(0, 10) : []
  return {
    fromMonth: isMonth(value.fromMonth) ? value.fromMonth : fallback.fromMonth,
    toMonth: isMonth(value.toMonth) ? value.toMonth : fallback.toMonth,
    layout: value.layout === 'pivot' ? 'pivot' : 'table',
    groupBy: Array.isArray(value.groupBy) ? [...new Set(value.groupBy.filter(dimension))].slice(0, 4) : fallback.groupBy,
    pivotColumn: dimension(value.pivotColumn) ? value.pivotColumn : 'month',
    pivotMetric: metric(value.pivotMetric) ? value.pivotMetric : 'accuracyRatePct',
    search: typeof value.search === 'string' ? value.search.slice(0, 200) : '',
    filters, numbers, sort, columns, collapsed: strings(value.collapsed),
  }
}
export function readAnalysisUrl(fallback: ViewState) {
  try { return parseView(JSON.parse(new URLSearchParams(window.location.search).get('pa') ?? 'null'), fallback) } catch { return fallback }
}
export function writeAnalysisUrl(state: ViewState, viewId: string) {
  const url = new URL(window.location.href)
  url.searchParams.set('pa', JSON.stringify(state))
  url.searchParams.set('paView', viewId)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}
export function viewStorageKey(userId: string) { return `stoka:plan-analysis:v1:${userId}` }
export function loadViews(userId: string, fallback: ViewState): AnalysisView[] {
  if (isReadOnlyPreviewActive()) return []
  try {
    const value: unknown = JSON.parse(localStorage.getItem(viewStorageKey(userId)) ?? '[]')
    return Array.isArray(value) ? value.filter((item) => record(item) && typeof item.id === 'string' && typeof item.name === 'string' && item.name.trim() && record(item.state)).slice(0, 50).map((item) => ({ id: item.id, name: item.name.slice(0, 40), state: parseView(item.state, fallback) })) : []
  } catch { return [] }
}
export function dimensionKey(row: PlanAnalysisRow, field: Dimension) { return field === 'month' ? row.month : row[`${field}Id`] }
export function dimensionText(row: PlanAnalysisRow, field: Dimension) { return field === 'month' ? row.month : row[`${field}Name`] || '待关联' }
export function atomKey(row: PlanAnalysisRow) { return JSON.stringify([row.month, row.customerId, row.productId, row.warehouseId]) }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) }
export function summarize(rows: readonly PlanAnalysisRow[]): AnalysisTotals {
  if (!rows.length) return { count: 0, planQtyTon: null, orderQtyTon: null, varianceQtyTon: null, absoluteErrorQtyTon: null, attainmentRatePct: null, accuracyRatePct: null }
  // Absolute deviations are accumulated at the immutable atomic grain. Neither
  // grouping nor pivoting recomputes abs(sum(order)-sum(plan)).
  let plan = 0; let order = 0; let error = 0; let evaluatedPlan = 0; let evaluatedError = 0
  const seen = new Set<string>()
  for (const row of rows) {
    const key = atomKey(row)
    if (seen.has(key)) continue
    seen.add(key)
    if (!finite(row.planQtyTon) || !finite(row.orderQtyTon) || !finite(row.absoluteErrorQtyTon)) {
      return { count: rows.length, planQtyTon: null, orderQtyTon: null, varianceQtyTon: null, absoluteErrorQtyTon: null, attainmentRatePct: null, accuracyRatePct: null }
    }
    plan += row.planQtyTon; order += row.orderQtyTon; error += row.absoluteErrorQtyTon
    if (row.periodStatus === 'closed') { evaluatedPlan += row.planQtyTon; evaluatedError += row.absoluteErrorQtyTon }
  }
  return { count: seen.size, planQtyTon: plan, orderQtyTon: order, varianceQtyTon: order - plan, absoluteErrorQtyTon: error, attainmentRatePct: plan > 0 ? order / plan * 100 : null, accuracyRatePct: evaluatedPlan > 0 ? Math.max(0, 1 - evaluatedError / evaluatedPlan) * 100 : null }
}
export function filterRows(rows: PlanAnalysisRow[], state: ViewState) {
  return rows.filter((row) => {
    if (!matchTextQuery(state.search, [row.customerName, row.productName, row.productCode, row.warehouseName, row.month])) return false
    for (const field of dimensions) { if (state.filters[field]?.length && !state.filters[field]!.includes(dimensionKey(row, field))) return false }
    if (state.filters.status?.length && !state.filters.status.includes(row.status)) return false
    if (state.filters.baseline?.length && !state.filters.baseline.includes(row.baseline.mode)) return false
    return metrics.every((key) => matchNumberFilter(row[key], state.numbers[key]))
  })
}
export function sortRows(rows: PlanAnalysisRow[], state: ViewState) {
  const sort = [...state.groupBy.map((field) => ({ field, direction: state.sort.find((entry) => entry.field === field)?.direction ?? 'asc' as const })), ...state.sort.filter((entry) => !state.groupBy.includes(entry.field as Dimension))]
  return [...rows].sort((a, b) => {
    for (const entry of sort) {
      const x = dimension(entry.field) ? dimensionText(a, entry.field) : a[entry.field]
      const y = dimension(entry.field) ? dimensionText(b, entry.field) : b[entry.field]
      if (x === null || y === null) { if (x !== y) return x === null ? 1 : -1; continue }
      const result = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-CN', { numeric: true })
      if (result) return entry.direction === 'asc' ? result : -result
      // Equal names never merge distinct business identities or interleave groups.
      if (dimension(entry.field)) { const keyResult = dimensionKey(a, entry.field).localeCompare(dimensionKey(b, entry.field)); if (keyResult) return keyResult }
    }
    return atomKey(a).localeCompare(atomKey(b))
  })
}
export function groupKey(row: PlanAnalysisRow, fields: Dimension[]) { return JSON.stringify(fields.map((field) => [field, dimensionKey(row, field)])) }
export function groupSummaries(rows: PlanAnalysisRow[], fields: Dimension[]) {
  const buckets = new Map<string, PlanAnalysisRow[]>()
  for (const row of rows) for (let i = 1; i <= fields.length; i++) { const key = groupKey(row, fields.slice(0, i)); const bucket = buckets.get(key) ?? []; bucket.push(row); buckets.set(key, bucket) }
  return new Map([...buckets].map(([key, bucket]) => [key, summarize(bucket)]))
}
export function buildPivot(rows: PlanAnalysisRow[], state: ViewState) {
  const rowFields = state.groupBy.filter((field) => field !== state.pivotColumn)
  const fields = rowFields.length ? rowFields : [dimensions.find((field) => field !== state.pivotColumn)!]
  const buckets = new Map<string, { key: string; row: PlanAnalysisRow; atoms: PlanAnalysisRow[]; cells: Map<string, PlanAnalysisRow[]> }>()
  const columns = new Map<string, string>()
  for (const row of rows) {
    const key = groupKey(row, fields)
    const column = dimensionKey(row, state.pivotColumn)
    const bucket = buckets.get(key) ?? { key, row, atoms: [] as PlanAnalysisRow[], cells: new Map<string, PlanAnalysisRow[]>() }
    bucket.atoms.push(row)
    const cell = bucket.cells.get(column) ?? []; cell.push(row); bucket.cells.set(column, cell)
    buckets.set(key, bucket); columns.set(column, dimensionText(row, state.pivotColumn))
  }
  if (state.pivotColumn === 'month' && !rangeError(state.fromMonth, state.toMonth)) {
    for (let month = state.fromMonth; month <= state.toMonth; month = monthOffset(month, 1)) columns.set(month, month)
  }
  return { fields, columns: [...columns].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN', { numeric: true })), rows: [...buckets.values()] }
}
export function filterCount(state: ViewState) { return Number(Boolean(state.search.trim())) + Object.values(state.filters).filter((entry) => entry.length).length + Object.values(state.numbers).filter(isNumberFilterActive).length }
export function numberText(value: number | null | undefined, percent = false) { return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${value.toLocaleString('zh-CN', { maximumFractionDigits: percent ? 1 : 3 })}${percent ? '%' : ''}` }
export function csvCell(value: unknown) {
  const raw = value === null || value === undefined ? '' : String(value)
  const safe = typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replace(/"/g, '""')}"`
}
