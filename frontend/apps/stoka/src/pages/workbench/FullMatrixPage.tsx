import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertTriangle, ArrowDownWideNarrow, ArrowRight, BarChart3, CalendarClock, ClipboardList, TrendingDown, Warehouse } from 'lucide-react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { requestErrorMessage, requestJson, STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import type { AppData, User } from '../../types'
import { DrillDrawer } from '../../components/DrillDrawer'
import { Button, DataSyncStatus, DataTable, Field, FormulaValue, MatrixTable, Page, PageActions, Section, SegmentedControl, Stack, SwitchField } from '../../components/Primitives'
import { HelpTip } from '@trada/ui/surfaces'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import './FullMatrixPage.css'
import { PeriodPlanProgress, type PlanProgress } from './PeriodPlanProgress'
import { FloatingPopover } from '@trada/ui/floating'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { useInspectionData } from './useInspectionData'
import { DEFAULT_PLAN_MODEL, PLAN_MODEL_LABELS, type PlanModel } from '../../planModel'
import { matrixCompatibleInspectionContext, readInspectionContext, writeInspectionContext } from '../../inspectionContext'
import {
  activeProducts,
  activeWarehouses,
  displayDate,
  displayDateRange,
  formatWarehouseName,
  n,
  statusLabels,
  todayLocalDate,
  ton,
} from '../../utils/format'

export type FullMatrixContext = {
  customerId?: string | null
  warehouseId?: string | null
  productId?: string | null
  periodKey?: string
  from?: string
  to?: string
  rowKey?: string
}

type MatrixStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
type MatrixCardStatus = 'ok' | 'risk' | 'critical' | 'missing' | 'pending'
type MatrixAlertKind = 'missing' | 'plan_risk' | 'critical' | 'risk'

type FullMatrixPeriod = {
  key: string
  label: string
  start: string
  end: string
}

type FullMatrixInboundEvent = {
  date: string
  qtyTon: string
}

type FullMatrixCell = {
  periodKey: string
  periodLabel: string
  periodStart: string
  periodEnd: string
  openingBalanceQtyTon: string | null
  inboundQtyTon: string | null
  inboundEvents?: FullMatrixInboundEvent[]
  intraPeriodLowestBalanceQtyTon?: string | null
  intraPeriodStockoutDate?: string | null
  intraPeriodStockoutGapQtyTon?: string | null
  customerOrderQtyTon: string
  actualPickupQtyTon: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  uncoveredPlannedQtyTon: string
  projectedDemandQtyTon: string
  shortageQtyTon: string
  openAlertCount: number
  alertRiskLevel: string | null
  riskLevel: string | null
  status: MatrixStatus
  netChangeQtyTon: string | null
  projectedBalanceQtyTon: string | null
  planProgress?: PlanProgress
  planRisk?: boolean | null
  orderOnlyProjectedBalanceQtyTon?: string | null
  orderOnlyStockoutDate?: string | null
  orderOnlyLowestBalanceQtyTon?: string | null
  runwayDays: number | null
  runwayCensored?: boolean
}

type FullMatrixRow = {
  rowKey: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  currentInventoryQtyTon: string
  dailyConsumptionQtyTon: string
  currentRunwayDays: number | null
  lowestProjectedBalanceQtyTon: string | null
  earliestRiskDate: string | null
  earliestStockoutDate?: string | null
  nearestRiskLevel: string | null
  hasRisk: boolean
  projectionAvailable?: boolean
  inventoryBalanceDate?: string | null
  cells: Record<string, FullMatrixCell>
}

type FullMatrixResponse = {
  progressMonth?: string
  monthElapsedPct?: number
  isPersonalView?: boolean
  readOnly?: boolean
  from: string
  to: string
  grain: 'week' | 'day'
  planModel?: PlanModel
  planModelLabel?: string
  planPostingMode: PlanModel | 'linear' | 'plan_start_date'
  calculationRunId: string | null
  asOf: string | null
  calculationFreshness?: { status: 'stale' | 'current' | 'missing'; message: string | null }
  transitSnapshotAvailable?: boolean
  periods: FullMatrixPeriod[]
  summary: {
    comboCount: number
    totalRowCount: number
    riskComboCount: number
    p0p1ComboCount: number
    openAlertCount: number
    lowestProjectedBalanceQtyTon: string | null
    earliestStockoutDate: string | null
  }
  rows: FullMatrixRow[]
  truncated: boolean
  totalRowCount: number
}

type FullMatrixDetailOrder = {
  id: string
  customerId: string
  customerName: string
  outboundDate: string
  qtyTon: string
  boxQty: number
  status: string
  source: string
  remark: string | null
  createdAt: string
}

type FullMatrixDetailPlan = {
  splitId: string
  planId: string
  planModel?: PlanModel
  customerId: string
  customerName?: string
  warehouseId: string
  productId: string
  planStartDate: string
  planEndDate: string
  lifecycleStatus: string
  remainingStartDate: string
  remainingEndDate: string
  periodStart: string
  periodEnd: string
  periodPlannedQtyTon: string
  periodBufferedQtyTon: string
  splitQtyTon: string
  bufferedQtyTon: string
}

type FullMatrixDetailInventory = {
  id: string
  onHandQtyTon: string
  balanceDate: string | null
  updateSource: string
  updateTime: string
  status: string
}

type FullMatrixDetailShipment = {
  id: string
  shipmentCode: string
  inboundDate: string
  quantityTon: string
  eta: string | null
  expectedWarehouseDate: string | null
  expectedAvailableDate: string
  status: string
  remark: string | null
  updatedAt: string
}

type FullMatrixDetailResponse = {
  context: {
    customerId: string | null
    customerIds?: string[]
    productId: string
    warehouseId: string
    from: string
    to: string
    today: string
    planModel?: PlanModel
    planModelLabel?: string
  }
  orders: FullMatrixDetailOrder[]
  plans: FullMatrixDetailPlan[]
  inventories: FullMatrixDetailInventory[]
  shipments: FullMatrixDetailShipment[]
}

type SummaryDrawerState = {
  title: string
  description: string
  rows: FullMatrixRow[]
  cellForRow: (row: FullMatrixRow) => FullMatrixCell | null
  dateKind: 'risk' | 'stockout'
}

const emptyMatrix: FullMatrixResponse = {
  from: '',
  to: '',
  grain: 'week',
  planModel: DEFAULT_PLAN_MODEL,
  planPostingMode: DEFAULT_PLAN_MODEL,
  calculationRunId: null,
  asOf: null,
  periods: [],
  summary: {
    comboCount: 0,
    totalRowCount: 0,
    riskComboCount: 0,
    p0p1ComboCount: 0,
    openAlertCount: 0,
    lowestProjectedBalanceQtyTon: null,
    earliestStockoutDate: null,
  },
  rows: [],
  truncated: false,
  totalRowCount: 0,
}

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function buildQuery(params: Record<string, string | string[] | boolean>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      if (value.length) search.set(key, value.join(','))
      continue
    }
    if (typeof value === 'boolean') {
      if (value) search.set(key, 'true')
      continue
    }
    if (value) search.set(key, value)
  }
  return search.toString()
}

function readMatrixAlertKind(): MatrixAlertKind | null {
  const value = new URLSearchParams(window.location.search).get('matrixAlert')
  return value === 'missing' || value === 'plan_risk' || value === 'critical' || value === 'risk' ? value : null
}

function readMatrixAlertWindow() {
  const params = new URLSearchParams(window.location.search)
  const from = params.get('matrixAlertFrom')
  const to = params.get('matrixAlertTo')
  const grain = params.get('matrixAlertGrain')
  return from && to && grain === 'week' && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to
    ? { from, to, grain: 'week' as const }
    : null
}

function readMatrixTarget() {
  const raw = new URLSearchParams(window.location.search).get('matrixTarget')
  if (!raw) return null
  try {
    const target = JSON.parse(raw) as Partial<{ rowKey: string; productId: string; warehouseId: string; periodKey: string }>
    return typeof target.rowKey === 'string' && typeof target.productId === 'string' && typeof target.warehouseId === 'string' && typeof target.periodKey === 'string' ? target : null
  } catch { return null }
}

function validUrlCustomerIds(customers: Array<{ id: string }>) {
  const requested = new URLSearchParams(window.location.search).get('customerIds')
  if (!requested) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set(requested.split(',').map((id) => id.trim()).filter((id) => knownIds.has(id)))]
}

function defaultMatrixCustomerIds(customers: Array<{ id: string }>, user?: User) {
  if (user?.defaultAllCustomers || user?.defaultCustomerIds === null) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set((user?.defaultCustomerIds ?? []).filter((id) => knownIds.has(id)))]
}

function calculationVersionKey({ calculationRunId, asOf }: Pick<FullMatrixResponse, 'calculationRunId' | 'asOf'>) {
  return `${calculationRunId ?? 'none'}:${asOf ?? 'none'}`
}

function cardStatus(status: MatrixStatus): MatrixCardStatus {
  if (status === 'missing') return 'missing'
  if (status === 'critical') return 'critical'
  if (status === 'warning' || status === 'risk') return 'risk'
  return 'ok'
}

function statusLabel(status: MatrixCardStatus) {
  return {
    ok: '没问题',
    risk: '风险',
    critical: '高风险',
    missing: '断供',
    pending: '待确认',
  }[status]
}

