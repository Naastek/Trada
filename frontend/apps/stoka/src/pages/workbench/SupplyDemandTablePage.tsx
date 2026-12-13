import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { planViewHeaders } from '../../planViewContext'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Download, ExternalLink, Filter, RefreshCw, Save, X } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { apiUrl, requestErrorMessage, requestErrorStatus, requestJson, SESSION_EXPIRED_EVENT, STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import {
  readActiveStokaAuthUserId,
  readCachedStokaEndpoint,
  writeCachedStokaEndpoint,
} from '../../sessionDataCache'
import {
  Button,
  ChoiceSelectField,
  DataTable,
  DataSyncStatus,
  Field,
  Modal,
  ModalActions,
  Page,
  PageActions,
  Panel,
  SegmentedControl,
  Stack,
  SwitchField,
  TableControlSummary,
  TableFilterDateRange,
  TableFilterNumber,
  TableFilterSelect,
  type DataTableColumn,
  type TableColumnSettingsState,
  type TableFilterChip,
} from '../../components/Primitives'
import type { TableViewConfig, TableViewPresetInput } from '@trada/ui/table'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { activeWarehouses, alertTypeLabel, displayDate, planningCustomers, planningProducts, statusLabels, tonWithUnit } from '../../utils/format'
import type { AppData, User } from '../../types'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort } from '../../tableControls'
import { readInspectionContext, writeInspectionContext } from '../../inspectionContext'
import './SupplyDemandTablePage.css'

type TableScalar = string | number | boolean | null
type TableValue = TableScalar | string[]
type SupplyDemandMode = 'horizon' | 'day' | 'week' | 'month' | 'custom'
type SupplyDemandLayout = 'wide' | 'long'
type SupplyDemandFilter = { kind: 'rule'; field: string; op: 'eq' | 'neq' | 'contains' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'empty' | 'not_empty'; value?: TableScalar | TableScalar[] } | { kind: 'group'; logic: 'and' | 'or'; children: SupplyDemandFilter[] }
type SupplyDemandSort = { field: string; direction: 'asc' | 'desc' }
type SupplyDemandPeriod = { key: string; label: string; start: string; end: string }
type SupplyDemandField = { key: string; label: string; kind: 'text' | 'number' | 'date' | 'enum' | 'boolean'; group: string; periodKey?: string; unit?: string; options?: Array<{ value: string; label: string }>; identity?: boolean; additive?: boolean }
type SupplyDemandItem = { key: string; rowKey: string; periodKey: string | null; values: Record<string, TableValue>; groupPath: string[] }
type SupplyDemandSummary = { comboCount: number; recordCount: number; riskComboCount: number; stockoutComboCount: number; openAlertCount: number; undatedAlertCount: number; earliestStockoutDate: string | null; lowestBalanceQtyTon: number | null; totals: Record<string, number | null> }
type SupplyDemandGroup = { key: string; parentKey: string | null; depth: number; field: string; label: string; path: string[]; summary: SupplyDemandSummary }
type SupplyDemandQuery = { planModel: PlanModel; from: string; to: string; mode: SupplyDemandMode; horizonEnds: number[]; customEnds: string[]; layout: SupplyDemandLayout; customerIds: string[]; productIds: string[]; warehouseIds: string[]; includeEmpty: boolean; filter: SupplyDemandFilter | null; periodFilter: { quantifier: 'any' | 'all' | 'specific'; periodKey?: string; samePeriod: boolean; filter: SupplyDemandFilter } | null; sort: SupplyDemandSort[]; groupBy: string[]; groupSort: SupplyDemandSort[]; pageSize: number; queryId?: string; cursor?: string }
type SupplyDemandResponse = { isPersonalView?: boolean; readOnly?: boolean; queryId: string; expiresAt: string; businessDate: string; readAt: string; planModel: string; calculationFreshness: { status: 'stale' | 'current' | 'missing'; message: string | null }; calculationRunId: string | null; calculatedAt: string | null; query: SupplyDemandQuery; periods: SupplyDemandPeriod[]; fields: SupplyDemandField[]; items: SupplyDemandItem[]; groups: SupplyDemandGroup[]; summary: SupplyDemandSummary; totalRecords: number; page: number; pageCount: number; nextCursor: string | null; previousCursor: string | null }
type DetailRow = Record<string, TableValue> & { cells?: Record<string, Record<string, TableValue>> }
type SupplyDemandSource = { id: string; kind: string; label: string; date: string | null; qtyTon: number | null; customerName?: string | null; facts: Array<{ label: string; value: TableScalar }> }
type DetailResponse = { row: DetailRow; period: SupplyDemandPeriod | null; alerts: Array<{ id: string; type: string; riskLevel: string | null; status: string; affectedDate: string | null; reason: string; suggestedAction: string; qtyTon: number | null }>; sources: SupplyDemandSource[]; openingSources?: SupplyDemandSource[]; context: { warehouseId: string; productId: string; from: string; to: string } }
type ViewState = Pick<SupplyDemandQuery, 'from' | 'to' | 'mode' | 'horizonEnds' | 'customEnds' | 'layout' | 'customerIds' | 'productIds' | 'warehouseIds' | 'includeEmpty' | 'filter' | 'periodFilter' | 'sort' | 'groupBy' | 'groupSort'>
type View = { columnDefaults?: 'focused' | 'all'; id: string; name: string; isDefault?: boolean; state: ViewState; columnSettings: TableColumnSettingsState; relativeRange?: { fromOffset: number; toOffset: number } }
type TableRecord = Record<string, unknown> & { __item: SupplyDemandItem }

const pageSize = 100
const defaultSort: SupplyDemandSort[] = [
  { field: 'earliestStockoutDate', direction: 'asc' },
  { field: 'nearestRiskLevel', direction: 'asc' },
  { field: 'lowestProjectedBalanceQtyTon', direction: 'asc' },
]
const groupSortOptions = [
  { value: 'label', label: '分组名称' }, { value: 'comboCount', label: '组合数' }, { value: 'recordCount', label: '记录数' },
  { value: 'riskComboCount', label: '风险组合数' }, { value: 'stockoutComboCount', label: '预计断货组合数' },
  { value: 'earliestStockoutDate', label: '最早预计断货日' }, { value: 'openAlertCount', label: '未处理预警数' }, { value: 'lowestBalanceQtyTon', label: '最低库存' },
]
const groupSortFields = new Set(groupSortOptions.map((option) => option.value))
const groupFields = new Set(['warehouseName', 'productName', 'productFamily', 'specification', 'periodLabel'])
const searchFields = ['productCode', 'productName', 'warehouseCode', 'warehouseName', 'productFamily', 'specification']

function today() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }) }
function addDays(date: string, amount: number) { const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + amount); return value.toISOString().slice(0, 10) }
function dateOnly(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value }
function canonicalCustomEnds(from: string, to: string, ends: readonly string[]) {
  if (!dateOnly(from) || !dateOnly(to) || from > to) return []
  return [...new Set([...ends.filter((end) => dateOnly(end) && end >= from && end <= to), to])].sort()
}
function displayUnit(unit?: string) {
  return ['t', 'ton', 'tons', 'tonne', 'tonnes'].includes(unit?.trim().toLowerCase() ?? '') ? '吨' : unit
}
function numberText(value: unknown, unit?: string) { if (value === null || value === undefined || value === '') return '—'; const numeric = Number(value); return Number.isFinite(numeric) ? `${numeric.toLocaleString('zh-CN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}` : String(value) }
const supplyDemandStatusLabels: Record<string, string> = { covered: '可覆盖', warning: '需关注', risk: '有风险', critical: '预计断货', missing: '资料不全', none: '无需求', dated: '历史实盘已推演', posted: '已登记', not_started: '未开始', in_progress: '进行中' }
function valueLabel(value: string, field: SupplyDemandField) { return field.options?.find((option) => option.value === value)?.label ?? (field.key.includes('alertType') ? alertTypeLabel(value) : supplyDemandStatusLabels[value] ?? statusLabels[value] ?? value) }
function valueText(value: TableValue, field: SupplyDemandField) {
  if (field.key === 'unit' && typeof value === 'string') return displayUnit(value) || '—'
  if (Array.isArray(value)) return value.map((entry) => valueLabel(entry, field)).join('、') || '—'
  if (field.kind === 'number') {
    const numeric = Number(value)
    const hasNumericValue = typeof value === 'number' && Number.isFinite(value)
    const formatted = numberText(value, displayUnit(field.unit))
    if ((field.key === 'currentRunwayDays' || field.key === 'currentProjectedRunwayDays') && hasNumericValue) return numeric <= 0 ? `${formatted}（已无法覆盖）` : `${formatted}（预计可覆盖）`
    if (field.key.includes('Balance') && hasNumericValue && numeric < 0) return `${formatted}（库存为负）`
    return formatted
  }
  if (field.key === 'inventoryUpdatedAt' && typeof value === 'string') {
    const timestamp = new Date(value)
    return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  }
  if (field.kind === 'date' && typeof value === 'string') return displayDate(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return value === null || value === '' ? '—' : field.kind === 'enum' ? valueLabel(String(value), field) : String(value)
}
function safeJson<T>(value: string | null, fallback: T): T { try { return value ? JSON.parse(value) as T : fallback } catch { return fallback } }
function storageKey(user?: User) { return `stoka:supply-demand-table:${user?.id ?? 'anonymous'}` }
function localStorageOrNull() { if (isReadOnlyPreviewActive()) return null; return (globalThis as { localStorage?: Storage }).localStorage ?? null }
function isViewState(value: unknown): value is ViewState {
  if (!isRecord(value)) return false
  return dateOnly(value.from) && dateOnly(value.to) && ['horizon', 'day', 'week', 'month', 'custom'].includes(String(value.mode))
    && ['wide', 'long'].includes(String(value.layout)) && Array.isArray(value.horizonEnds) && value.horizonEnds.length === 3
    && value.horizonEnds.every((end) => Number.isInteger(end) && Number(end) >= 1 && Number(end) <= 365)
    && Array.isArray(value.customEnds) && value.customEnds.every(dateOnly) && Array.isArray(value.customerIds) && value.customerIds.every((id) => typeof id === 'string')
    && Array.isArray(value.productIds) && value.productIds.every((id) => typeof id === 'string') && Array.isArray(value.warehouseIds) && value.warehouseIds.every((id) => typeof id === 'string')
    && typeof value.includeEmpty === 'boolean' && (value.filter === null || validFilter(value.filter))
    && (value.periodFilter === null || (isRecord(value.periodFilter) && validFilter(value.periodFilter.filter)))
    && Array.isArray(value.sort) && Array.isArray(value.groupBy) && Array.isArray(value.groupSort)
}
function loadViews(user?: User) {
  try {
    const raw = safeJson<unknown>(localStorageOrNull()?.getItem(storageKey(user)) ?? null, [])
    if (!Array.isArray(raw)) return []
    return raw.filter((value): value is View => isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 40 && isViewState(value.state) && isRecord(value.columnSettings)
      && (value.relativeRange === undefined || (isRecord(value.relativeRange) && Number.isInteger(value.relativeRange.fromOffset) && Number.isInteger(value.relativeRange.toOffset) && Number(value.relativeRange.fromOffset) >= 0 && Number(value.relativeRange.fromOffset) <= 365 && Number(value.relativeRange.toOffset) >= 0 && Number(value.relativeRange.toOffset) <= 365)))
      .slice(0, 50)
  } catch { return [] }
}
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function validFilter(value: unknown, depth = 0): value is SupplyDemandFilter {
  if (!isRecord(value) || depth > 2) return false
  if (value.kind === 'rule') {
    const scalar = (item: unknown) => item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)) || (typeof item === 'string' && item.length <= 500)
    const validValue = value.value === undefined || scalar(value.value) || (Array.isArray(value.value) && value.value.length <= 500 && value.value.every(scalar))
    return typeof value.field === 'string' && value.field.length <= 150 && ['eq', 'neq', 'contains', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty'].includes(String(value.op)) && validValue
  }
  return value.kind === 'group' && (value.logic === 'and' || value.logic === 'or') && Array.isArray(value.children) && value.children.every((child) => validFilter(child, depth + 1))
}
function queryFromUrl(base: SupplyDemandQuery): SupplyDemandQuery {
  const params = new URLSearchParams(window.location.search)
  const encoded = params.get('sdt')
  if (!encoded) return base
  const parsed = safeJson<unknown>(encoded, {})
  if (!isRecord(parsed)) return base
  const mode = ['horizon', 'day', 'week', 'month', 'custom'].includes(String(parsed.mode)) ? parsed.mode as SupplyDemandMode : base.mode
  const layout = parsed.layout === 'long' || parsed.layout === 'wide' ? parsed.layout : base.layout
  const ids = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length <= 128).slice(0, 500) : []
  const ends = Array.isArray(parsed.horizonEnds) && parsed.horizonEnds.length === 3 && parsed.horizonEnds.every((end) => Number.isInteger(end) && Number(end) >= 1 && Number(end) <= 365) ? parsed.horizonEnds as number[] : base.horizonEnds
  const from = dateOnly(parsed.from) ? parsed.from : base.from
  const to = dateOnly(parsed.to) ? parsed.to : base.to
  const customEnds = Array.isArray(parsed.customEnds) ? parsed.customEnds.filter(dateOnly).slice(0, 365) : []
  const invalidCustomEnds = mode === 'custom' && (!customEnds.length || customEnds.at(-1) !== to || customEnds.some((end, index) => end <= (index ? customEnds[index - 1] : addDays(from, -1))))
  if (!rangeValid(from, to) || (mode === 'horizon' && to !== addDays(from, ends[2] - 1)) || invalidCustomEnds) return base
  return { ...base, from, to, mode, layout, horizonEnds: ends, customEnds, customerIds: ids(parsed.customerIds), productIds: ids(parsed.productIds), warehouseIds: ids(parsed.warehouseIds), includeEmpty: parsed.includeEmpty === true, filter: validFilter(parsed.filter) ? parsed.filter : null, periodFilter: isRecord(parsed.periodFilter) && validFilter(parsed.periodFilter.filter) && ['any', 'all', 'specific'].includes(String(parsed.periodFilter.quantifier)) ? { quantifier: parsed.periodFilter.quantifier as 'any' | 'all' | 'specific', periodKey: typeof parsed.periodFilter.periodKey === 'string' ? parsed.periodFilter.periodKey : undefined, samePeriod: parsed.periodFilter.samePeriod !== false, filter: parsed.periodFilter.filter } : null, sort: Array.isArray(parsed.sort) ? parsed.sort.filter((item): item is SupplyDemandSort => isRecord(item) && typeof item.field === 'string' && (item.direction === 'asc' || item.direction === 'desc')).slice(0, 12) : base.sort, groupBy: ids(parsed.groupBy).filter((field) => groupFields.has(field) && (layout === 'long' || field !== 'periodLabel')).slice(0, 3), groupSort: Array.isArray(parsed.groupSort) ? parsed.groupSort.filter((item): item is SupplyDemandSort => isRecord(item) && typeof item.field === 'string' && groupSortFields.has(item.field) && (item.direction === 'asc' || item.direction === 'desc')).slice(0, 12) : [], queryId: undefined, cursor: undefined, pageSize }
}
function hasValidSdtUrl(base: SupplyDemandQuery) {
  return queryFromUrl(base) !== base
}
function writeUrl(query: SupplyDemandQuery) {
  const url = new URL(window.location.href)
  const serializable = { ...query, queryId: undefined, cursor: undefined, pageSize: undefined }
  url.searchParams.set('sdt', JSON.stringify(serializable))
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}
function rangeValid(from: string, to: string) { return dateOnly(from) && dateOnly(to) && from >= today() && from <= to && to <= addDays(today(), 364) }
function appendFilter(existing: SupplyDemandFilter | null, next: SupplyDemandFilter, logic: 'and' | 'or') {
  if (!existing) return next
  if (existing.kind === 'group' && existing.logic === logic) return { ...existing, children: [...existing.children, next] } satisfies SupplyDemandFilter
  return { kind: 'group', logic, children: [existing, next] } satisfies SupplyDemandFilter
}
function rawMetric(field: SupplyDemandField | string) {
  const key = typeof field === 'string' ? field : field.key
  return key.startsWith('period:') ? key.slice(key.lastIndexOf(':') + 1) : key.startsWith('cell:') ? key.slice(5) : key
}
function stripField(filter: SupplyDemandFilter | null, field: string): SupplyDemandFilter | null {
  if (!filter) return null
  if (filter.kind === 'rule') return filter.field === field ? null : filter
  const children = filter.children.map((child) => stripField(child, field)).filter((child): child is SupplyDemandFilter => Boolean(child))
  if (!children.length) return null
  return children.length === 1 ? children[0] : { ...filter, children }
}
function ruleLabel(rule: Extract<SupplyDemandFilter, { kind: 'rule' }>, fields: SupplyDemandField[]) {
  const field = fields.find((candidate) => candidate.key === rule.field)
  const label = field?.label ?? rule.field
  const op = ({ eq: '等于', neq: '不等于', contains: '包含', in: '属于', not_in: '不属于', gt: '大于', gte: '不少于', lt: '小于', lte: '不多于', between: '介于', empty: '为空', not_empty: '不为空' } as Record<string, string>)[rule.op] ?? rule.op
  const value = rule.value === undefined ? '' : Array.isArray(rule.value) ? rule.value.join(' 至 ') : String(rule.value)
  return `${label} ${op}${value ? ` ${value}` : ''}`
}
function flattenRules(filter: SupplyDemandFilter | null): Array<Extract<SupplyDemandFilter, { kind: 'rule' }>> {
  if (!filter) return []
  return filter.kind === 'rule' ? [filter] : filter.children.flatMap(flattenRules)
}
function removeRule(filter: SupplyDemandFilter | null, target: Extract<SupplyDemandFilter, { kind: 'rule' }>): SupplyDemandFilter | null {
  if (!filter) return null
  if (filter.kind === 'rule') return JSON.stringify(filter) === JSON.stringify(target) ? null : filter
  const children = filter.children.map((child) => removeRule(child, target)).filter((child): child is SupplyDemandFilter => Boolean(child))
  if (!children.length) return null
  return children.length === 1 ? children[0] : { ...filter, children }
}
function isSearchFilter(filter: SupplyDemandFilter | null): boolean {
  return Boolean(filter && filter.kind === 'group' && filter.logic === 'or' && filter.children.length === searchFields.length
    && filter.children.every((child, index) => child.kind === 'rule' && child.field === searchFields[index] && child.op === 'contains'))
}
function removeSearchFilter(filter: SupplyDemandFilter | null): SupplyDemandFilter | null {
  if (!filter) return null
  if (filter.kind === 'group' && isSearchFilter(filter)) return null
  if (filter.kind === 'rule') return filter
  const children = filter.children.map(removeSearchFilter).filter((child): child is SupplyDemandFilter => Boolean(child))
  if (!children.length) return null
  return children.length === 1 ? children[0] : { ...filter, children }
}
function buildSearchFilter(value: string): SupplyDemandFilter | null {
  const term = value.trim()
  return term ? { kind: 'group', logic: 'or', children: searchFields.map((field) => ({ kind: 'rule', field, op: 'contains', value: term })) } : null
}
function isLayoutSpecificField(field: string, layout: SupplyDemandLayout) {
  return layout === 'wide' ? field === 'periodLabel' || field.startsWith('cell:') : field.startsWith('period:')
}
function removeIncompatibleRules(filter: SupplyDemandFilter | null, layout: SupplyDemandLayout): SupplyDemandFilter | null {
  if (!filter) return null
  if (filter.kind === 'rule') return isLayoutSpecificField(filter.field, layout) ? null : filter
  const children = filter.children.map((child) => removeIncompatibleRules(child, layout)).filter((child): child is SupplyDemandFilter => Boolean(child))
  if (!children.length) return null
  return children.length === 1 ? children[0] : { ...filter, children }
}
function hasIncompatibleRules(filter: SupplyDemandFilter | null, layout: SupplyDemandLayout): boolean {
  if (!filter) return false
  return filter.kind === 'rule' ? isLayoutSpecificField(filter.field, layout) : filter.children.some((child) => hasIncompatibleRules(child, layout))
}
function materializeViewState(view: View): ViewState {
  if (!view.relativeRange) return view.state
  const relativeRange = view.relativeRange
  const from = addDays(today(), relativeRange.fromOffset)
  return { ...view.state, from, to: addDays(today(), relativeRange.toOffset), customEnds: view.state.mode === 'custom'
    ? view.state.customEnds.map((end) => addDays(today(), Math.max(0, Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${view.state.from}T00:00:00Z`).getTime()) / 86_400_000) + relativeRange.fromOffset))) : view.state.customEnds }
}
function ruleForField(filter: SupplyDemandFilter | null, field: string): Extract<SupplyDemandFilter, { kind: 'rule' }> | null {
  if (!filter) return null
  if (filter.kind === 'rule') return filter.field === field ? filter : null
  for (const child of filter.children) { const found = ruleForField(child, field); if (found) return found }
  return null
}
function sourceKindLabel(kind: string) { return ({ inventory: '库存事实', order: '订单需求', plan: '计划需求', inbound: '预计入仓' } as Record<string, string>)[kind] ?? kind }
function sourceFactText(fact: SupplyDemandSource['facts'][number]) {
  if (fact.value === null) return '—'
  if (fact.label === '订单状态' || fact.label === '生命周期') return supplyDemandStatusLabels[String(fact.value)] ?? statusLabels[String(fact.value)] ?? String(fact.value)
  return String(fact.value)
}
function SupplyDemandSourceList({ sources }: { sources: SupplyDemandSource[] }) {
  return <ul>{sources.map((source) => <li key={source.id}><strong>{source.label}</strong>，{sourceKindLabel(source.kind)}，{source.date ? displayDate(source.date) : '日期待确认'}，{source.qtyTon === null ? '数量未知' : tonWithUnit(source.qtyTon)}{source.customerName ? `，${source.customerName}` : ''}{source.facts.length ? <dl>{source.facts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{sourceFactText(fact)}</dd></div>)}</dl> : null}</li>)}</ul>
}
function groupSummaryText(summary: SupplyDemandSummary, pageCount: number) {
  return `全组 ${summary.comboCount} 组合 / ${summary.recordCount} 记录，本页 ${pageCount} 条，风险 ${summary.riskComboCount}，断货 ${summary.stockoutComboCount}，未处理预警 ${summary.openAlertCount}，最早断货 ${summary.earliestStockoutDate ? displayDate(summary.earliestStockoutDate) : '—'}`
}
const detailMetricKeys = ['openingBalanceQtyTon', 'customerOrderQtyTon', 'uncoveredPlannedQtyTon', 'projectedDemandQtyTon', 'inboundQtyTon', 'projectedBalanceQtyTon', 'intraPeriodLowestBalanceQtyTon', 'intraPeriodStockoutDate', 'intraPeriodStockoutGapQtyTon', 'status']

function SupplyDemandDetailProcess({ detail, fields, periods, selectedPeriodKey }: { detail: DetailResponse; fields: SupplyDemandField[]; periods: SupplyDemandPeriod[]; selectedPeriodKey?: string }) {
  const visiblePeriods = selectedPeriodKey ? periods.filter((period) => period.key === selectedPeriodKey) : periods
  const fieldFor = (key: string) => fields.find((field) => field.key === key || rawMetric(field) === key)
  const currentFacts = ['currentInventoryQtyTon', 'projectedCurrentInventoryQtyTon', 'currentRunwayDays', 'currentProjectedRunwayDays', 'inventoryEffectiveDate', 'projectionStartDate', 'replayedUntil', 'forecastUnavailableReason', 'dataStatus', 'balanceDate', 'balanceDateTo', 'inventoryUpdatedAt']
  return <>
    <Panel title="库存事实与资料状态"><dl className="supply-demand-detail-grid">{currentFacts.map((key) => {
      const field = fieldFor(key)
      return <div key={key}><dt>{field?.label ?? key}</dt><dd>{field ? valueText(detail.row[key] ?? null, field) : '—'}</dd></div>
    })}</dl>{detail.row.forecastUnavailableReason ? <p className="supply-demand-risk-note">推演库存暂不可用：{String(detail.row.forecastUnavailableReason)}</p> : null}{detail.row.dataStatus && detail.row.dataStatus !== 'complete' ? <p className="supply-demand-risk-note">库存资料状态为“{valueText(detail.row.dataStatus, fieldFor('dataStatus') ?? { key: 'dataStatus', label: '库存资料状态', kind: 'enum', group: '观察范围' })}”；预测按业务事件逐日推演，不代表重新盘点。</p> : null}</Panel>
    <Panel title="供需过程"><div className="supply-demand-detail-periods">{visiblePeriods.map((period) => {
      const cell = detail.row.cells?.[period.key]
      return <section key={period.key}><h4>{period.label}，{displayDate(period.start)} 至 {displayDate(period.end)}</h4><dl className="supply-demand-detail-grid">{detailMetricKeys.map((key) => {
        const field = fieldFor(key)
        return <div key={key}><dt>{field?.label ?? key}</dt><dd className={key.includes('Balance') && typeof cell?.[key] === 'number' && Number(cell[key]) < 0 ? 'supply-demand-negative-value' : undefined}>{field ? valueText(cell?.[key] ?? null, field) : '—'}</dd></div>
      })}</dl>{cell?.isInventoryBaseline === true ? <p className="supply-demand-risk-note">本期含日终实盘，盘点当日期初未知，盘点日及之前不重复计入需求/到货；预测从次日起。</p> : null}</section>
    })}</div></Panel>
  </>
}

export type SupplyDemandContext = { warehouseId?: string | null; productId?: string | null; from?: string; to?: string; rowKey?: string; periodKey?: string }

export function SupplyDemandTablePage({ data, user, embedded = false, planModel = DEFAULT_PLAN_MODEL, onOpenShortage, onOpenTrend, onSyncStatusChange, canOpenShortage = true, canOpenTrend = true }: {
  onSyncStatusChange?: (status: ReactNode | null) => void
  data: AppData; user?: User; embedded?: boolean; planModel?: PlanModel; onOpenShortage: (context: SupplyDemandContext) => void; onOpenTrend: (context: SupplyDemandContext) => void; canOpenShortage?: boolean; canOpenTrend?: boolean
}) {
  const initial = useMemo<SupplyDemandQuery>(() => {
    const base = { planModel, from: today(), to: addDays(today(), 89), mode: 'horizon' as const, horizonEnds: [7, 30, 90], customEnds: [], layout: 'wide' as const, customerIds: user?.defaultCustomerIds ?? [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: defaultSort, groupBy: [], groupSort: [], pageSize }
    const encoded = new URLSearchParams(window.location.search).get('sdt')
    if (isRecord(safeJson<unknown>(encoded, null))) return queryFromUrl(base)
    const context = readInspectionContext(window.location.search, { customerIds: data.customers.map((customer) => customer.id), productIds: data.products.map((product) => product.id), warehouseIds: data.warehouses.map((warehouse) => warehouse.id) })
    const contextual: SupplyDemandQuery = { ...base, from: context.from ?? base.from, to: context.to ?? base.to, mode: context.grain === 'day' ? 'day' : context.grain === 'week' ? 'week' : base.mode, productIds: context.productIds ?? base.productIds, warehouseIds: context.warehouseIds ?? base.warehouseIds, customerIds: context.customerIds ?? base.customerIds }
    const defaultView = loadViews(user).find((view) => view.isDefault)
    return defaultView ? { ...contextual, ...materializeViewState(defaultView), queryId: undefined, cursor: undefined, pageSize } : contextual
  }, [data.customers, data.products, data.warehouses, planModel, user])
  const entryHasValidUrl = useRef(hasValidSdtUrl(initial))
  const initialUserId = useRef(user?.id)
  const [query, setQuery] = useState(initial)
  const [responseData, setResponse] = useState<SupplyDemandResponse | null>(null)
  const [loadedDisplayKey, setLoadedDisplayKey] = useState('')
  const [loadedMetadataKey, setLoadedMetadataKey] = useState('')
  const metadataKey = JSON.stringify([query.from, query.to, query.mode, query.layout, query.horizonEnds, query.customEnds, planModel, user?.id])
  const metadata = loadedMetadataKey === metadataKey ? responseData : null
  const displayKey = JSON.stringify({ ...query, queryId: undefined, planModel, userId: user?.id })
  const response = loadedDisplayKey === displayKey ? responseData : null
  const alertFreshnessStatus = response?.isPersonalView ? 'current' : response?.calculationFreshness.status
  const [loading, setLoading] = useState(true)
  const [readStatus, setReadStatus] = useState<{ key: string; error: string; at: Date | null }>({ key: '', error: '', at: null })
  const error = readStatus.key === displayKey ? readStatus.error : ''
  const lastSyncedAt = readStatus.key === displayKey ? readStatus.at : null
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [ruleField, setRuleField] = useState('')
  const [ruleOperator, setRuleOperator] = useState<Extract<SupplyDemandFilter, { kind: 'rule' }>['op']>('contains')
  const [ruleValue, setRuleValue] = useState('')
  const [ruleLogic, setRuleLogic] = useState<'and' | 'or'>('and')
  const [ruleSecondValue, setRuleSecondValue] = useState('')
  const [periodRuleField, setPeriodRuleField] = useState('')
  const [periodRuleOperator, setPeriodRuleOperator] = useState<Extract<SupplyDemandFilter, { kind: 'rule' }>['op']>('lt')
  const [periodRuleValue, setPeriodRuleValue] = useState('')
  const [periodRuleSecondValue, setPeriodRuleSecondValue] = useState('')
  const [detail, setDetail] = useState<{ item: SupplyDemandItem; snapshotId: string; data: DetailResponse | null; loading: boolean; error: string } | null>(null)
  const [viewDialog, setViewDialog] = useState(false)
  const [exportDialog, setExportDialog] = useState(false)
  const [viewConfig, setViewConfig] = useState<TableViewConfig | null>(null)
  const [viewName, setViewName] = useState('')
  const [renamingViewId, setRenamingViewId] = useState<string | null>(null)
  const [saveRelativeRange, setSaveRelativeRange] = useState(false)
  const [views, setViews] = useState<View[]>(() => loadViews(user))
  const [columnDefaults, setColumnDefaults] = useState<'focused' | 'all'>('focused')
  const [columnLayoutVersion] = useState(0)
  const [sortExpanded, setSortExpanded] = useState(false)
  const [columnSettings, setColumnSettings] = useState<TableColumnSettingsState>({})
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(() => new Set())
  const [exportState, setExportState] = useState<{ active: boolean; received: number; error: string; controller: AbortController | null }>({ active: false, received: 0, error: '', controller: null })
  const [exportAllFields, setExportAllFields] = useState(false)
  const requestVersion = useRef(0)
  const activeRequest = useRef<AbortController | null>(null)
  const activeDetailRequest = useRef<AbortController | null>(null)
  const activeSnapshotId = useRef<string | null>(null)
  const lastLoadKey = useRef('')
  const [reloadNonce, setReloadNonce] = useState(0)
  const [compatibilityNotice, setCompatibilityNotice] = useState('')

  const closeDetail = useCallback(() => {
    activeDetailRequest.current?.abort()
    activeDetailRequest.current = null
    setDetail(null)
  }, [])
  const updateQuery = useCallback((patch: Partial<SupplyDemandQuery>, refreshDataset = false) => {
    if (refreshDataset) closeDetail()
    setQuery((current) => ({ ...current, ...patch, queryId: refreshDataset ? undefined : current.queryId, cursor: patch.cursor }))
  }, [closeDetail])
  useEffect(() => { writeUrl(query) }, [query])
  useEffect(() => { writeInspectionContext({ from: query.from, to: query.to, grain: query.mode === 'day' ? 'day' : 'week', productIds: query.productIds, warehouseIds: query.warehouseIds, customerIds: query.customerIds }) }, [query.customerIds, query.from, query.mode, query.productIds, query.to, query.warehouseIds])
  useEffect(() => { try { localStorageOrNull()?.setItem(storageKey(user), JSON.stringify(views)) } catch { /* Preferences remain in-memory when browser storage is unavailable. */ } }, [user, views])
  useEffect(() => {
    const onChanged = () => { updateQuery({}, true); setReloadNonce((value) => value + 1) }
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(STOKA_DATA_CHANGED_EVENT, onChanged)
  }, [updateQuery])
  useEffect(() => {
    const onPopState = () => { closeDetail(); setQuery(queryFromUrl({ ...initial, customerIds: initial.customerIds.filter((id) => data.customers.some((customer) => customer.id === id)) })) }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [closeDetail, data.customers, initial])
  useEffect(() => {
    // A user/account change must never retain inaccessible scoped IDs or a
    // previous account's local view in the active request.
    const customerIds = query.customerIds.filter((id) => data.customers.some((customer) => customer.id === id))
    const productIds = query.productIds.filter((id) => data.products.some((product) => product.id === id))
    const warehouseIds = query.warehouseIds.filter((id) => data.warehouses.some((warehouse) => warehouse.id === id))
    if (customerIds.length !== query.customerIds.length || productIds.length !== query.productIds.length || warehouseIds.length !== query.warehouseIds.length) { updateQuery({ customerIds, productIds, warehouseIds }, true); setReloadNonce((value) => value + 1) }
  }, [data.customers, data.products, data.warehouses, query.customerIds, query.productIds, query.warehouseIds, updateQuery])
  useEffect(() => {
    const loaded = loadViews(user)
    setViews(loaded)
    const defaultView = loaded.find((view) => view.isDefault)
    const appliedView = !entryHasValidUrl.current ? defaultView : undefined
    setColumnSettings(appliedView?.columnSettings ?? {})
    setColumnDefaults(appliedView ? appliedView.columnDefaults ?? 'all' : 'focused')
    if (initialUserId.current !== user?.id) {
      closeDetail()
      if (defaultView && !entryHasValidUrl.current) setQuery((current) => ({ ...current, ...materializeViewState(defaultView), queryId: undefined, cursor: undefined, pageSize }))
    }
    initialUserId.current = user?.id
  }, [closeDetail, user])

  useEffect(() => () => { activeRequest.current?.abort(); activeDetailRequest.current?.abort(); lastLoadKey.current = '' }, [])

  // A query id only pins an already-created snapshot for cursor paging. A normal
  // refresh deliberately opens a new snapshot, so retaining the id must not make
  // the load effect run a duplicate request after the first response arrives.
  const requestBodyJson = useMemo(() => JSON.stringify({ ...query, planModel, ...(query.queryId ? { queryId: query.queryId } : {}) }), [planModel, query])
  const loadKey = useMemo(() => JSON.stringify({ ...query, queryId: undefined, planModel, reloadNonce }), [planModel, query, reloadNonce])
  const reload = useCallback(async () => {
    if (!rangeValid(query.from, query.to)) { setReadStatus({ key: displayKey, error: '观察范围必须从今天起，结束日期不早于开始日期，且最多 365 天。', at: null }); setLoading(false); return }
    activeRequest.current?.abort()
    const controller = new AbortController()
    activeRequest.current = controller
    const version = ++requestVersion.current
    const cacheKey = `/api/inspection/supply-demand-table/query:${requestBodyJson}`
    const cached = readCachedStokaEndpoint<SupplyDemandResponse>(readActiveStokaAuthUserId(), cacheKey)
    if (cached) {
      setResponse(cached.data)
      setLoadedDisplayKey(displayKey)
      setLoadedMetadataKey(metadataKey)
      setReadStatus({ key: displayKey, error: '', at: new Date(cached.savedAt) })
      setLoading(false)
    } else {
      setLoading(true)
      setReadStatus((previous) => ({ key: displayKey, error: '', at: previous.key === displayKey ? previous.at : null }))
    }
    try {
      const next = await requestJson<SupplyDemandResponse>('/api/inspection/supply-demand-table/query', { method: 'POST', body: requestBodyJson, signal: controller.signal })
      if (version !== requestVersion.current) return
      writeCachedStokaEndpoint(readActiveStokaAuthUserId(), cacheKey, next)
      if (activeSnapshotId.current !== next.queryId) {
        activeSnapshotId.current = next.queryId
        closeDetail()
      }
      setResponse(next)
      setLoadedDisplayKey(displayKey)
      setLoadedMetadataKey(metadataKey)
      setReadStatus({ key: displayKey, error: '', at: new Date() })
      // Keep the response snapshot id in state for paging/export. Do not replace
      // the whole request with a new object here: that would immediately issue
      // the same snapshot request again in the effect below.
      setQuery((current) => current.queryId === next.queryId
        ? current
        : { ...current, queryId: next.queryId })
    } catch (cause) {
      if (version === requestVersion.current && !controller.signal.aborted) {
        const status = requestErrorStatus(cause)
        const retain = status === null || status >= 500
        if (!retain) { setResponse(null); setLoadedMetadataKey('') }
        setReadStatus((previous) => ({ key: displayKey, error: requestErrorMessage(cause, '供需明细表加载失败，请重试'), at: retain && previous.key === displayKey ? previous.at : null }))
      }
    } finally {
      if (version === requestVersion.current) { setLoading(false); if (activeRequest.current === controller) activeRequest.current = null }
    }
  }, [closeDetail, displayKey, metadataKey, query.from, query.to, requestBodyJson])
  useEffect(() => {
    if (lastLoadKey.current === loadKey) return
    lastLoadKey.current = loadKey
    void reload()
  }, [loadKey, reload])

  const refreshSnapshot = useCallback(() => {
    updateQuery({}, true)
    setReloadNonce((value) => value + 1)
  }, [updateQuery])

  const syncStatus = useMemo(() => <DataSyncStatus loading={loading} error={error} lastSyncedAt={lastSyncedAt} onRetry={refreshSnapshot} />, [loading, error, lastSyncedAt, refreshSnapshot])
  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  const fields = useMemo(() => metadata?.fields ?? [], [metadata?.fields])
  const fieldOptions = fields.map((field) => ({ value: field.key, label: field.label }))
  const warehouseOptions = activeWarehouses(data).map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))
  const productOptions = planningProducts(data).map((product) => ({ value: product.id, label: `${product.product_code}，${product.product_name}` }))
  const customerOptions = planningCustomers(data).map((customer) => ({ value: customer.id, label: customer.customer_name }))
  const records = useMemo<TableRecord[]>(() => (response?.items ?? []).map((item) => ({ ...item.values, __item: item })), [response])
  const activeFields = useMemo(() => {
    const priority = ['warehouseName', 'productName', 'earliestStockoutDate', 'nearestRiskLevel', 'dataStatus', 'periodLabel', 'periodStart', 'periodEnd']
    const first = priority.flatMap((key) => fields.filter((field) => field.key === key))
    return [...first, ...fields.filter((field) => !priority.includes(field.key) && (field.periodKey || field.key.startsWith('cell:'))).sort((a, b) => { if (a.periodKey !== b.periodKey) return 0; const metrics = ['inboundQtyTon', 'projectedDemandQtyTon', 'projectedBalanceQtyTon']; const rank = (field: SupplyDemandField) => { const index = metrics.indexOf(rawMetric(field)); return index < 0 ? metrics.length : index }; return rank(a) - rank(b) }), ...fields.filter((field) => !priority.includes(field.key) && !field.periodKey && !field.key.startsWith('cell:'))]
  }, [fields])
  const defaultHiddenCols = useMemo(
    () =>
      activeFields
        .filter((field) => {
          const visible =
            columnDefaults === 'all' ||
            Boolean(field.identity) ||
            ['earliestStockoutDate', 'nearestRiskLevel', 'dataStatus', 'periodLabel', 'periodStart', 'periodEnd'].includes(field.key) ||
            ((Boolean(field.periodKey) || field.key.startsWith('cell:')) &&
              ['inboundQtyTon', 'projectedDemandQtyTon', 'projectedBalanceQtyTon'].includes(rawMetric(field)))
          return !visible
        })
        .map((field) => field.key),
    [activeFields, columnDefaults],
  )
  const presetViews = useMemo<TableViewPresetInput[]>(
    () => [{ id: 'default', name: '全部记录', config: { hiddenCols: defaultHiddenCols } }],
    [defaultHiddenCols],
  )
  // Defaults affect presentation only; explicit personal column preferences always win.
  const effectiveColumnSettings = useMemo<TableColumnSettingsState>(() => ({
    ...columnSettings,
    columns: { ...columnSettings.columns, ...Object.fromEntries(activeFields.map((field) => [field.key, {
      visible: !defaultHiddenCols.includes(field.key),
      ...columnSettings.columns?.[field.key],
    }])) },
  }), [activeFields, columnSettings, defaultHiddenCols])
  const groupsByPath = useMemo(() => new Map((response?.groups ?? []).map((group) => [group.path.join('\u001f'), group])), [response])
  const pageGroupCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of response?.items ?? []) item.groupPath.forEach((_, index) => {
      const key = item.groupPath.slice(0, index + 1).join('\u001f')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    })
    return counts
  }, [response?.items])
  const allGroupKeys = useMemo(() => [...groupsByPath.keys()], [groupsByPath])
  const filterChips = useMemo<TableFilterChip[]>(() => {
    const chips: TableFilterChip[] = []
    const searchGroup = query.filter?.kind === 'group' && isSearchFilter(query.filter)
      ? query.filter
      : query.filter?.kind === 'group'
        ? query.filter.children.find((child) => child.kind === 'group' && isSearchFilter(child))
        : undefined
    const firstSearchRule = searchGroup?.kind === 'group' ? searchGroup.children[0] : undefined
    const searchTerm = appliedSearch || (firstSearchRule?.kind === 'rule' ? String(firstSearchRule.value ?? '') : '')
    if (searchTerm) chips.push({ key: 'search', label: `搜索：${searchTerm}`, onClear: () => { setSearch(''); setAppliedSearch(''); updateQuery({ filter: removeSearchFilter(query.filter) }) } })
    if (query.productIds.length) chips.push({ key: 'products', label: `产品 ${query.productIds.length}`, onClear: () => updateQuery({ productIds: [] }) })
    if (query.warehouseIds.length) chips.push({ key: 'warehouses', label: `仓库 ${query.warehouseIds.length}`, onClear: () => updateQuery({ warehouseIds: [] }) })
    if (query.customerIds.length) chips.push({ key: 'customers', label: `授权客户 ${query.customerIds.length}`, onClear: () => updateQuery({ customerIds: [] }) })
    for (const rule of flattenRules(removeSearchFilter(query.filter))) chips.push({ key: `rule:${JSON.stringify(rule)}`, label: ruleLabel(rule, fields), onClear: () => updateQuery({ filter: removeRule(query.filter, rule) }) })
    if (query.periodFilter) for (const rule of flattenRules(query.periodFilter.filter)) {
      const periodFilter = query.periodFilter
      chips.push({ key: `period:${JSON.stringify(rule)}`, label: `日期条件：${ruleLabel(rule, fields)}（${periodFilter.quantifier === 'all' ? '所有期' : periodFilter.quantifier === 'specific' ? '指定期' : '任意期'}）`, onClear: () => {
        const filter = removeRule(periodFilter.filter, rule)
        updateQuery({ periodFilter: filter ? { ...periodFilter, filter } : null })
      } })
    }
    return chips
  }, [appliedSearch, fields, query.customerIds.length, query.filter, query.periodFilter, query.productIds.length, query.warehouseIds.length, updateQuery])

  const openDetail = useCallback(async (item: SupplyDemandItem, periodKey?: string) => {
    if (!response) return
    const snapshotId = response.queryId
    const selected = periodKey ? { ...item, key: `${item.key}:${periodKey}`, periodKey } : item
    activeDetailRequest.current?.abort()
    const controller = new AbortController()
    activeDetailRequest.current = controller
    setDetail({ item: selected, snapshotId, data: null, loading: true, error: '' })
    const url = new URL('/api/inspection/supply-demand-table/detail', window.location.origin)
    url.searchParams.set('queryId', snapshotId); url.searchParams.set('rowKey', item.rowKey)
    if (periodKey ?? item.periodKey) url.searchParams.set('periodKey', periodKey ?? item.periodKey as string)
    try {
      const next = await requestJson<DetailResponse>(`${url.pathname}${url.search}`, { signal: controller.signal })
      if (controller.signal.aborted || activeSnapshotId.current !== snapshotId) return
      setDetail((current) => current?.item.key === selected.key && current.snapshotId === snapshotId ? { ...current, data: next, loading: false } : current)
    } catch (cause) {
      if (controller.signal.aborted || activeSnapshotId.current !== snapshotId) return
      setDetail((current) => current?.item.key === selected.key && current.snapshotId === snapshotId ? { ...current, error: requestErrorMessage(cause, '明细加载失败，请重试'), loading: false } : current)
    } finally {
      if (activeDetailRequest.current === controller) activeDetailRequest.current = null
    }
  }, [response])
  const setColumnFilter = useCallback((field: SupplyDemandField, next: Extract<SupplyDemandFilter, { kind: 'rule' }> | null) => {
    updateQuery({ filter: next ? appendFilter(stripField(query.filter, field.key), next, 'and') : stripField(query.filter, field.key) })
  }, [query.filter, updateQuery])

  const columns = useMemo<Array<DataTableColumn<Record<string, unknown>>>>(() => activeFields.map((field) => ({
    key: field.key,
    title: field.label,
    titleContent: <span className={`supply-demand-column-title${field.kind === 'number' ? ' supply-demand-column-title--numeric' : ''}`}><strong>{field.key === 'earliestStockoutDate' ? '预计断货日' : field.key === 'nearestRiskLevel' ? '风险等级' : field.label}</strong>{field.unit ? <small>（{displayUnit(field.unit)}）</small> : null}</span>,
    groupTitle: field.periodKey ? (() => {
      const period = response?.periods.find((period) => period.key === field.periodKey)
      if (!period) return field.group
      const sameYear = period.start.slice(0, 4) === period.end.slice(0, 4)
      return `${period.label}，${sameYear ? period.start.slice(5) : period.start} 至 ${sameYear ? period.end.slice(5) : period.end}`
    })() : field.group === '身份' ? '仓库与产品' : field.group,
    pixelWidth: field.key === 'warehouseName' ? 156 : field.identity ? 152 : field.key === 'dataStatus' ? 160 : field.kind === 'date' ? 148 : field.kind === 'number' ? 132 : 140,
    width: field.identity ? 'identity' : field.kind === 'number' ? 'quantity' : 'content',
    numeric: field.kind === 'number',
    pinned: Boolean(field.identity),
    required: Boolean(field.identity),
    sortField: field.key,
    filterActive: Boolean(ruleForField(query.filter, field.key)),
    filterControl: (() => {
      const current = ruleForField(query.filter, field.key)
      if (field.kind === 'enum') return <TableFilterSelect label={field.label} value={Array.isArray(current?.value) ? current.value.map(String) : current?.value ? [String(current.value)] : []} onChange={(values) => setColumnFilter(field, values.length ? { kind: 'rule', field: field.key, op: 'in', value: values } : null)} options={field.options ?? []} allLabel="全部" allowMultiSelect />
      if (field.kind === 'boolean') return <TableFilterSelect label={field.label} value={current?.value === true ? 'true' : current?.value === false ? 'false' : ''} onChange={(value) => setColumnFilter(field, value ? { kind: 'rule', field: field.key, op: 'eq', value: value === 'true' } : null)} options={[{ value: 'true', label: '是' }, { value: 'false', label: '否' }]} />
      if (field.kind === 'number') return <TableFilterNumber value={current?.op === 'between' ? { op: 'between', min: String((current.value as number[] | undefined)?.[0] ?? ''), max: String((current.value as number[] | undefined)?.[1] ?? '') } : current?.op === 'empty' ? { op: 'empty' } : current?.op === 'eq' || current?.op === 'gte' || current?.op === 'lte' ? { op: current.op, value: String(current.value ?? '') } : null} onChange={(value) => setColumnFilter(field, !value ? null : value.op === 'empty' ? { kind: 'rule', field: field.key, op: 'empty' } : value.op === 'between' ? { kind: 'rule', field: field.key, op: 'between', value: [Number(value.min), Number(value.max)] } : { kind: 'rule', field: field.key, op: value.op, value: Number(value.value) })} />
      if (field.kind === 'date') return <TableFilterDateRange value={current?.op === 'empty' ? { empty: true } : current?.op === 'between' && Array.isArray(current.value) ? { from: String(current.value[0] ?? ''), to: String(current.value[1] ?? '') } : null} onChange={(value) => setColumnFilter(field, !value ? null : value.empty ? { kind: 'rule', field: field.key, op: 'empty' } : { kind: 'rule', field: field.key, op: 'between', value: [value.from ?? null, value.to ?? null] })} />
      return <Field label={`${field.label}包含`} value={String(current?.value ?? '')} onChange={(value) => setColumnFilter(field, value ? { kind: 'rule', field: field.key, op: 'contains', value } : null)} />
    })(),
    render: (record) => {
      const value = (record[field.key] as TableValue) ?? null
      const negative = field.key.includes('Balance') && typeof value === 'number' && value < 0
      const content = field.kind === 'number' ? numberText(value) : valueText(value, field)
      const className = [field.kind === 'number' ? 'supply-demand-number' : '', negative ? 'supply-demand-negative-value' : '', field.key === 'earliestStockoutDate' && value ? 'supply-demand-stockout-date' : ''].filter(Boolean).join(' ')
      if (field.key === 'productName') return <button className="supply-demand-record-link" type="button" data-row-click-ignore aria-label={`${String(record.warehouseName ?? '')} ${String(value)}供需明细`} onClick={() => void openDetail((record as TableRecord).__item)}><span>{content}</span><ExternalLink size={12} aria-hidden="true" /></button>
      return field.periodKey ? <button className={`supply-demand-cell-action ${className}`} type="button" data-row-click-ignore aria-label={`${field.label} ${valueText(value, field)}，查看明细`} onClick={() => void openDetail((record as TableRecord).__item, field.periodKey)}>{content}</button> : <span className={className} aria-label={negative ? valueText(value, field) : undefined}>{content}</span>
    },
    footer: field.key === 'warehouseName' ? '合计' : field.kind === 'number' && field.additive ? <span className="supply-demand-number">{numberText(response?.summary.totals[field.key] ?? null)}</span> : undefined,
  })), [activeFields, openDetail, query.filter, response?.periods, response?.summary.totals, setColumnFilter])
  const displaySort = useMemo(() => query.sort.filter((sort) => columns.some((column) => column.sortField === sort.field)), [columns, query.sort])

  const saveView = () => {
    const name = viewName.trim(); if (!name) return
    const state = (({ from, to, mode, horizonEnds, customEnds, layout, customerIds, productIds, warehouseIds, includeEmpty, filter, periodFilter, sort, groupBy, groupSort }) => ({ from, to, mode, horizonEnds, customEnds, layout, customerIds, productIds, warehouseIds, includeEmpty, filter, periodFilter, sort, groupBy, groupSort }))(query)
    const relativeRange = saveRelativeRange ? { fromOffset: Math.max(0, Math.round((new Date(`${query.from}T00:00:00Z`).getTime() - new Date(`${today()}T00:00:00Z`).getTime()) / 86_400_000)), toOffset: Math.max(0, Math.round((new Date(`${query.to}T00:00:00Z`).getTime() - new Date(`${today()}T00:00:00Z`).getTime()) / 86_400_000)) } : undefined
    setViews((current) => renamingViewId ? current.map((view) => view.id === renamingViewId ? { ...view, name } : view) : [...current, { id: crypto.randomUUID(), name, state, columnSettings, columnDefaults, relativeRange }]); setViewName(''); setRenamingViewId(null); setSaveRelativeRange(false); setViewDialog(false)
  }
  const loadView = (view: View) => { updateQuery({ ...materializeViewState(view) }, true); setReloadNonce((value) => value + 1); setColumnSettings(view.columnSettings ?? {}); setColumnDefaults(view.columnDefaults ?? 'all'); setViewDialog(false) }
  const restoreBuiltinView = () => { const builtin = { planModel, from: today(), to: addDays(today(), 89), mode: 'horizon' as const, horizonEnds: [7, 30, 90], customEnds: [], layout: 'wide' as const, customerIds: user?.defaultCustomerIds ?? [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: defaultSort, groupBy: [], groupSort: [], pageSize }; updateQuery(builtin, true); setReloadNonce((value) => value + 1); setColumnSettings({}); setColumnDefaults('focused'); setViewDialog(false) }

  const runExport = async (format: 'xlsx' | 'csv', scope: 'all' | 'page') => {
    if (!response || exportState.active) return
    const controller = new AbortController(); setExportState({ active: true, received: 0, error: '', controller })
    try {
      const activeOrder = viewConfig?.colOrder?.length ? viewConfig.colOrder : (effectiveColumnSettings.order ?? [])
      const activeHidden = new Set(viewConfig ? viewConfig.hiddenCols : defaultHiddenCols)
      const activeFrozen = new Set(viewConfig?.frozenCols ?? [])
      const exportFields = exportAllFields
        ? fields
        : [...activeFields]
            .sort((a, b) => {
              const rank = (key: string) => (activeOrder.includes(key) ? activeOrder.indexOf(key) : activeOrder.length)
              const pinned = (field: SupplyDemandField) => Number(activeFrozen.has(field.key) || (effectiveColumnSettings.columns?.[field.key]?.pinned ?? Boolean(field.identity)))
              return pinned(b) - pinned(a) || rank(a.key) - rank(b.key)
            })
            .filter((field) => Boolean(field.identity) || !activeHidden.has(field.key))
      const fetchResponse = await fetch(apiUrl('/api/inspection/supply-demand-table/export'), { method: 'POST', credentials: 'include', signal: controller.signal, headers: { ...planViewHeaders('/api/inspection/supply-demand-table/export', 'POST'), Accept: format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json' : 'text/csv, application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ queryId: response.queryId, format, scope, fields: exportFields.map((field) => field.key), ...(scope === 'page' ? { cursor: query.cursor } : {}) }) })
      if (!fetchResponse.ok) {
        if (fetchResponse.status === 401) window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
        const body = await fetchResponse.json().catch(() => null) as { message?: string } | null
        throw new Error(body?.message ?? (fetchResponse.status === 410 ? '查询快照已过期，请刷新后重新导出。' : '导出失败，请重试。'))
      }
      const reader = fetchResponse.body?.getReader(); if (!reader) throw new Error('导出响应没有可读取的数据流。')
      const chunks: BlobPart[] = []; let received = 0
      while (true) { const next = await reader.read(); if (next.done) break; const chunk = new Uint8Array(next.value.byteLength); chunk.set(next.value); chunks.push(chunk); received += chunk.byteLength; setExportState((current) => ({ ...current, received })) }
      const blob = new Blob(chunks, { type: fetchResponse.headers.get('Content-Type') ?? undefined }); const url = URL.createObjectURL(blob); const link = document.createElement('a')
      link.href = url; link.download = `stoka-supply-demand-${response.businessDate}.${format}`; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url); setExportDialog(false)
    } catch (cause) { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setExportState((current) => ({ ...current, error: requestErrorMessage(cause, '导出失败'), active: false, controller: null })); return } finally { setExportState((current) => current.controller === controller ? { ...current, active: false, controller: null } : current) }
  }

  const selectedRuleField = fields.find((field) => field.key === ruleField)
  const searchFilter = buildSearchFilter(search)
  function applySearch() {
    const term = search.trim()
    setAppliedSearch(term)
    updateQuery({ filter: searchFilter ? appendFilter(removeSearchFilter(query.filter), searchFilter, 'and') : removeSearchFilter(query.filter) })
  }
  function addRule() {
    if (!selectedRuleField) return
    const empty = ruleOperator === 'empty' || ruleOperator === 'not_empty'
    const convert = (value: string): TableScalar => selectedRuleField.kind === 'number' ? Number(value) : selectedRuleField.kind === 'boolean' ? value === 'true' : value
    const value = ruleOperator === 'between' ? [convert(ruleValue), convert(ruleSecondValue)] : selectedRuleField.kind === 'enum' && ['in', 'not_in'].includes(ruleOperator) ? ruleValue.split(',').filter(Boolean) : convert(ruleValue)
    const next = { kind: 'rule', field: selectedRuleField.key, op: ruleOperator, ...(empty ? {} : { value }) } as Extract<SupplyDemandFilter, { kind: 'rule' }>
    updateQuery({ filter: appendFilter(query.filter, next, ruleLogic) })
  }
  function addPeriodRule() {
    if (!periodRuleField) return
    const existing = query.periodFilter?.filter ?? null
    const empty = periodRuleOperator === 'empty' || periodRuleOperator === 'not_empty'
    const next = { kind: 'rule', field: rawMetric(periodRuleField), op: periodRuleOperator, ...(empty ? {} : { value: periodRuleOperator === 'between' ? [Number(periodRuleValue), Number(periodRuleSecondValue)] : Number(periodRuleValue) }) } as Extract<SupplyDemandFilter, { kind: 'rule' }>
    updateQuery({ periodFilter: { quantifier: query.periodFilter?.quantifier ?? 'any', periodKey: query.periodFilter?.periodKey, samePeriod: query.periodFilter?.samePeriod ?? true, filter: appendFilter(existing, next, ruleLogic) } })
  }
  function changeMode(value: string) {
    const mode = value as SupplyDemandMode
    const customEnds = mode === 'custom'
      ? canonicalCustomEnds(query.from, query.to, query.customEnds.length ? query.customEnds : [addDays(query.from, 6), addDays(query.from, 29), query.to])
      : query.customEnds
    updateQuery({ mode, customEnds }, true)
    setReloadNonce((current) => current + 1)
  }
  function setPeriodQuantifier(quantifier: 'any' | 'all' | 'specific') {
    const periodFilter = query.periodFilter
    if (!periodFilter) return
    if (quantifier !== 'specific') {
      updateQuery({ periodFilter: { ...periodFilter, quantifier } })
      return
    }
    const periods = metadata?.periods ?? []
    if (!periods.length) {
      setCompatibilityNotice('当前快照没有可用于“指定期”条件的日期段。')
      return
    }
    const periodKey = periods.some((period) => period.key === periodFilter.periodKey)
      ? periodFilter.periodKey
      : periods[0].key
    updateQuery({ periodFilter: { ...periodFilter, quantifier, periodKey } })
  }
  function setHorizonEnd(index: number, value: string) { const horizonEnds = [...query.horizonEnds]; horizonEnds[index] = Number(value); updateQuery({ horizonEnds, to: addDays(query.from, (horizonEnds[2] ?? 90) - 1) }, true); setReloadNonce((current) => current + 1) }
  function changeLayout(layout: SupplyDemandLayout) {
    const removed = query.groupBy.includes('periodLabel') || query.sort.some((sort) => isLayoutSpecificField(sort.field, layout)) || hasIncompatibleRules(query.filter, layout)
    updateQuery({ layout, groupBy: query.groupBy.filter((field) => field !== 'periodLabel'), filter: removeIncompatibleRules(query.filter, layout), sort: query.sort.filter((sort) => !isLayoutSpecificField(sort.field, layout)) })
    if (removed) setCompatibilityNotice('已移除当前布局不支持的日期分组、筛选或排序条件。')
  }

  const body = (
    <section className="supply-demand-workspace" aria-label="供需明细工作区"><Stack>
      <Panel title="筛选与展示" actions={<PageActions>{loading ? <Button onClick={() => activeRequest.current?.abort()}>取消读取</Button> : <Button icon={<RefreshCw size={15} />} onClick={refreshSnapshot}>刷新快照</Button>}<Button disabled={isReadOnlyPreviewActive()} icon={<Save size={15} />} onClick={() => setViewDialog(true)}>个人视图</Button><Button variant="primary" icon={<Download size={15} />} disabled={!response} onClick={() => setExportDialog(true)}>导出</Button></PageActions>}>
        <div className="supply-demand-period-toolbar">
          <SegmentedControl ariaLabel="日期颗粒度" mode="group" value={query.mode} onChange={changeMode} options={[{ value: 'horizon', label: '近中远期' }, { value: 'day', label: '按日' }, { value: 'week', label: '按周' }, { value: 'month', label: '按月' }, { value: 'custom', label: '自定义' }]} />
          <SegmentedControl ariaLabel="表格布局" mode="group" value={query.layout} onChange={(layout) => changeLayout(layout as SupplyDemandLayout)} options={[{ value: 'wide', label: '日期横向对比' }, { value: 'long', label: '日期明细' }]} />
          {query.mode === 'horizon' ? <div className="supply-demand-horizon supply-demand-horizon--days" aria-label="分段结束天数"><span className="supply-demand-horizon-label">截至第几天</span><Field label="近期" type="number" value={String(query.horizonEnds[0] ?? 7)} onChange={(value) => setHorizonEnd(0, value)} /><Field label="中期" type="number" value={String(query.horizonEnds[1] ?? 30)} onChange={(value) => setHorizonEnd(1, value)} /><Field label="远期" type="number" value={String(query.horizonEnds[2] ?? 90)} onChange={(value) => setHorizonEnd(2, value)} /></div> : null}
        </div>
        <div className="supply-demand-controls supply-demand-filter-row">
          <Field type="date" label="观察开始日期" value={query.from} onChange={(from) => { const to = query.mode === 'horizon' && dateOnly(from) ? addDays(from, (query.horizonEnds[2] ?? 90) - 1) : query.to; updateQuery(query.mode === 'horizon' ? { from, to } : { from, customEnds: query.mode === 'custom' ? canonicalCustomEnds(from, to, query.customEnds) : query.customEnds }, true); setReloadNonce((value) => value + 1) }} />
          <Field type="date" label="观察结束日期" value={query.to} onChange={(to) => { updateQuery(query.mode === 'horizon' && dateOnly(to) && dateOnly(query.from) ? { to, horizonEnds: [query.horizonEnds[0], query.horizonEnds[1], Math.max(1, Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${query.from}T00:00:00Z`).getTime()) / 86400000) + 1)] } : { to, customEnds: query.mode === 'custom' ? canonicalCustomEnds(query.from, to, query.customEnds) : query.customEnds }, true); setReloadNonce((value) => value + 1) }} />
          <ChoiceSelectField label="仓库" selectedValues={query.warehouseIds} onSelectedValuesChange={(warehouseIds) => { updateQuery({ warehouseIds }, true); setReloadNonce((value) => value + 1) }} options={warehouseOptions} allLabel="全部可访问仓库" allowMultiSelect />
          <ChoiceSelectField label="产品" selectedValues={query.productIds} onSelectedValuesChange={(productIds) => { updateQuery({ productIds }, true); setReloadNonce((value) => value + 1) }} options={productOptions} allLabel="全部启用产品" allowMultiSelect />
          <ChoiceSelectField label="授权客户" selectedValues={query.customerIds} onSelectedValuesChange={(customerIds) => { updateQuery({ customerIds }, true); setReloadNonce((value) => value + 1) }} options={customerOptions} allLabel="全部可访问客户" allowMultiSelect />
          <SwitchField label="包含无记录组合" checked={query.includeEmpty} onCheckedChange={(includeEmpty) => { updateQuery({ includeEmpty }, true); setReloadNonce((value) => value + 1) }} />
        </div>

        {query.mode === 'custom' ? <div className="supply-demand-horizon"><Field type="date" label="自定义第一段结束" value={query.customEnds[0] ?? ''} onChange={(value) => { const customEnds = canonicalCustomEnds(query.from, query.to, [value, ...query.customEnds.slice(1)]); updateQuery({ customEnds }, true); setReloadNonce((current) => current + 1) }} /><Field type="date" label="自定义第二段结束" value={query.customEnds[1] ?? ''} onChange={(value) => { const customEnds = canonicalCustomEnds(query.from, query.to, [query.customEnds[0] ?? '', value, ...query.customEnds.slice(2)]); updateQuery({ customEnds }, true); setReloadNonce((current) => current + 1) }} /><Field type="date" label="自定义第三段结束" value={query.customEnds[2] ?? ''} onChange={(value) => { const customEnds = canonicalCustomEnds(query.from, query.to, [...query.customEnds.slice(0, 2), value]); updateQuery({ customEnds }, true); setReloadNonce((current) => current + 1) }} /></div> : null}
        <div className="supply-demand-controls supply-demand-filter-row supply-demand-search-row">
          <Field label="编码或名称搜索" value={search} onChange={setSearch} placeholder="产品、仓库、系列或规格" />
          <Button icon={<Filter size={15} />} onClick={applySearch}>应用搜索</Button>
          <Button aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>{advancedOpen ? '收起高级条件' : '高级条件'}{query.groupBy.length ? `，${query.groupBy.length} 级分组` : ''}</Button>
        </div>
        {advancedOpen ? <div className="supply-demand-advanced">
          <ChoiceSelectField label="第一级分组" selectedValues={query.groupBy.slice(0, 1)} onSelectedValuesChange={(values) => updateQuery({ groupBy: [...values, ...query.groupBy.slice(1)] })} options={fields.filter((field) => groupFields.has(field.key) && (query.layout === 'long' || field.key !== 'periodLabel')).map((field) => ({ value: field.key, label: field.label }))} allLabel="不分组" />
          <ChoiceSelectField label="第二级分组" selectedValues={query.groupBy.slice(1, 2)} onSelectedValuesChange={(values) => updateQuery({ groupBy: [query.groupBy[0], ...values, query.groupBy[2]].filter(Boolean) })} options={fields.filter((field) => groupFields.has(field.key) && (query.layout === 'long' || field.key !== 'periodLabel')).map((field) => ({ value: field.key, label: field.label }))} allLabel="不分组" />
          <ChoiceSelectField label="第三级分组" selectedValues={query.groupBy.slice(2, 3)} onSelectedValuesChange={(values) => updateQuery({ groupBy: [...query.groupBy.slice(0, 2), ...values].filter(Boolean) })} options={fields.filter((field) => groupFields.has(field.key) && (query.layout === 'long' || field.key !== 'periodLabel')).map((field) => ({ value: field.key, label: field.label }))} allLabel="不分组" />
          <ChoiceSelectField label="组排序字段" selectedValues={query.groupSort[0]?.field ? [query.groupSort[0].field] : []} onSelectedValuesChange={(values) => updateQuery({ groupSort: values[0] ? [{ field: values[0], direction: query.groupSort[0]?.direction ?? 'asc' }] : [] })} options={groupSortOptions} allLabel="按分组默认顺序" />
          {query.groupSort[0] ? <Button onClick={() => updateQuery({ groupSort: [{ ...query.groupSort[0], direction: query.groupSort[0].direction === 'asc' ? 'desc' : 'asc' }] })}>组排序：{query.groupSort[0].direction === 'asc' ? '升序' : '降序'}</Button> : null}

          <ChoiceSelectField label="字段条件" selectedValues={ruleField ? [ruleField] : []} onSelectedValuesChange={(values) => setRuleField(values[0] ?? '')} options={fieldOptions} allLabel="选择字段" />
          <ChoiceSelectField label="与已有条件" selectedValues={[ruleLogic]} onSelectedValuesChange={(values) => setRuleLogic((values[0] ?? 'and') as 'and' | 'or')} options={[{ value: 'and', label: '同时满足（AND）' }, { value: 'or', label: '满足其一（OR）' }]} sortOptions={false} />
          <ChoiceSelectField label="比较" selectedValues={[ruleOperator]} onSelectedValuesChange={(values) => setRuleOperator((values[0] ?? 'contains') as typeof ruleOperator)} options={selectedRuleField?.kind === 'number' || selectedRuleField?.kind === 'date' ? [{ value: 'eq', label: '等于' }, { value: 'neq', label: '不等于' }, { value: 'gt', label: '大于' }, { value: 'gte', label: '大于等于' }, { value: 'lt', label: '小于' }, { value: 'lte', label: '小于等于' }, { value: 'between', label: '介于' }, { value: 'empty', label: '为空' }, { value: 'not_empty', label: '不为空' }] : selectedRuleField?.kind === 'enum' || selectedRuleField?.kind === 'boolean' ? [{ value: 'eq', label: '等于' }, { value: 'neq', label: '不等于' }, { value: 'in', label: '属于' }, { value: 'not_in', label: '不属于' }, { value: 'empty', label: '为空' }, { value: 'not_empty', label: '不为空' }] : [{ value: 'contains', label: '包含' }, { value: 'eq', label: '等于' }, { value: 'neq', label: '不等于' }, { value: 'empty', label: '为空' }, { value: 'not_empty', label: '不为空' }]} sortOptions={false} />
          {ruleOperator === 'empty' || ruleOperator === 'not_empty' ? null : selectedRuleField?.kind === 'date' ? <Field type="date" label="条件日期" value={ruleValue} onChange={setRuleValue} /> : <Field label="条件值" value={ruleValue} onChange={setRuleValue} />}
          {ruleOperator === 'between' ? (selectedRuleField?.kind === 'date' ? <Field type="date" label="条件结束日期" value={ruleSecondValue} onChange={setRuleSecondValue} /> : <Field label="条件结束值" value={ruleSecondValue} onChange={setRuleSecondValue} />) : null}
          <Button onClick={addRule}>应用条件</Button>
          <ChoiceSelectField label="日期指标" selectedValues={periodRuleField ? [periodRuleField] : []} onSelectedValuesChange={(values) => setPeriodRuleField(values[0] ?? '')} options={[...new Map(fields.filter((field) => (field.periodKey || field.key.startsWith('cell:')) && field.kind === 'number').map((field) => [rawMetric(field), { value: rawMetric(field), label: field.label }])).values()]} allLabel="选择日期指标" />
          <ChoiceSelectField label="日期条件比较" selectedValues={[periodRuleOperator]} onSelectedValuesChange={(values) => setPeriodRuleOperator((values[0] ?? 'lt') as typeof periodRuleOperator)} options={[{ value: 'eq', label: '等于' }, { value: 'neq', label: '不等于' }, { value: 'gt', label: '大于' }, { value: 'gte', label: '大于等于' }, { value: 'lt', label: '小于' }, { value: 'lte', label: '小于等于' }, { value: 'between', label: '介于' }, { value: 'empty', label: '为空' }, { value: 'not_empty', label: '不为空' }]} sortOptions={false} />
          {periodRuleOperator === 'empty' || periodRuleOperator === 'not_empty' ? null : <Field label="日期条件值" type="number" value={periodRuleValue} onChange={setPeriodRuleValue} />}
          {periodRuleOperator === 'between' ? <Field label="日期条件结束值" type="number" value={periodRuleSecondValue} onChange={setPeriodRuleSecondValue} /> : null}
          <Button onClick={addPeriodRule}>应用同一期条件</Button>
          <ChoiceSelectField label="日期条件范围" selectedValues={[query.periodFilter?.quantifier ?? 'any']} onSelectedValuesChange={(values) => setPeriodQuantifier((values[0] ?? 'any') as 'any' | 'all' | 'specific')} options={[{ value: 'any', label: '任意一期' }, { value: 'all', label: '所有期' }, { value: 'specific', label: '指定期' }]} sortOptions={false} />
          {query.periodFilter?.quantifier === 'specific' ? <ChoiceSelectField label="指定日期段" selectedValues={query.periodFilter.periodKey ? [query.periodFilter.periodKey] : []} onSelectedValuesChange={(values) => updateQuery({ periodFilter: query.periodFilter ? { ...query.periodFilter, periodKey: values[0] } : null })} options={(metadata?.periods ?? []).map((period) => ({ value: period.key, label: `${period.label} ${displayDate(period.start)} 至 ${displayDate(period.end)}` }))} allLabel="选择日期段" /> : null}
          <SwitchField label="同一期同时命中" checked={query.periodFilter?.samePeriod ?? true} onCheckedChange={(samePeriod) => updateQuery({ periodFilter: query.periodFilter ? { ...query.periodFilter, samePeriod } : null })} />
        </div> : null}
      </Panel>
      {compatibilityNotice ? <div className="supply-demand-notice" role="status">{compatibilityNotice}<Button onClick={() => setCompatibilityNotice('')}>知道了</Button></div> : null}
      {response?.isPersonalView ? <div className="supply-demand-notice" role="status">当前为个人计划预测。</div> : null}
      {response && alertFreshnessStatus === 'stale' ? <div className="supply-demand-notice" role="status">预警批次已过期：当前表格仍读取现有库存、订单和计划快照；刷新只重新读取，不会重新计算预警。{response.calculationFreshness.message ? ` ${response.calculationFreshness.message}` : ''}</div> : null}
      {alertFreshnessStatus === 'missing' ? <div className="supply-demand-notice" role="status">当前没有可用的预警批次：供需行仍可读取；预警统计和风险级别可能不完整。</div> : null}
      {response && response.businessDate !== today() ? <div className="supply-demand-notice" role="status">本快照基准日为 {displayDate(response.businessDate)}，已跨业务日，请刷新以避免跨午夜混用结果。</div> : null}
      {loading && !response ? <LoadingState motif="sync" message="正在读取供需快照" /> : null}
      {error ? <ErrorState title="供需明细表加载失败" message={response ? `刷新失败，当前显示上次结果，数据待确认。${error}` : error} action={<Button onClick={() => void reload()}>重试</Button>} /> : null}
      {response ? <>
        <DynamicSummary
          preferenceKey="supply-demand-table"
          title="供需明细摘要"
          defaultVisibleCount={5}
          scopeLabel={`${displayDate(query.from)} 至 ${displayDate(query.to)}，${response.summary.comboCount} 个仓库 / SKU 组合`}
          items={[
            {
              id: 'predicted-stockout', label: '预计断货组合', value: response.summary.stockoutComboCount,
              description: response.summary.stockoutComboCount > 0
                ? response.summary.earliestStockoutDate ? `最早 ${displayDate(response.summary.earliestStockoutDate)}` : '断货日期待确认'
                : '当前快照未发现预计断货',
              severity: response.summary.stockoutComboCount > 0 ? 'critical' : 'normal', active: response.summary.stockoutComboCount > 0,
              dueAt: response.summary.earliestStockoutDate ?? undefined,
            },
            {
              id: 'risk-combinations', label: '风险组合', value: response.summary.riskComboCount,
              description: '按当前筛选快照统计，需要优先跟进的仓库 / SKU 组合',
              severity: response.summary.riskComboCount > 0 ? 'warning' : 'normal', active: response.summary.riskComboCount > 0,
            },
            {
              id: 'undated-alerts', label: '预警日期待确认', value: response.summary.undatedAlertCount,
              description: alertFreshnessStatus !== 'current' ? '请重新计算预警'
                : response.summary.undatedAlertCount > 0 ? `${response.summary.undatedAlertCount} 条预警无法确定发生日期` : '所有预警已有日期',
              state: alertFreshnessStatus === 'stale' ? 'stale' : alertFreshnessStatus === 'missing' || response.summary.undatedAlertCount > 0 ? 'unknown' : 'ready',
              statusLabel: alertFreshnessStatus === 'stale' ? '预警已过期' : alertFreshnessStatus === 'missing' ? '预警待计算' : '待确认',
              active: alertFreshnessStatus === 'current' && response.summary.undatedAlertCount > 0,
              priority: 2,
            },
            {
              id: 'open-alerts', label: '未处理预警', value: response.summary.openAlertCount,
              description: alertFreshnessStatus !== 'current' ? '请重新计算预警' : '当前筛选和快照范围内仍未处理的预警',
              state: alertFreshnessStatus === 'stale' ? 'stale' : alertFreshnessStatus === 'missing' ? 'unknown' : 'ready',
              statusLabel: alertFreshnessStatus === 'stale' ? '预警已过期' : '预警待计算',
              severity: response.summary.openAlertCount > 0 ? 'attention' : 'normal', active: alertFreshnessStatus === 'current' && response.summary.openAlertCount > 0,
            },
            {
              id: 'lowest-balance', label: '最低库存', value: response.summary.lowestBalanceQtyTon === null ? '待确认' : tonWithUnit(response.summary.lowestBalanceQtyTon),
              description: '来自当前供需快照的最低预测库存余额',
              state: response.summary.lowestBalanceQtyTon === null ? 'unknown' : 'ready', statusLabel: '待确认',
              severity: response.summary.lowestBalanceQtyTon !== null && response.summary.lowestBalanceQtyTon < 0 ? 'warning' : 'info', active: response.summary.lowestBalanceQtyTon !== null,
            },
          ]}
        />
        <Panel title="供需明细表" hint={`共 ${response.summary.comboCount} 个仓库 × SKU 组合，本页 ${response.items.length} 条记录`}>
        {records.length ? <>{allGroupKeys.length > 0 ? <PageActions><Button disabled={!allGroupKeys.length} onClick={() => setCollapsedGroupKeys(new Set(allGroupKeys))}>全部折叠</Button><Button disabled={!collapsedGroupKeys.size} onClick={() => setCollapsedGroupKeys(new Set())}>全部展开</Button></PageActions> : null}<DataTable key={columnLayoutVersion} tableId="stoka.supply_demand_table" viewMode="full" viewProcessingMode="manual" presetViews={presetViews} onViewStateChange={(config) => setViewConfig(config)} resizable ariaLabel="供需明细表" rows={records} columns={columns} sort={displaySort} onSort={(field) => updateQuery({ sort: nextTableSort(displaySort, field) as SupplyDemandSort[] })} controlSummary={<div className="supply-demand-table-controls"><Button aria-expanded={sortExpanded} onClick={() => setSortExpanded((value) => !value)}>{JSON.stringify(query.sort) === JSON.stringify(defaultSort) ? '断货优先' : query.sort.length ? `自定义排序，${query.sort.length}` : '默认顺序'}</Button>{sortExpanded ? <TableControlSummary sortLabel="默认风险优先" sortChips={createTableSortChips(displaySort, columns, (field) => updateQuery({ sort: removeTableSort(displaySort, field) }))} onSortReorder={(from, to) => updateQuery({ sort: moveTableSort(displaySort, from, to) })} filters={filterChips} /> : filterChips.length ? <div className="supply-demand-filter-chips">{filterChips.map((chip) => <Button key={chip.key} onClick={chip.onClear} aria-label={`移除筛选：${chip.label}`} icon={<X size={12} />}>{chip.label}</Button>)}</div> : null}</div>} rowGroupPath={(row) => {
          const item = (row as TableRecord).__item
          return item.groupPath.map((segment, index) => {
            const key = item.groupPath.slice(0, index + 1).join('\u001f')
            const group = groupsByPath.get(key)
            return { key, label: group?.label ?? segment, summary: group ? groupSummaryText(group.summary, pageGroupCounts.get(key) ?? 0) : undefined, ariaLabel: group ? `${group.label}，${groupSummaryText(group.summary, pageGroupCounts.get(key) ?? 0)}` : segment }
          })
        }} collapsedGroupKeys={collapsedGroupKeys} onToggleGroup={(key) => setCollapsedGroupKeys((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })} horizontalWindow virtualRows={{ height: 640 }} onRowClick={(row) => void openDetail((row as TableRecord).__item)} /></> : <EmptyState title="当前筛选没有供需记录" message="可清除筛选，或选择包含无记录组合检查启用的仓库和产品范围。" />}
        <div className="supply-demand-pagination"><span>第 {response.page} / {response.pageCount || 1} 页，共 {response.totalRecords} 条</span><PageActions><Button disabled={!response.previousCursor || loading} onClick={() => updateQuery({ cursor: response.previousCursor ?? undefined }, false)}>上一页</Button><Button disabled={!response.nextCursor || loading} onClick={() => updateQuery({ cursor: response.nextCursor ?? undefined }, false)}>下一页</Button></PageActions></div>
      </Panel></> : null}
    </Stack></section>
  )

  return <>
    {embedded ? body : <Page title="供需明细表">{body}</Page>}
    <Modal mobilePresentation="sheet" title="个人命名视图" open={viewDialog} onClose={() => { setViewDialog(false); setRenamingViewId(null); setSaveRelativeRange(false) }}><Stack><Field label="视图名称" value={viewName} onChange={setViewName} maxLength={40} placeholder="例如：南沙仓本月风险" />{!renamingViewId ? <SwitchField label="按相对日期保存" checked={saveRelativeRange} onCheckedChange={setSaveRelativeRange} /> : null}<ModalActions align="end"><Button onClick={restoreBuiltinView}>恢复内置视图</Button><Button icon={<Save size={15} />} disabled={!viewName.trim()} onClick={saveView}>{renamingViewId ? '保存重命名' : '保存当前视图'}</Button></ModalActions>{views.length ? <div className="supply-demand-view-list">{views.map((view) => <div key={view.id}><strong>{view.name}{view.isDefault ? '（默认）' : ''}</strong><span>{view.state.layout === 'wide' ? '横向对比' : '日期明细'}，{view.state.mode}{view.relativeRange ? '，相对日期' : ''}</span><PageActions><Button onClick={() => loadView(view)}>打开</Button><Button onClick={() => { setRenamingViewId(view.id); setViewName(view.name); setSaveRelativeRange(false) }}>重命名</Button><Button onClick={() => setViews((current) => current.map((entry) => ({ ...entry, isDefault: entry.id === view.id ? !view.isDefault : false })))}>{view.isDefault ? '取消默认' : '设为默认'}</Button><Button variant="danger-subtle" icon={<X size={15} />} aria-label={`删除视图 ${view.name}`} onClick={() => setViews((current) => current.filter((entry) => entry.id !== view.id))}>删除</Button></PageActions></div>)}</div> : <EmptyState title="尚未保存个人视图" />}</Stack></Modal>
    <Modal mobilePresentation="sheet" title="导出供需明细" open={exportDialog} onClose={() => { if (!exportState.active) setExportDialog(false) }} hideCloseButton={exportState.active}><Stack><SwitchField label="导出全部字段" checked={exportAllFields} onCheckedChange={setExportAllFields} />{exportState.active ? <p role="status">正在接收导出数据：{Math.ceil(exportState.received / 1024)} KB</p> : null}{exportState.error ? <ErrorState title="导出失败" message={exportState.error} /> : null}<ModalActions align="end">{exportState.active ? <Button variant="danger-subtle" onClick={() => exportState.controller?.abort()}>取消导出</Button> : <><Button onClick={() => void runExport('csv', 'page')}>本页 CSV</Button><Button onClick={() => void runExport('xlsx', 'page')}>本页 Excel</Button><Button onClick={() => void runExport('csv', 'all')}>全部匹配 CSV</Button><Button variant="primary" onClick={() => void runExport('xlsx', 'all')}>全部匹配 Excel</Button></>}</ModalActions></Stack></Modal>
    <Modal mobilePresentation="sheet" title="供需与预警明细" open={Boolean(detail)} onClose={closeDetail}>{detail ? <Stack>
      {detail.loading ? <LoadingState message="正在读取明细" /> : null}
      {detail.error ? <ErrorState title="明细加载失败" message={detail.error} action={<Button onClick={() => void openDetail(detail.item, detail.item.periodKey ?? undefined)}>重试</Button>} /> : null}
      {detail.data ? <>
        <div className="supply-demand-detail-actions">{canOpenTrend ? <Button icon={<ExternalLink size={15} />} onClick={() => onOpenTrend({ warehouseId: detail.data!.context.warehouseId, productId: detail.data!.context.productId, from: detail.data!.context.from, to: detail.data!.context.to, rowKey: detail.item.rowKey, periodKey: detail.item.periodKey ?? undefined })}>SKU 时间线</Button> : null}{canOpenShortage ? <Button icon={<AlertTriangle size={15} />} onClick={() => onOpenShortage({ warehouseId: detail.data!.context.warehouseId, productId: detail.data!.context.productId, from: detail.data!.context.from, to: detail.data!.context.to, rowKey: detail.item.rowKey, periodKey: detail.item.periodKey ?? undefined })}>查看补货处置</Button> : null}</div>
        <SupplyDemandDetailProcess detail={detail.data!} fields={fields} periods={response?.periods ?? []} selectedPeriodKey={detail.item.periodKey ?? undefined} />
        <Panel title="预警"><ul>{detail.data!.alerts.length ? detail.data!.alerts.map((alert) => <li key={alert.id}><strong>{alertTypeLabel(alert.type)}</strong>，{alert.riskLevel ?? '未分级'}，{statusLabels[alert.status] ?? alert.status} {alert.affectedDate ? `，${displayDate(alert.affectedDate)}` : '，日期待确认'}<br />{alert.reason || '未提供公开原因'}{alert.suggestedAction ? `；${alert.suggestedAction}` : ''}</li>) : <li>没有关联预警记录；这不等同于没有预测断货风险。</li>}</ul></Panel>
        {detail.data!.openingSources?.length ? <Panel title="期初形成过程"><SupplyDemandSourceList sources={detail.data!.openingSources} /></Panel> : null}
        <Panel title="来源追溯"><SupplyDemandSourceList sources={detail.data!.sources} /></Panel>
      </> : null}
    </Stack> : null}</Modal>
  </>
}