// 与服务端 statusFromCell 的折叠标准保持一致，图例说明用 hover/focus 轻量展示，避免点击后占用矩阵空间。
const LEGEND_DEFINITIONS: Array<{ status: MatrixCardStatus; standard: string }> = [
  { status: 'ok', standard: '观察范围内未预测到断货，或从本列起算的首次断货在 30 天以后。' },
  { status: 'risk', standard: '从本列起算，库存可撑 8-30 天，表示 30 天内可能断货。' },
  { status: 'critical', standard: '从本列起算，库存可撑 1-7 天，表示 7 天内可能断货。' },
  { status: 'missing', standard: '本列周期内任一天预计余量为负、期末预计余量为负，或从本列起算库存可撑 0 天及以下。未来周期标红表示预计在该周期断货，不代表当前已经断货。' },
]

const PLAN_RISK_DEFINITION = '只按已登记订单测算时无缺口，加入剩余计划后出现缺口。请核实后续需求是否落实；不表示计划已被判定不准确。'

function alertMatchesCell(kind: MatrixAlertKind, cell: FullMatrixCell) {
  if (kind === 'plan_risk') return cell.planRisk === true
  if (kind === 'missing') return cell.status === 'missing'
  if (kind === 'critical') return cell.status === 'critical'
  return cell.status === 'warning' || cell.status === 'risk'
}

function LegendStatusItem({ status, standard }: { status: MatrixCardStatus; standard: string }) {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const pointerFocusRef = useRef(false)
  const label = statusLabel(status)

  function handlePointerDown() {
    pointerFocusRef.current = true
    globalThis.setTimeout(() => {
      pointerFocusRef.current = false
    }, 0)
  }

  return (
    <span
      aria-describedby={open ? tooltipId : undefined}
      aria-label={`${label}状态说明`}
      className="full-matrix-legend__item"
      ref={triggerRef}
      tabIndex={0}
      onBlur={() => setOpen(false)}
      onFocus={() => {
        if (!pointerFocusRef.current) setOpen(true)
      }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onPointerDown={handlePointerDown}
    >
      <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
      {label}
      <FloatingPopover
        anchorRef={triggerRef}
        className="full-matrix-page full-matrix-legend-detail"
        id={tooltipId}
        label={`${label}说明`}
        open={open}
        placement="bottom-start"
        role="tooltip"
        width={360}
        onClose={() => setOpen(false)}
      >
        <span className="full-matrix-legend-detail__item">
          <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
          <strong>{label}</strong>
          <span>{standard}</span>
        </span>
      </FloatingPopover>
    </span>
  )
}

function shortDate(date: string) {
  return date.slice(5).replace('-', '/')
}

function shortYearDate(date: string) {
  return date.slice(2).replaceAll('-', '/')
}

function compactDateRange(start: string, end: string) {
  return start === end ? shortYearDate(start) : `${shortYearDate(start)}-${shortYearDate(end)}`
}

function compactMonthDateRange(start: string, end: string) {
  if (start === end) return shortDate(start)
  if (start.slice(0, 7) === end.slice(0, 7)) return `${shortDate(start)}-${end.slice(8)}`
  if (start.slice(0, 4) === end.slice(0, 4)) return `${shortDate(start)}-${shortDate(end)}`
  return compactDateRange(start, end)
}

function inboundLabelText(cell: FullMatrixCell) {
  const events = cell.inboundEvents ?? []
  if (events.length === 0) return '到货'
  const firstDate = events.find((event) => event.date)?.date
  if (!firstDate) return '到货'
  const first = shortDate(firstDate)
  return events.length > 1 ? `${first} 等${events.length}批到货` : `${first} 到货`
}

function stockoutLabelText(cell: FullMatrixCell, dateFormat: (date: string) => string) {
  if (!cell.intraPeriodStockoutDate) return ''
  const firstStockoutGapQty = n(cell.intraPeriodStockoutGapQtyTon)
  const intraPeriodLowestBalance = n(cell.intraPeriodLowestBalanceQtyTon)
  const stockoutGapQty = firstStockoutGapQty > 0
    ? firstStockoutGapQty
    : intraPeriodLowestBalance < 0
      ? Math.abs(intraPeriodLowestBalance)
      : Math.max(0, n(cell.shortageQtyTon))
  const gapText = stockoutGapQty > 0 ? `｜缺口 ${ton(stockoutGapQty)}吨` : ''
  return `${dateFormat(cell.intraPeriodStockoutDate)}断货${gapText}`
}

function periodWeekLabel(period: FullMatrixPeriod) {
  const [weekLabel] = period.label.trim().split(/\s+/)
  return weekLabel || period.label || period.key
}

function periodDateLabel(period: FullMatrixPeriod, grain: 'week' | 'day') {
  if (grain === 'day') {
    return new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' })
      .format(new Date(`${period.start}T00:00:00Z`))
  }
  return compactMonthDateRange(period.start, period.end)
}

function periodDateAccessibleLabel(period: FullMatrixPeriod) {
  return compactDateRange(period.start, period.end)
}

function periodHeaderAccessibleLabel(period: FullMatrixPeriod, grain: 'week' | 'day') {
  return grain === 'day'
    ? `${periodDateAccessibleLabel(period)} ${periodDateLabel(period, grain)}`
    : `${periodWeekLabel(period)} ${periodDateAccessibleLabel(period)}`
}

const fullMatrixFormula = {
  period: '周期 = 当前筛选开始/结束日期按周或日颗粒度切分后生成。',
  currentInventory: '当前库存 = 当前产品在该港口大仓的飞书实盘库存快照。',
  highRisk: '高风险 = 当前筛选范围内状态为高风险或断供的产品 × 大仓组合数量。',
  followRisk: '风险 = 当前筛选范围内需 30 天内跟进的产品 × 大仓组合数量。',
  earliestStockout: '最早断货 = 当前筛选范围内逐日预测余量首次为负的日期，包括周中断货后又补足的情况。',
  lowestBalance: '最低期末 = 当前筛选范围内所有周期期末余量的最小值。',
  comboCount: '组合数 = 当前筛选范围内产品 × 港口大仓组合数量。',
  opening: '期初库存 = 上周期期末余量；首周期从各仓 SKU 库存有效日期的日终库存逐日推演，缺少基线时待确认。',
  order: '订单消耗 = 本周期已发布客户订单吨数合计。',
  plan: '计划消耗 = 完整计划先按当前设置放大，再扣除同周期已登记订单后的剩余需求。',
  inbound: '入仓补充 = 本周期预计入仓可发货船期吨数合计。',
  ending: '期末余量 = 期初库存 + 入仓补充 - 订单消耗 - 计划消耗。',
  runway: '可撑天数从本列起算日（首列取筛选开始日）算到后续首次断货，按实际订单、入仓日期及所选周线性或日线性计划口径推演；日／周显示只改变分组。≥ 表示截至观察结束仍未断货，仅为已确认的天数下限；资料缺失显示 —。',
}

function cellContext(row: FullMatrixRow, cell: FullMatrixCell): FullMatrixContext {
  return {
    warehouseId: row.warehouseId,
    productId: row.productId,
    periodKey: cell.periodKey,
    from: cell.periodStart,
    to: cell.periodEnd,
    rowKey: row.rowKey,
  }
}

function statusText(value: string | null | undefined) {
  return value ? (statusLabels[value] ?? value) : '-'
}

function remarkText(value: string | null | undefined) {
  return value?.trim() || '-'
}

function signedConsumption(value: string | number | null | undefined) {
  const amount = n(value)
  if (amount === 0) return '—'
  return `− ${ton(Math.abs(amount))}`
}

function signedInbound(value: string | number | null | undefined) {
  if (value === null || value === undefined) return '待确认'
  const amount = n(value)
  if (amount === 0) return '—'
  return `+ ${ton(Math.abs(amount))}`
}

function signedBalanceDelta(cell: FullMatrixCell) {
  if (cell.projectedBalanceQtyTon === null || cell.openingBalanceQtyTon === null) return { icon: '—', label: '待确认' }
  const delta = n(cell.projectedBalanceQtyTon) - n(cell.openingBalanceQtyTon)
  if (delta === 0) return { icon: '—', label: '持平' }
  return delta > 0 ? { icon: '▲', label: '增加' } : { icon: '▼', label: '减少' }
}

function forecastBalanceLabel(value: string | number | null | undefined) {
  return value === null || value === undefined ? '待确认' : ton(value)
}

// 在途快照缺失时，服务端仍会把当天已经记录的日终库存放在单日格中。
// 它不是可推演的预测余额，仍维持中性状态，但不能被“待确认”文本覆盖。
function isRecordedInventoryBalanceCell(row: FullMatrixRow, cell: FullMatrixCell) {
  return row.inventoryBalanceDate === cell.periodStart
    && cell.periodStart === cell.periodEnd
    && cell.projectedBalanceQtyTon !== null
}

function compareLowestBalance(left: FullMatrixRow, right: FullMatrixRow) {
  return (left.lowestProjectedBalanceQtyTon === null ? Infinity : n(left.lowestProjectedBalanceQtyTon))
    - (right.lowestProjectedBalanceQtyTon === null ? Infinity : n(right.lowestProjectedBalanceQtyTon))
}

function runwayText(days: number | null | undefined, censored = false) {
  if (days === null || days === undefined || !Number.isFinite(days)) return '—'
  return `${censored ? '≥ ' : ''}${Math.max(0, Math.ceil(days))} 天`
}

function stockoutDate(row: FullMatrixRow) {
  if (row.projectionAvailable === false) return null
  return row.earliestStockoutDate
    ?? Object.values(row.cells).flatMap((cell) => cell.intraPeriodStockoutDate ? [cell.intraPeriodStockoutDate] : []).sort()[0]
    ?? null
}

function overlapsWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  return cell.periodStart <= window.to && cell.periodEnd >= window.from
}

function hasNegativeBalance(value: string | null | undefined) {
  return value !== null && value !== undefined && n(value) < 0
}

// A recovered weekly balance can still hide a stockout inside that week; a negative
// period-end balance can also continue a shortage that began in an earlier period.
function hasForecastRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  if (!overlapsWindow(cell, window)) return false
  if (cell.intraPeriodStockoutDate && cell.intraPeriodStockoutDate >= window.from && cell.intraPeriodStockoutDate <= window.to) return true
  // The period-end balance has a known date, unlike the period minimum.
  if (hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd >= window.from && cell.periodEnd <= window.to) return true
  // A minimum without its day can only be assigned to a window when the full period is inside it.
  return !cell.intraPeriodStockoutDate
    && hasNegativeBalance(cell.intraPeriodLowestBalanceQtyTon)
    && cell.periodStart >= window.from
    && cell.periodEnd <= window.to
}

function hasUnattributedForecastRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  if (!overlapsWindow(cell, window) || cell.intraPeriodStockoutDate) return false
  return (hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd > window.to)
    || (hasNegativeBalance(cell.intraPeriodLowestBalanceQtyTon)
      && (cell.periodStart < window.from || cell.periodEnd > window.to))
}

function hasCompleteWindowCoverage(periods: FullMatrixPeriod[], window: { from: string; to: string }) {
  let cursor = window.from
  for (const period of [...periods].sort((left, right) => left.start.localeCompare(right.start))) {
    if (period.end < cursor || period.start > window.to) continue
    if (period.start > cursor) return false
    if (period.end >= cursor) cursor = addDays(period.end, 1)
    if (cursor > window.to) return true
  }
  return false
}

function riskDateInWindow(row: FullMatrixRow, window: { from: string; to: string }) {
  const dates = Object.values(row.cells)
    .filter((cell) => hasForecastRiskInWindow(cell, window))
    .flatMap((cell) => cell.intraPeriodStockoutDate && cell.intraPeriodStockoutDate >= window.from && cell.intraPeriodStockoutDate <= window.to
      ? [cell.intraPeriodStockoutDate]
      : hasNegativeBalance(cell.projectedBalanceQtyTon) && cell.periodEnd >= window.from && cell.periodEnd <= window.to ? [cell.periodEnd] : [])
    .sort((left, right) => left.localeCompare(right))
  return dates[0] ?? null
}

function hasUndatedRiskInWindow(cell: FullMatrixCell, window: { from: string; to: string }) {
  return hasForecastRiskInWindow(cell, window)
    && !cell.intraPeriodStockoutDate
    && !hasNegativeBalance(cell.projectedBalanceQtyTon)
}

function isDailyCellForDate(cell: FullMatrixCell, date: string) {
  return cell.periodStart === date && cell.periodEnd === date
}

function hasTodayForecastRisk(cell: FullMatrixCell, date: string) {
  return cell.intraPeriodStockoutDate === date
    || (isDailyCellForDate(cell, date) && hasForecastRiskInWindow(cell, { from: date, to: date }))
}

function startOfIsoWeek(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`)
  const weekday = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - weekday + 1)
  return value.toISOString().slice(0, 10)
}

function startOfMonth(date: string) {
  return `${date.slice(0, 7)}-01`
}

function addMonths(date: string, months: number) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + months)
  return value.toISOString().slice(0, 10)
}

function compactDateSummary(dates: Array<string | null | undefined>) {
  const uniqueDates = [...new Set(dates.filter((date): date is string => Boolean(date)))]
    .sort((left, right) => left.localeCompare(right))
  if (uniqueDates.length === 0) return '—'
  if (uniqueDates.length <= 2) return uniqueDates.map((date) => displayDate(date)).join(' / ')
  return `${uniqueDates.slice(0, 2).map((date) => displayDate(date)).join(' / ')} 等 ${uniqueDates.length} 批`
}

function MatrixSourceSection({
  title,
  subtitle,
  total,
  tone = 'neutral',
  children,
}: {
  title: string
  subtitle: string
  total: string
  tone?: 'neutral' | 'inbound'
  children: ReactNode
}) {
  return (
    <section className="full-matrix-source-card">
      <header className="full-matrix-source-card__header">
        <span className={`full-matrix-source-card__dot full-matrix-source-card__dot--${tone}`} aria-hidden="true" />
        <h3>{title}</h3>
        <span>{subtitle}</span>
        <strong>{total}</strong>
      </header>
      <div className="full-matrix-source-card__body">{children}</div>
    </section>
  )
}

function periodStatusSummary(rows: FullMatrixRow[], periodKey: string) {
  let riskCount = 0
  let criticalCount = 0
  let pendingCount = 0
  for (const row of rows) {
    const cell = row.cells[periodKey]
    if (!cell) continue
    if (row.projectionAvailable === false || cell.projectedBalanceQtyTon === null) {
      pendingCount += 1
      continue
    }
    const visibleStatus = cardStatus(cell.status)
    if (visibleStatus === 'critical' || visibleStatus === 'missing') {
      criticalCount += 1
    } else if (visibleStatus === 'risk') {
      riskCount += 1
    }
  }
  if (criticalCount > 0) return { tone: 'critical', label: `${criticalCount} 项紧急` }
  if (riskCount > 0) return { tone: 'risk', label: `${riskCount} 项风险` }
  if (pendingCount > 0) return { tone: 'neutral', label: '预测待确认' }
  return { tone: 'ok', label: '全部充足' }
}

export function FullMatrixPage({
  data,
  user,
  embedded = false,
  planModel = DEFAULT_PLAN_MODEL,
  canRecalculate = false,
  onSyncStatusChange,
  onOpenShortage,
  onOpenTrend,
}: {
  data: AppData
  user?: User
  embedded?: boolean
  planModel?: PlanModel
  canRecalculate?: boolean
  onSyncStatusChange?: (syncStatus: ReactNode | null) => void
  onOpenShortage?: (context: FullMatrixContext) => void
  onOpenTrend?: (context: FullMatrixContext) => void
}) {
  const [initialInspectionContext] = useState(() => matrixCompatibleInspectionContext(readInspectionContext(window.location.search, {
    productIds: data.products.map((product) => product.id),
    warehouseIds: data.warehouses.map((warehouse) => warehouse.id),
    customerIds: data.customers.map((customer) => customer.id),
  })))
  const [initialAlertWindow] = useState(readMatrixAlertWindow)
  const [from, setFrom] = useState(() => initialAlertWindow?.from ?? initialInspectionContext.context.from ?? todayLocalDate())
  const [to, setTo] = useState(() => initialAlertWindow?.to ?? initialInspectionContext.context.to ?? addDays(todayLocalDate(), 41))
  const [grain, setGrain] = useState<'week' | 'day'>(() => initialAlertWindow?.grain ?? initialInspectionContext.context.grain ?? 'week')
  const [rangeTruncated, setRangeTruncated] = useState(() => initialInspectionContext.truncated)
  const [riskOnly, setRiskOnly] = useState(false)
  const [alertKind, setAlertKind] = useState<MatrixAlertKind | null>(readMatrixAlertKind)
  const alertTargetRef = useRef(readMatrixTarget())
  const [urgencySort, setUrgencySort] = useState(() => new URLSearchParams(window.location.search).get('matrixSort') === 'urgency')
  const [productIds, setProductIds] = useState<string[]>(() => initialInspectionContext.context.productIds ?? [])
  const [warehouseIds, setWarehouseIds] = useState<string[]>(() => initialInspectionContext.context.warehouseIds ?? [])
  const [compactMatrix, setCompactMatrix] = useState(false)
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 767px)')
    if (!media) return
    const update = () => setCompactMatrix(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [selected, setSelected] = useState<{ row: FullMatrixRow; cell: FullMatrixCell } | null>(null)
  const [summaryDrawer, setSummaryDrawer] = useState<SummaryDrawerState | null>(null)
  const [detail, setDetail] = useState<FullMatrixDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [recalculating, setRecalculating] = useState(false)
  const [recalculationError, setRecalculationError] = useState('')
  const calculationVersionRef = useRef<string | null>(null)
  const didWriteSharedInspectionContextRef = useRef(false)
  const [customerIds, setCustomerIds] = useState(() => {
    const explicitCustomerIds = validUrlCustomerIds(data.customers)
    if (explicitCustomerIds.length) return explicitCustomerIds
    if (initialInspectionContext.context.customerIds !== undefined) return initialInspectionContext.context.customerIds
    return defaultMatrixCustomerIds(data.customers, user)
  })
  useEffect(() => {
    const readAlertFromUrl = () => {
      const alertWindow = readMatrixAlertWindow()
      alertTargetRef.current = readMatrixTarget()
      setAlertKind(readMatrixAlertKind())
      if (alertWindow) {
        setFrom(alertWindow.from)
        setTo(alertWindow.to)
        setGrain(alertWindow.grain)
        setRiskOnly(false)
        setProductIds([])
        setWarehouseIds([])
        setCustomerIds([])
        setRangeTruncated(false)
      }
    }
    window.addEventListener('stoka:matrix-alert-change', readAlertFromUrl)
    window.addEventListener('popstate', readAlertFromUrl)
    return () => {
      window.removeEventListener('stoka:matrix-alert-change', readAlertFromUrl)
      window.removeEventListener('popstate', readAlertFromUrl)
    }
  }, [])
  const query = useMemo(() => buildQuery({
    from,
    to,
    grain,
    riskOnly,
    productIds,
    warehouseIds,
    customerIds,
    planModel,
    sort: urgencySort ? 'urgency' : '',
    alertKind: alertKind ?? '',
  }), [alertKind, customerIds, from, grain, planModel, productIds, riskOnly, to, urgencySort, warehouseIds])
  const { data: matrix, loading, refreshing, error, reload, lastSyncedAt } = useInspectionData<FullMatrixResponse>(`/api/inspection/full-matrix?${query}`, emptyMatrix)
  const periods = useMemo(() => matrix.periods ?? [], [matrix.periods])
  const rows = useMemo(() => matrix.rows ?? [], [matrix.rows])
  const boardRef = useRef<HTMLDivElement>(null)
  const [columnWidths, setColumnWidths] = useState({ desktop: 240, mobile: 144 })
  const mobilePeriodWidth = columnWidths.mobile
  // All columns share the width needed by the longest visible value. Expand the
  // scrollable matrix instead of breaking quantities or truncating risk facts.
  useLayoutEffect(() => {
    const board = boardRef.current
    if (!board) return
    const measure = () => {
      const cards = [...board.querySelectorAll<HTMLElement>('.full-matrix-period-group')]
      let overflow = 0
      for (const card of cards) {
        for (const element of card.querySelectorAll<HTMLElement>('.full-matrix-plan-progress__heading, .full-matrix-plan-progress__detail, .full-matrix-cell__headline, .full-matrix-cell__row, .full-matrix-cell__stockout, .full-matrix-cell__runway, .full-matrix-cell__compact')) {
          if (element.clientWidth > 0) overflow = Math.max(overflow, element.scrollWidth - element.clientWidth)
        }
      }
      if (overflow > 1) {
        const key = compactMatrix ? 'mobile' : 'desktop'
        const actualWidth = cards[0]?.parentElement?.getBoundingClientRect().width ?? columnWidths[key]
        setColumnWidths(current => ({ ...current, [key]: Math.ceil(Math.max(current[key], actualWidth) + overflow + 4) }))
      }
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(board)
    return () => observer?.disconnect()
  }, [rows, compactMatrix, columnWidths])
  const hasRows = rows.length > 0
  useEffect(() => {
    if (!alertKind || !hasRows) return
    const target = alertTargetRef.current
    const targetId = target ? `matrix-cell-${target.rowKey}-${target.periodKey}` : undefined
    const fallback = document.querySelector<HTMLElement>('[data-matrix-alert-match="true"]')
    const element = targetId ? document.getElementById(targetId) ?? fallback : fallback
    element?.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'smooth' })
  }, [alertKind, hasRows, rows])
  const initialMatrixLoading = loading && !hasRows
  const summary = matrix.summary ?? emptyMatrix.summary
  const unknownProjectionRows = useMemo(
    () => rows.filter((row) => matrix.transitSnapshotAvailable === false || row.projectionAvailable === false || row.lowestProjectedBalanceQtyTon === null),
    [matrix.transitSnapshotAvailable, rows],
  )
  // An empty response contains no forecast evidence. It must not turn an unavailable
  // transit snapshot or an empty scope into a "complete" prediction.
  const hasForecastEvidence = rows.length > 0
  const hasUnknownProjection = matrix.transitSnapshotAvailable === false || !hasForecastEvidence || unknownProjectionRows.length > 0
  const summaryReadState = loading ? 'loading' as const : error ? 'error' as const : undefined
  const summaryReadStatusLabel = summaryReadState === 'error' ? '读取失败' : summaryReadState === 'loading' ? '读取中' : '待确认'
  const matrixVersion = calculationVersionKey(matrix)
  const lowestRow = useMemo(
    () => [...rows].filter((row) => row.lowestProjectedBalanceQtyTon !== null).sort(compareLowestBalance)[0] ?? null,
    [rows],
  )
  const highRiskCount = summary.p0p1ComboCount
  const followRiskCount = Math.max(0, summary.riskComboCount - highRiskCount)
  const currentDate = todayLocalDate()
  const todayRiskRows = useMemo(
    () => rows.filter((row) => Object.values(row.cells).some((cell) => hasTodayForecastRisk(cell, currentDate))),
    [currentDate, rows],
  )
  const hasCompleteTodayProjection = useMemo(
    () => matrix.transitSnapshotAvailable !== false && rows.length > 0 && rows.every((row) => row.projectionAvailable !== false
      && Object.values(row.cells).some((cell) => isDailyCellForDate(cell, currentDate) && cell.projectedBalanceQtyTon !== null)),
    [currentDate, matrix.transitSnapshotAvailable, rows],
  )
  const overviewWindows = useMemo(() => {
    const thisWeekStart = startOfIsoWeek(currentDate)
    const nextWeekStart = addDays(thisWeekStart, 7)
    const thisMonthStart = startOfMonth(currentDate)
    const nextMonthStart = addMonths(currentDate, 1)
    const afterNextMonthStart = addMonths(currentDate, 2)
    return [
      { id: 'this-week', label: '本周预计缺口', from: thisWeekStart, to: addDays(nextWeekStart, -1) },
      { id: 'next-week', label: '下周预计缺口', from: nextWeekStart, to: addDays(nextWeekStart, 6) },
      { id: 'this-month', label: '本月预计缺口', from: thisMonthStart, to: addDays(nextMonthStart, -1) },
      { id: 'next-month', label: '下月预计缺口', from: nextMonthStart, to: addDays(afterNextMonthStart, -1) },
    ].map((window) => {
      const rowsInWindow = rows.filter((row) => Object.values(row.cells)
        .some((cell) => hasForecastRiskInWindow(cell, window)))
        .sort((left, right) => String(riskDateInWindow(left, window)).localeCompare(String(riskDateInWindow(right, window))))
      return {
        ...window,
        complete: hasCompleteWindowCoverage(periods, window),
        attributionIncomplete: rows.some((row) => Object.values(row.cells)
          .some((cell) => hasUnattributedForecastRiskInWindow(cell, window))),
        riskDateIncomplete: rows.some((row) => Object.values(row.cells)
          .some((cell) => hasUndatedRiskInWindow(cell, window))),
        rows: rowsInWindow,
      }
    })
  }, [currentDate, periods, rows])
  const inboundForecast = useMemo(() => {
    const combinations = rows.filter((row) => Object.values(row.cells).some((cell) => (cell.inboundEvents ?? [])
      .some((event) => event.date >= from && event.date <= to)))
    return {
      combinationCount: combinations.length,
    }
  }, [from, rows, to])
  const inboundRows = useMemo(
    () => rows.filter((row) => Object.values(row.cells).some((cell) => (cell.inboundEvents ?? [])
      .some((event) => event.date >= from && event.date <= to))),
    [from, rows, to],
  )
  const periodSummaries = useMemo(
    () => Object.fromEntries(periods.map((period) => [period.key, periodStatusSummary(rows, period.key)])),
    [periods, rows],
  )

  const productOptions = activeProducts(data).map((product) => ({
    value: product.id,
    label: product.product_name,
  }))
  const warehouseOptions = activeWarehouses(data).map((warehouse) => ({
    value: warehouse.id,
    label: formatWarehouseName(warehouse),
  }))

  const invalidateOpenDetail = useCallback(() => {
    setSelected(null)
    setSummaryDrawer(null)
    setDetail(null)
    setDetailError('')
  }, [])

  useEffect(() => {
    calculationVersionRef.current = matrixVersion
  }, [matrixVersion])

  useEffect(() => {
    // A 365-day table context must remain intact for the supply-demand view;
    // do not replace it with this legacy matrix's capped range on first render.
    if (!didWriteSharedInspectionContextRef.current && initialInspectionContext.truncated) {
      didWriteSharedInspectionContextRef.current = true
      return
    }
    didWriteSharedInspectionContextRef.current = true
    writeInspectionContext({ from, to, grain, productIds, warehouseIds, customerIds })
  }, [customerIds, from, grain, initialInspectionContext.truncated, productIds, to, warehouseIds])

  const applyMatrixRange = (next: { from?: string; to?: string; grain?: 'week' | 'day' }) => {
    const compatible = matrixCompatibleInspectionContext({
      from: next.from ?? from,
      to: next.to ?? to,
      grain: next.grain ?? grain,
    })
    setFrom(compatible.context.from ?? from)
    setTo(compatible.context.to ?? to)
    setGrain(compatible.context.grain ?? grain)
    setRangeTruncated(compatible.truncated)
  }

  const clearAlertFilter = () => {
    replaceSearchParams({ matrixAlert: null, matrixTarget: null, matrixAlertFrom: null, matrixAlertTo: null, matrixAlertGrain: null })
    alertTargetRef.current = null
    setAlertKind(null)
    window.dispatchEvent(new Event('stoka:matrix-alert-change'))
  }

  const refreshSharedPlanData = useCallback(async () => {
    const next = await reload()
    const nextVersion = calculationVersionKey(next)
    if (calculationVersionRef.current !== null && calculationVersionRef.current !== nextVersion) {
      invalidateOpenDetail()
    }
    calculationVersionRef.current = nextVersion
    return next
  }, [invalidateOpenDetail, reload])

  useAutoDataSync(refreshSharedPlanData)

  useEffect(() => {
    function handleDataChanged() {
      invalidateOpenDetail()
    }
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, handleDataChanged)
    return () => window.removeEventListener(STOKA_DATA_CHANGED_EVENT, handleDataChanged)
  }, [invalidateOpenDetail])

  async function recalculateBaseline() {
    if (!canRecalculate || recalculating) return
    setRecalculating(true)
    setRecalculationError('')
    try {
      await requestJson('/api/calculation/run', { method: 'POST' })
      await refreshSharedPlanData()
    } catch (error) {
      setRecalculationError(requestErrorMessage(error, '重新计算失败，请重试'))
    } finally { setRecalculating(false) }
  }

  useEffect(() => {
    if (!selected) {
      setDetail(null)
      setDetailError('')
      setDetailLoading(false)
      return
    }

    let active = true
    const controller = new AbortController()
    const params = buildQuery({
      productId: selected.row.productId,
      warehouseId: selected.row.warehouseId,
      from: selected.cell.periodStart,
      to: selected.cell.periodEnd,
      customerIds,
      planModel,
    })
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)
    requestJson<FullMatrixDetailResponse>(`/api/inspection/full-matrix-detail?${params}`, { signal: controller.signal })
      .then((payload) => {
        if (active) setDetail(payload)
      })
      .catch((error) => {
        if (active) setDetailError(requestErrorMessage(error, '全盘透视明细加载失败'))
      })
      .finally(() => {
        if (active) setDetailLoading(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [customerIds, planModel, selected])

  function firstCell(row: FullMatrixRow, matches?: (cell: FullMatrixCell) => boolean) {
    for (const period of periods) {
      const cell = row.cells[period.key]
      if (cell && (!matches || matches(cell))) return cell
    }
    return null
  }

  function openSummaryDrawer(
    title: string,
    description: string,
    drawerRows: FullMatrixRow[],
    matches?: (cell: FullMatrixCell) => boolean,
    dateKind: 'risk' | 'stockout' = 'risk',
  ) {
    setSelected(null)
    setSummaryDrawer({
      title,
      description,
      rows: drawerRows,
      cellForRow: (row) => firstCell(row, matches),
      dateKind,
    })
  }

  const summaryContext = useMemo(() => {
    if (!summaryDrawer) return null
    for (const row of summaryDrawer.rows) {
      const cell = summaryDrawer.cellForRow(row)
      if (cell) return { row, cell, context: cellContext(row, cell) }
    }
    return null
  }, [summaryDrawer])

  const syncStatus = useMemo(() => (
    <DataSyncStatus
      error={error}
      lastSyncedAt={lastSyncedAt}
      loading={loading || refreshing}
      onRetry={() => void refreshSharedPlanData()}
    />
  ), [error, lastSyncedAt, loading, refreshing, refreshSharedPlanData])

  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  const content = (
    <>
      <Stack>
        {matrix.isPersonalView ? <p className="muted" role="status">当前为个人计划预测。</p> : null}
        {!matrix.isPersonalView && matrix.calculationFreshness?.status === 'stale' ? (
          <div className="stoka-plan-scenario-notice" role="status">
            <strong>计划已更新，需要刷新预警</strong>
            <span>当前矩阵按已保存的计划放大比例计算；预警需基于同一口径重新生成。</span>
            {canRecalculate ? <Button disabled={recalculating} onClick={() => void recalculateBaseline()}>{recalculating ? '正在更新预警' : '更新计划预警'}</Button> : <span>请联系有计算权限的同事更新。</span>}
          </div>
        ) : null}
        {recalculationError ? <ErrorState message={recalculationError} /> : null}
        {matrix.transitSnapshotAvailable === false ? <p className="muted" role="status">缺少当前在途快照，预计到货及预测库存余额待确认。</p> : null}
        {alertKind ? <div className="full-matrix-alert-context" role="status">
          <span><strong>{({ missing: '断供', plan_risk: '计划风险', critical: '高风险', risk: '风险' } as const)[alertKind]}</strong>筛选已应用：仅突出匹配卡片；其余卡片保留为弱化背景，便于判断相邻周期。</span>
          <Button variant="secondary" onClick={clearAlertFilter}>清除风险筛选</Button>
        </div> : null}
        <DynamicSummary
          preferenceKey="full-matrix"
          title="全盘透视摘要"
          defaultVisibleCount={5}
          scopeLabel={summaryReadState ? undefined : `${displayDate(matrix.from)} 至 ${displayDate(matrix.to)}，${grain === 'week' ? '按周' : '按日'}观察`}
          items={[
            {
              id: 'today-stockout', label: '今日预计缺口', value: todayRiskRows.length, unit: '组',
              description: summaryReadState ? undefined : todayRiskRows.length > 0
                ? `${todayRiskRows[0].productName} · ${todayRiskRows[0].warehouseName}${hasCompleteTodayProjection ? '' : '；其他组合待确认'}`
                : hasCompleteTodayProjection ? '今日已知预测范围内没有缺口' : '周粒度或预测资料不足，不能判断今日',
              icon: <AlertTriangle aria-hidden="true" size={16} />, severity: todayRiskRows.length > 0 ? 'critical' : 'normal', active: !summaryReadState && todayRiskRows.length > 0,
              state: summaryReadState ?? (todayRiskRows.length > 0 || hasCompleteTodayProjection ? 'ready' : 'unknown'), statusLabel: summaryReadStatusLabel,
              dueAt: summaryReadState ? undefined : currentDate,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer('今日预计缺口', '仅包含可定位到今日的预测缺口组合；周粒度不能用于推断今日状态。', todayRiskRows, (cell) => hasTodayForecastRisk(cell, currentDate), 'stockout'),
            },
            ...overviewWindows.map((window) => ({
              id: window.id,
              label: window.label,
              value: window.rows.length, unit: '组',
              description: summaryReadState ? undefined : window.rows.length > 0
                ? window.complete && !window.attributionIncomplete && !hasUnknownProjection && !window.riskDateIncomplete
                  ? `最早 ${displayDate(riskDateInWindow(window.rows[0], window) ?? window.from)}，${window.rows[0].productName} · ${window.rows[0].warehouseName}`
                  : `已发现 ${window.rows.length} 个组合；${window.attributionIncomplete ? '跨窗口周期的风险日期待确认' : window.riskDateIncomplete ? '发生日期待确认' : !window.complete ? '观察范围未完整覆盖' : hasUnknownProjection ? '部分预测资料待确认' : '待确认'}`
                : !window.complete ? '观察范围未完整覆盖，待确认'
                  : window.attributionIncomplete ? '跨窗口周期的风险日期待确认'
                  : hasUnknownProjection ? '预测资料待确认，不能判断' : '已观察范围内没有缺口',
              icon: <CalendarClock aria-hidden="true" size={16} />,
              severity: window.rows.length > 0 ? 'warning' as const : 'normal' as const,
              state: summaryReadState ?? (!window.complete || window.attributionIncomplete || hasUnknownProjection ? 'unknown' as const : 'ready' as const),
              statusLabel: summaryReadStatusLabel,
              active: !summaryReadState && window.rows.length > 0,
              dueAt: summaryReadState || window.riskDateIncomplete || !window.rows[0] ? undefined : riskDateInWindow(window.rows[0], window) ?? undefined,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer(window.label, `${displayDate(window.from)} 至 ${displayDate(window.to)}观察到的预测缺口组合。`, window.rows, (cell) => hasForecastRiskInWindow(cell, window), 'stockout'),
            })),
            {
              id: 'forecast-pending', label: '预测待确认', value: unknownProjectionRows.length, unit: '组',
              description: summaryReadState ? undefined : matrix.transitSnapshotAvailable === false
                ? '缺少当前在途快照'
                : !hasForecastEvidence ? '当前范围没有可用预测组合'
                  : hasUnknownProjection ? '部分库存基线或预测余额待确认' : '观察范围预测资料完整',
              icon: <AlertTriangle aria-hidden="true" size={16} />, state: summaryReadState ?? (hasUnknownProjection ? 'unknown' : 'ready'), statusLabel: summaryReadStatusLabel, active: !summaryReadState && hasUnknownProjection,
              priority: 2,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer('预测待确认', '库存基线、在途快照或预测余额不完整的组合。', unknownProjectionRows),
            },
            {
              id: 'forecast-inbound', label: '有预计入仓的组合', value: inboundForecast.combinationCount, unit: '组',
              description: summaryReadState || matrix.transitSnapshotAvailable === false || !hasForecastEvidence
                ? undefined
                : inboundForecast.combinationCount > 0 ? '按同仓 SKU 组合计数；跨观察周期不汇总入仓吨数' : undefined,
              icon: <Warehouse aria-hidden="true" size={16} />, severity: 'attention', active: !summaryReadState && inboundForecast.combinationCount > 0,
              state: summaryReadState ?? (matrix.transitSnapshotAvailable === false || !hasForecastEvidence ? 'unknown' : 'ready'), statusLabel: summaryReadStatusLabel,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer('观察范围预计入仓', '按同仓 SKU 的预计入仓吨数汇总，不代表船舶或航次数量。', inboundRows, (cell) => (cell.inboundEvents ?? []).some((event) => event.date >= from && event.date <= to)),
            },
            {
              id: 'lowest-projected-balance', label: '最低期末余量', value: `${ton(summary.lowestProjectedBalanceQtyTon)} 吨`,
              description: summaryReadState ? undefined : lowestRow ? `${lowestRow.productName} · ${lowestRow.warehouseName}` : '当前筛选范围暂无组合',
              icon: <TrendingDown aria-hidden="true" size={16} />, severity: summary.lowestProjectedBalanceQtyTon !== null && n(summary.lowestProjectedBalanceQtyTon) < 0 ? 'warning' : 'info',
              state: summaryReadState ?? (hasUnknownProjection || summary.lowestProjectedBalanceQtyTon === null ? 'unknown' : 'ready'), statusLabel: summaryReadStatusLabel, active: !summaryReadState && summary.lowestProjectedBalanceQtyTon !== null,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer('最低期末余量', '期末余量最低的组合，用于判断最容易断供的位置。', [...rows].sort(compareLowestBalance)),
            },
            {
              id: 'risk-combinations', label: '风险组合', value: summary.riskComboCount, unit: '组',
              description: summaryReadState ? undefined : summary.riskComboCount > 0
                ? `高风险 ${highRiskCount} 个，30 天内跟进 ${followRiskCount} 个${hasUnknownProjection ? '；部分预测待确认' : ''}`
                : hasUnknownProjection ? '预测资料待确认，不能判断风险组合' : '当前观察范围内没有风险组合',
              icon: <AlertTriangle aria-hidden="true" size={16} />, severity: summary.riskComboCount > 0 ? 'warning' : 'normal', active: !summaryReadState && summary.riskComboCount > 0,
              state: summaryReadState ?? (hasUnknownProjection && summary.riskComboCount === 0 ? 'unknown' : 'ready'), statusLabel: summaryReadStatusLabel,
              onClick: summaryReadState ? undefined : () => openSummaryDrawer('风险组合', '按当前订单、计划和预计入仓预测，存在断货风险的同仓 SKU 组合。', rows.filter((row) => row.hasRisk), (cell) => cell.status !== 'covered' && cell.status !== 'none'),
            },
          ]}
        />

        <div id="full-matrix-filters-panel">
          <div className="full-matrix-toolbar">
            <div className="full-matrix-filters" aria-label="全盘透视筛选">
              <div className="full-matrix-filter-grid">
                <Field label="开始" type="date" value={from} onChange={(value) => applyMatrixRange({ from: value })} />
                <Field label="结束" type="date" value={to} onChange={(value) => applyMatrixRange({ to: value })} />
                <div className="full-matrix-control">
                  <span>颗粒度</span>
                  <SegmentedControl
                    label="颗粒度"
                    value={grain}
                    options={[
                      { value: 'week', label: '周' },
                      { value: 'day', label: '日' },
                    ]}
                    onChange={(value) => applyMatrixRange({ grain: value as 'week' | 'day' })}
                  />
                </div>
                <SwitchField
                  className="full-matrix-toggle"
                  checked={riskOnly}
                  label="只看风险"
                  onCheckedChange={setRiskOnly}
                />
                <Button
                  className="full-matrix-sort"
                  aria-label={compactMatrix ? '紧急优先' : urgencySort ? '恢复默认排序' : '按紧急程度排序'}
                  aria-pressed={urgencySort}
                  icon={<ArrowDownWideNarrow size={15} />}
                  onClick={() => {
                    const next = !urgencySort
                    replaceSearchParams({ matrixSort: next ? 'urgency' : null })
                    setUrgencySort(next)
                  }}
                >
                  {compactMatrix ? '紧急优先' : urgencySort ? '恢复默认排序' : '按紧急程度排序'}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {rangeTruncated ? <p className="muted" role="status">供需明细表的观察范围超过矩阵容量；当前矩阵仅保留 {displayDate(from)} 至 {displayDate(to)}。完整范围仍保留在供需明细表。</p> : null}
        {matrix.truncated ? <p className="muted" role="status">当前显示 {rows.length} / {matrix.totalRowCount} 个组合{urgencySort ? '，已优先显示最紧急的仓库和产品' : ''}；可筛选大仓或产品查看其余组合。</p> : null}

        {initialMatrixLoading ? <LoadingState message="全盘透视加载中" /> : null}
        {error ? <ErrorState message={lastSyncedAt ? `刷新失败，当前显示上次结果，数据待确认。${error}` : error} /> : null}
        {!loading && !error && !hasRows ? <EmptyState title="暂无可透视组合" /> : null}

        {(hasRows || !initialMatrixLoading) ? (
          <div className="full-matrix-board" id="full-matrix-board" ref={boardRef} style={{ '--matrix-period-width': `${columnWidths.desktop}px`, '--matrix-period-count': periods.length, '--matrix-mobile-period-width': `${mobilePeriodWidth}px` } as CSSProperties}>
                    {compactMatrix ? (<div className="full-matrix-dimension-filters full-matrix-mobile-filters" aria-label="大仓和产品筛选">
                      <ChoiceSelectControl
                        label="大仓"
                        ariaLabel="选择大仓"
                        selectedValues={warehouseIds}
                        options={warehouseOptions}
                        allLabel="全部大仓"
                        allowMultiSelect
                        onSelectedValuesChange={setWarehouseIds}
                      />
                      <ChoiceSelectControl
                        label="产品"
                        ariaLabel="选择产品"
                        selectedValues={productIds}
                        options={productOptions}
                        allLabel="全部产品"
                        allowMultiSelect
                        onSelectedValuesChange={setProductIds}
                      />
                    </div>) : null}
            {matrix.progressMonth && matrix.monthElapsedPct !== undefined ? <div className="full-matrix-time-progress">
              <HelpTip triggerText={`${Number(matrix.progressMonth.slice(5))}月已过 ${matrix.monthElapsedPct}%`} label={`${Number(matrix.progressMonth.slice(5))}月已过 ${matrix.monthElapsedPct}%：时间与计划进度说明`} content="时间进度按北京时间计算，含今天；订单进度比较该列完整日期内的有效计划份额与已登记订单，含未来出货订单，不代表实际提货。未下单不是计划偏高的判断；卡片内计划余量另按剩余量重分配。" />
              <div role="progressbar" aria-label={`${Number(matrix.progressMonth.slice(5))}月时间进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={matrix.monthElapsedPct} className="full-matrix-progress-track">
                <span style={{ width: `${matrix.monthElapsedPct}%` }} />
              </div>
            </div> : null}
            <div className="full-matrix-mobile-caption">
              <strong>期末余量（吨）</strong>
              <span className="full-matrix-mobile-help">状态说明<HelpTip label="状态说明" content={<>{LEGEND_DEFINITIONS.map(({ status, standard }) => <p key={status}>{statusLabel(status)}：{standard}</p>)}<p>计划风险：{PLAN_RISK_DEFINITION}</p></>} /></span>
            </div>
            <div className="full-matrix-legend">
              <span className="full-matrix-legend__items" role="group" aria-label="颜色说明">
                <span className="full-matrix-legend__label">状态</span>
                {LEGEND_DEFINITIONS.map(({ status, standard }) => (
                  <LegendStatusItem key={status} status={status} standard={standard} />
                ))}
                <HelpTip triggerText="计划风险" label="计划风险说明" content={PLAN_RISK_DEFINITION} />
                <HelpTip label="周计划落实口径" content="按本列日期，将已登记订单与完整计划的周份额比较，随计划放大设置更新。未下单不代表计划偏高；计划和订单变动后各周重新计算，不是历史快照。库存卡片中的计划余量另按剩余量重分配，可能与上方未下单量不同。" />
              </span>
            </div>
            <MatrixTable wrapClassName="full-matrix-scroll" tableClassName="full-matrix-table" ariaLabel="全盘透视矩阵">
              <colgroup>
                <col style={{ width: 164 }} />
                {periods.map((period) => <col key={period.key} />)}
              </colgroup>
              <thead>
                <tr>
                  <th className="full-matrix-sticky full-matrix-sticky--identity" rowSpan={2} scope="col" aria-label="大仓 · 产品">
                    {!compactMatrix ? (<div className="full-matrix-dimension-filters full-matrix-desktop-filters" aria-label="大仓和产品筛选">
                      <ChoiceSelectControl
                        label="大仓"
                        ariaLabel="选择大仓"
                        selectedValues={warehouseIds}
                        options={warehouseOptions}
                        allLabel="全部大仓"
                        allowMultiSelect
                        onSelectedValuesChange={setWarehouseIds}
                      />
                      <ChoiceSelectControl
                        label="产品"
                        ariaLabel="选择产品"
                        selectedValues={productIds}
                        options={productOptions}
                        allLabel="全部产品"
                        allowMultiSelect
                        onSelectedValuesChange={setProductIds}
                      />
                    </div>) : null}
                    <span className="full-matrix-mobile-identity-label">仓库 / 产品</span>
                  </th>
                  {periods.map((period) => (
                    <th
                      aria-label={periodHeaderAccessibleLabel(period, matrix.grain)}
                      className="full-matrix-period-heading"
                      key={period.key}
                      scope="col"
                    >
                      <span className="full-matrix-period-heading__line">
                        <FormulaValue label="周期" formula={fullMatrixFormula.period}>
                          <span className="full-matrix-week-badge">{periodWeekLabel(period)}</span>
                        </FormulaValue>
                        <FormulaValue label={matrix.grain === 'day' ? '星期' : '日期范围'} formula={fullMatrixFormula.period}>
                          <span className="full-matrix-period-date-label">{periodDateLabel(period, matrix.grain)}</span>
                        </FormulaValue>
                      </span>
                    </th>
                  ))}
                </tr>
                <tr>
                  {periods.map((period) => {
                    const summary = periodSummaries[period.key]
                    return (
                      <th className="full-matrix-period-status" key={`${period.key}-status`} scope="col">
                        <span className={`full-matrix-period-status__pill full-matrix-period-status__pill--${summary.tone}`}>
                          {summary.label}
                        </span>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.rowKey}>
                    <th className="full-matrix-dimension full-matrix-sticky full-matrix-sticky--identity" scope="row">
                      <strong className="full-matrix-dimension__warehouse">
                        <Warehouse aria-hidden="true" size={14} />
                        <span title={row.warehouseName}>{row.warehouseName}</span>
                      </strong>
                      <span className="full-matrix-dimension__product">
                        <span title={row.productName}>{row.productName}</span>
                        <FormulaValue label="当前库存" formula={fullMatrixFormula.currentInventory} className="full-matrix-dimension__stock">
                          {ton(row.currentInventoryQtyTon)}吨
                        </FormulaValue>
                      </span>
                    </th>
                    {periods.map((period) => {
                      const cell = row.cells[period.key]
                      if (!cell) return <td key={period.key} className="full-matrix-empty">-</td>
                      const balanceQty = n(cell.projectedBalanceQtyTon)
                      const isRecordedInventoryBalance = isRecordedInventoryBalanceCell(row, cell)
                      const projectedBalanceLabel = isRecordedInventoryBalance
                        ? ton(cell.projectedBalanceQtyTon)
                        : forecastBalanceLabel(cell.projectedBalanceQtyTon)
                      const endingBalanceLabel = isRecordedInventoryBalance ? '日终实绩' : '期末余量'
                      const visibleStatus = matrix.transitSnapshotAvailable === false || row.projectionAvailable === false || cell.projectedBalanceQtyTon === null ? 'pending' : cardStatus(cell.status)
                      const inboundLabel = inboundLabelText(cell)
                      const stockoutLabel = stockoutLabelText(cell, shortDate)
                      const balanceDelta = signedBalanceDelta(cell)
                      const alertMatch = alertKind ? alertMatchesCell(alertKind, cell) : false
                      return (
                        <td key={period.key}>
                          <div className="full-matrix-period-group">
                            <PeriodPlanProgress progress={cell.planProgress} label={`${row.warehouseName} ${row.productName} ${periodDateLabel(period, matrix.grain)}`} />
                          <button
                            className={`full-matrix-cell full-matrix-cell--${visibleStatus}${cell.planRisk === true && visibleStatus !== 'pending' ? ' full-matrix-cell--plan-risk' : ''}${alertKind && !alertMatch ? ' full-matrix-cell--non-alert' : ''}`}
                            data-matrix-alert-match={alertMatch || undefined}
                            id={`matrix-cell-${row.rowKey}-${cell.periodKey}`}
                            type="button"
                            aria-label={[
                              row.productName,
                              row.warehouseName,
                              compactDateRange(cell.periodStart, cell.periodEnd),
                              statusLabel(visibleStatus),
                              `期初 ${forecastBalanceLabel(cell.openingBalanceQtyTon)} 吨`,
                              `订单 ${signedConsumption(cell.customerOrderQtyTon)} 吨`,
                              `计划 ${signedConsumption(cell.uncoveredPlannedQtyTon)} 吨`,
                              `${inboundLabel} ${signedInbound(cell.inboundQtyTon)} 吨`,
                              `${endingBalanceLabel} ${projectedBalanceLabel} 吨`,
                              `可撑 ${runwayText(cell.runwayDays, cell.runwayCensored)}`,
                              ...(cell.planRisk === true && visibleStatus !== 'pending' ? ['计划风险：仅订单可覆盖，加入剩余计划后有缺口'] : []),
                              ...(cell.intraPeriodStockoutDate ? [stockoutLabel] : []),
                            ].join(' · ')}
                            onClick={() => setSelected({ row, cell })}
                          >
                            {compactMatrix ? <span className="full-matrix-cell__compact" aria-hidden="true">
                              <strong>{projectedBalanceLabel}</strong>
                              {isRecordedInventoryBalance ? <small>日终实绩</small> : null}
                              {cell.planRisk === true && visibleStatus !== 'pending' ? <small className="full-matrix-cell__plan-risk-label">计划风险</small> : null}
                              <span>{visibleStatus === 'pending' || visibleStatus === 'missing'
                                ? (visibleStatus === 'pending' && isRecordedInventoryBalance ? '预测待确认' : statusLabel(visibleStatus))
                                : <>{visibleStatus === 'ok' ? '' : `${statusLabel(visibleStatus)} · `}<span className="full-matrix-cell__compact-runway">可撑 {runwayText(cell.runwayDays, cell.runwayCensored)}</span></>}</span>
                            </span> : null}
                            <span className="full-matrix-cell__headline">
                              <strong className="full-matrix-cell__value">
                                <FormulaValue label="期初库存" formula={fullMatrixFormula.opening}>
                                  {forecastBalanceLabel(cell.openingBalanceQtyTon)}{' '}
                                  <span className="full-matrix-cell__unit">吨</span>
                                </FormulaValue>
                              </strong>
                              <span className="full-matrix-cell__label">期初</span>
                            </span>
                            <span className="full-matrix-cell__rows">
                              <span className="full-matrix-cell__row full-matrix-cell__row--out">
                                <span>订单</span>
                                {n(cell.customerOrderQtyTon) !== 0 && <FormulaValue label="订单消耗" formula={fullMatrixFormula.order} className="full-matrix-cell__flow full-matrix-cell__flow--out">
                                  <span>{signedConsumption(cell.customerOrderQtyTon)}</span>
                                </FormulaValue>}
                              </span>
                              <span className="full-matrix-cell__row full-matrix-cell__row--out">
                                <span>计划余量</span>
                                {n(cell.uncoveredPlannedQtyTon) !== 0 && <FormulaValue label="计划消耗" formula={fullMatrixFormula.plan} className="full-matrix-cell__flow full-matrix-cell__flow--out">
                                  <span>{signedConsumption(cell.uncoveredPlannedQtyTon)}</span>
                                </FormulaValue>}
                              </span>
                              <span className="full-matrix-cell__row full-matrix-cell__row--in">
                                <span>入仓</span>
                                {n(cell.inboundQtyTon) !== 0 && <FormulaValue label="入仓补充" formula={fullMatrixFormula.inbound} className="full-matrix-cell__flow full-matrix-cell__flow--in">
                                  <span>{signedInbound(cell.inboundQtyTon)}</span>
                                </FormulaValue>}
                              </span>
                            </span>
                            <span className="full-matrix-cell__footer">
                              {cell.planRisk === true && visibleStatus !== 'pending' ? <span className="full-matrix-cell__plan-risk-label">计划风险</span> : null}
                              {stockoutLabel ? (
                                <span className="full-matrix-cell__stockout">{stockoutLabel}</span>
                              ) : (
                                <FormulaValue label="可撑天数" formula={fullMatrixFormula.runway} className="full-matrix-cell__runway">
                                  可撑 {runwayText(cell.runwayDays, cell.runwayCensored)}
                                </FormulaValue>
                              )}
                            </span>
                            <span className="full-matrix-cell__row full-matrix-cell__ending">
                              <span className="full-matrix-cell__ending-label">
                                {isRecordedInventoryBalance ? '日终实绩' : '期末'}
                                <i aria-label={balanceDelta.label}>{balanceDelta.icon}</i>
                              </span>
                              <FormulaValue label={endingBalanceLabel} formula={fullMatrixFormula.ending} className={balanceQty < 0 ? 'full-matrix-cell__num--neg' : undefined}>
                                <span>{projectedBalanceLabel}</span>
                              </FormulaValue>
                            </span>
                          </button>
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </MatrixTable>
          </div>
        ) : null}
      </Stack>

      <DrillDrawer
        open={Boolean(selected)}
        title={selected ? `单元格明细 · ${periodWeekLabel({
          key: selected.cell.periodKey,
          label: selected.cell.periodLabel,
          start: selected.cell.periodStart,
          end: selected.cell.periodEnd,
        })} · ${compactDateRange(selected.cell.periodStart, selected.cell.periodEnd)}` : '单元格明细'}
        header={selected ? (
          <div className="full-matrix-drawer-heading">
            <span className="full-matrix-drawer-heading__eyebrow">
              单元格明细 · {periodWeekLabel({
                key: selected.cell.periodKey,
                label: selected.cell.periodLabel,
                start: selected.cell.periodStart,
                end: selected.cell.periodEnd,
              })} · {compactDateRange(selected.cell.periodStart, selected.cell.periodEnd)}
            </span>
            <h2>{selected.row.productName}</h2>
            <span className="full-matrix-drawer-heading__meta">
              <Warehouse aria-hidden="true" size={18} />
              {selected.row.warehouseName}
            </span>
          </div>
        ) : undefined}
        onClose={() => {
          setSelected(null)
          setDetail(null)
          setDetailError('')
          setDetailLoading(false)
        }}
      >
        {selected ? (
          <Stack>
            <div className="full-matrix-drawer-summary">
              <span>
                <small>期初</small>
                <strong className="full-matrix-drawer-summary__opening">{forecastBalanceLabel(selected.cell.openingBalanceQtyTon)}</strong>
              </span>
              <ArrowRight aria-hidden="true" size={24} />
              <span>
                <small>期末</small>
                <strong className={`full-matrix-drawer-summary__ending${n(selected.cell.projectedBalanceQtyTon) < 0 ? ' full-matrix-drawer-summary__danger' : ''}`}>
                  {forecastBalanceLabel(selected.cell.projectedBalanceQtyTon)}
                </strong>
              </span>
              <span>
                <small>可撑</small>
                <strong className="full-matrix-drawer-summary__runway">{runwayText(selected.cell.runwayDays, selected.cell.runwayCensored)}</strong>
              </span>
            </div>
            {selected.cell.planRisk === true && matrix.transitSnapshotAvailable !== false && selected.row.projectionAvailable !== false ? <div className="full-matrix-plan-risk-detail" role="status">
              <strong>计划风险</strong>
              <span>仅订单可覆盖，加入剩余计划后有缺口。请核实后续需求是否落实，再安排补货。</span>
              <span>仅订单期末 {forecastBalanceLabel(selected.cell.orderOnlyProjectedBalanceQtyTon)} 吨 · 含计划期末 {forecastBalanceLabel(selected.cell.projectedBalanceQtyTon)} 吨</span>
            </div> : null}
            <PeriodPlanProgress progress={selected.cell.planProgress} label="本期" details />
            {detailLoading ? <LoadingState message="单元格明细加载中" /> : null}
            {detailError ? <ErrorState message={detailError} /> : null}
            {detail ? (
              <Section className="full-matrix-source-stack" title="本期增减来源">
                <MatrixSourceSection title="订单" subtitle="消耗" total={signedConsumption(selected.cell.customerOrderQtyTon)}>
                  {detail.orders.length ? (
                    <div className="full-matrix-order-list" role="list" aria-label="订单明细列表">
                      {detail.orders.map((order) => (
                        <article className="full-matrix-order-list__item" key={order.id} role="listitem">
                          <span className="full-matrix-order-list__main">
                            <strong>{order.customerName}</strong>
                            <small>{order.id} · {statusText(order.source)} · {remarkText(order.remark)}</small>
                          </span>
                          <span>
                            <small>订单日期</small>
                            <strong>{displayDate(order.outboundDate)}</strong>
                          </span>
                          <span>
                            <small>订单量</small>
                            <strong>{ton(order.qtyTon)} 吨</strong>
                          </span>
                          <span>
                            <small>到港</small>
                            <strong>{compactDateSummary(detail.shipments.map((shipment) => shipment.eta))}</strong>
                          </span>
                          <span>
                            <small>入仓</small>
                            <strong>{compactDateSummary(detail.shipments.map((shipment) => shipment.inboundDate))}</strong>
                          </span>
                        </article>
                      ))}
                    </div>
                  ) : <p className="full-matrix-source-empty">本周期无订单消耗</p>}
                </MatrixSourceSection>
                <MatrixSourceSection title="计划" subtitle="消耗" total={signedConsumption(selected.cell.uncoveredPlannedQtyTon)}>
                  {detail.plans.length ? detail.plans.map((plan) => (
                    <div className="full-matrix-source-row" key={plan.splitId}>
                      <span>
                        <strong>{plan.customerName ?? plan.customerId}</strong>
                        <small>{plan.planId}</small>
                        <small>{PLAN_MODEL_LABELS[plan.planModel ?? planModel]}分摊 · {periodWeekLabel({
                          key: selected.cell.periodKey,
                          label: selected.cell.periodLabel,
                          start: selected.cell.periodStart,
                          end: selected.cell.periodEnd,
                        })}</small>
                        <small>{displayDateRange(plan.periodStart, plan.periodEnd)}</small>
                      </span>
                      <strong>{signedConsumption(plan.periodPlannedQtyTon)}</strong>
                    </div>
                  )) : <p className="full-matrix-source-empty">本周期无计划尾段</p>}
                </MatrixSourceSection>
                <MatrixSourceSection title="入仓" subtitle="到货" tone="inbound" total={signedInbound(selected.cell.inboundQtyTon)}>
                  {selected.cell.inboundQtyTon === null ? (
                    <p className="full-matrix-source-empty">预计到货待确认</p>
                  ) : n(selected.cell.inboundQtyTon) === 0 ? (
                    <p className="full-matrix-source-empty">
                      本周期无到货 · 可安排船期补充
                    </p>
                  ) : null}
                  {detail.shipments.length ? detail.shipments.map((shipment) => (
                    <div className="full-matrix-source-row" key={shipment.id}>
                      <span>
                        <strong>{shipment.shipmentCode}</strong>
                        <small>{displayDate(shipment.inboundDate)} 入仓 · ETA {displayDate(shipment.eta)} · {statusText(shipment.status)}</small>
                        <small>{remarkText(shipment.remark)}</small>
                      </span>
                      <strong>{signedInbound(shipment.quantityTon)}</strong>
                    </div>
                  )) : null}
                </MatrixSourceSection>
                {detail.inventories.length ? (
                  <div className="full-matrix-inventory-strip" aria-label="库存快照">
                    <span>库存快照</span>
                    <strong>{ton(detail.inventories[0].onHandQtyTon)} 吨</strong>
                    <small>库存有效日期 {displayDate(detail.inventories[0].balanceDate)} · 来源 {detail.inventories[0].updateSource}</small>
                  </div>
                ) : null}
              </Section>
            ) : null}
            <PageActions>
              {onOpenShortage ? <Button icon={<ClipboardList size={15} />} onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                查看缺口明细
              </Button> : null}
              {onOpenTrend ? <Button icon={<BarChart3 size={15} />} onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                看 SKU 时间线
              </Button> : null}
            </PageActions>
          </Stack>
        ) : null}
      </DrillDrawer>
      <DrillDrawer
        open={Boolean(summaryDrawer)}
        title={summaryDrawer?.title ?? '全盘透视摘要'}
        onClose={() => setSummaryDrawer(null)}
      >
        {summaryDrawer ? (
          <Stack>
            <div className="summary-drill-note">
              <strong>{summaryDrawer.title}</strong>
              <p>{summaryDrawer.description}</p>
            </div>
            <DataTable
              ariaLabel={`${summaryDrawer.title}明细`}
              empty="当前筛选下没有匹配组合"
              rows={summaryDrawer.rows.slice(0, 20) as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'product', title: 'SKU', width: 'identity', render: (row) => String((row as unknown as FullMatrixRow).productName) },
                { key: 'warehouse', title: '大仓', width: 'identity', render: (row) => String((row as unknown as FullMatrixRow).warehouseName) },
                { key: 'current', title: '当前库存', width: 'quantity', render: (row) => `${ton((row as unknown as FullMatrixRow).currentInventoryQtyTon)} 吨` },
                { key: 'lowest', title: '最低期末', width: 'quantity', render: (row) => `${forecastBalanceLabel((row as unknown as FullMatrixRow).lowestProjectedBalanceQtyTon)} 吨` },
                { key: 'date', title: summaryDrawer.dateKind === 'stockout' ? '最早断货日' : '最早风险日', width: 'date', render: (row) => displayDate(summaryDrawer.dateKind === 'stockout' ? stockoutDate(row as unknown as FullMatrixRow) : (row as unknown as FullMatrixRow).earliestRiskDate) },
              ]}
            />
            <PageActions>
              {onOpenShortage ? <Button
                disabled={!summaryContext}
                icon={<ClipboardList size={15} />}
                onClick={() => {
                  if (summaryContext) onOpenShortage(summaryContext.context)
                }}
              >
                查看缺口明细
              </Button> : null}
              {onOpenTrend ? <Button
                disabled={!summaryContext}
                icon={<BarChart3 size={15} />}
                onClick={() => {
                  if (summaryContext) onOpenTrend(summaryContext.context)
                }}
              >
                看 SKU 时间线
              </Button> : null}
              <Button
                disabled={!summaryContext}
                onClick={() => {
                  if (!summaryContext) return
                  setSelected({ row: summaryContext.row, cell: summaryContext.cell })
                  setSummaryDrawer(null)
                }}
              >
                查看单元格明细
              </Button>
            </PageActions>
          </Stack>
        ) : null}
      </DrillDrawer>
    </>
  )

  if (embedded) {
    return (
      <section className="full-matrix-page workbench-lens workbench-lens--matrix" aria-label="矩阵视角">
        {content}
      </section>
    )
  }

  return (
    <Page
      title="全盘透视"
      className="full-matrix-page"
      action={syncStatus}
    >
      {content}
    </Page>
  )
}
