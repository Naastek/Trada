import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowRight, BarChart3, CalendarClock, ClipboardList, TrendingDown, Warehouse } from 'lucide-react'
import { requestErrorMessage, requestJson, STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import type { AppData, User } from '../../types'
import { DrillDrawer } from '../../components/DrillDrawer'
import { Button, ChoiceSelectField, DataSyncStatus, DataTable, Field, FormulaValue, MatrixTable, Page, PageActions, Panel, Section, SegmentedControl, Stack, SwitchField } from '../../components/Primitives'
import { FloatingPopover } from '@trada/ui/floating'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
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
  orderHorizon: string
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
  availableQtyTon: string
  allocatedQtyTon: string
  frozenQtyTon: string
  safetyStockQtyTon: string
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
  { status: 'missing', standard: '周期内任一天余量为负、期末余量为负，或库存可撑 0 天及以下，表示已经耗尽或当天断货。' },
]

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

function daysUntilLabel(date: string | null | undefined) {
  if (!date) return '不断货'
  const today = new Date(`${todayLocalDate()}T00:00:00.000Z`)
  const target = new Date(`${date}T00:00:00.000Z`)
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000)
  if (!Number.isFinite(diffDays)) return displayDate(date)
  if (diffDays === 0) return '今天'
  return diffDays > 0 ? `${diffDays} 天后` : `已过 ${Math.abs(diffDays)} 天`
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
  currentInventory: '当前库存 = 当前产品在该港口大仓的可用库存快照。',
  highRisk: '高风险 = 当前筛选范围内状态为高风险或断供的产品 × 大仓组合数量。',
  followRisk: '风险 = 当前筛选范围内需 30 天内跟进的产品 × 大仓组合数量。',
  earliestStockout: '最早断货 = 当前筛选范围内逐日预测余量首次为负的日期，包括周中断货后又补足的情况。',
  lowestBalance: '最低期末 = 当前筛选范围内所有周期期末余量的最小值。',
  comboCount: '组合数 = 当前筛选范围内产品 × 港口大仓组合数量。',
  opening: '期初库存 = 上周期期末余量；首周期从各仓 SKU 有效日日终可用量逐日推演，缺少基线时待确认。',
  order: '订单消耗 = 本周期已发布客户订单吨数合计。',
  plan: '计划消耗 = 当前计划口径下未被订单接管的计划需求吨数。',
  inbound: '入仓补充 = 本周期预计入仓可发货船期吨数合计。',
  ending: '期末余量 = 期初库存 + 入仓补充 - 订单消耗 - 计划消耗。',
  runway: '可撑天数从本列起算日（首列取筛选开始日）算到后续首次断货，按逐日订单、计划和入仓推演。≥ 表示截至观察结束仍未断货，仅为已确认的天数下限；资料缺失显示 —。',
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
  const [from, setFrom] = useState(() => initialInspectionContext.context.from ?? todayLocalDate())
  const [to, setTo] = useState(() => initialInspectionContext.context.to ?? addDays(todayLocalDate(), 41))
  const [grain, setGrain] = useState<'week' | 'day'>(() => initialInspectionContext.context.grain ?? 'week')
  const [rangeTruncated, setRangeTruncated] = useState(() => initialInspectionContext.truncated)
  const [riskOnly, setRiskOnly] = useState(false)
  const [productIds, setProductIds] = useState<string[]>(() => initialInspectionContext.context.productIds ?? [])
  const [warehouseIds, setWarehouseIds] = useState<string[]>(() => initialInspectionContext.context.warehouseIds ?? [])
  const [selected, setSelected] = useState<{ row: FullMatrixRow; cell: FullMatrixCell } | null>(null)
  const [summaryDrawer, setSummaryDrawer] = useState<SummaryDrawerState | null>(null)
  const [detail, setDetail] = useState<FullMatrixDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [recalculating, setRecalculating] = useState(false)
  const [recalculationError, setRecalculationError] = useState('')
  const calculationVersionRef = useRef<string | null>(null)
  const didWriteSharedInspectionContextRef = useRef(false)
  const customerIds = useMemo(() => {
    const explicitCustomerIds = validUrlCustomerIds(data.customers)
    if (explicitCustomerIds.length) return explicitCustomerIds
    if (initialInspectionContext.context.customerIds !== undefined) return initialInspectionContext.context.customerIds
    return defaultMatrixCustomerIds(data.customers, user)
  }, [data.customers, initialInspectionContext.context.customerIds, user])
  const query = useMemo(() => buildQuery({
    from,
    to,
    grain,
    riskOnly,
    productIds,
    warehouseIds,
    customerIds,
    planModel,
  }), [customerIds, from, grain, planModel, productIds, riskOnly, to, warehouseIds])
  const { data: matrix, loading, error, reload, lastSyncedAt } = useInspectionData<FullMatrixResponse>(`/api/inspection/full-matrix?${query}`, emptyMatrix)
  const periods = useMemo(() => matrix.periods ?? [], [matrix.periods])
  const rows = useMemo(() => matrix.rows ?? [], [matrix.rows])
  const hasRows = rows.length > 0
  const initialMatrixLoading = loading && !hasRows
  const summary = matrix.summary ?? emptyMatrix.summary
  const hasUnknownProjection = matrix.transitSnapshotAvailable === false || rows.some((row) => row.projectionAvailable === false || row.lowestProjectedBalanceQtyTon === null)
  const matrixVersion = calculationVersionKey(matrix)
  const lowestRow = useMemo(
    () => [...rows].filter((row) => row.lowestProjectedBalanceQtyTon !== null).sort(compareLowestBalance)[0] ?? null,
    [rows],
  )
  const earliestStockoutRow = useMemo(
    () => summary.earliestStockoutDate
      ? rows.find((row) => stockoutDate(row) === summary.earliestStockoutDate) ?? null
      : null,
    [rows, summary.earliestStockoutDate],
  )
  const highRiskCount = summary.p0p1ComboCount
  const followRiskCount = Math.max(0, summary.riskComboCount - highRiskCount)
  const periodLabel = periods.length === 0
    ? '0 周'
    : grain === 'week'
      ? `${periods.length} 周`
      : `${periods.length} 天`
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
    requestJson<FullMatrixDetailResponse>(`/api/inspection/full-matrix-detail?${params}`)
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
      loading={loading}
      onRetry={() => void refreshSharedPlanData()}
    />
  ), [error, lastSyncedAt, loading, refreshSharedPlanData])

  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  const content = (
    <>
      <Stack>
        {matrix.calculationFreshness?.status === 'stale' ? (
          <div className="stoka-plan-scenario-notice" role="status">
            <strong>计划已更新，需要刷新预警</strong>
            <span>当前矩阵按已保存的计划放大比例计算；预警需基于同一口径重新生成。</span>
            {canRecalculate ? <Button disabled={recalculating} onClick={() => void recalculateBaseline()}>{recalculating ? '正在更新预警' : '更新计划预警'}</Button> : <span>请联系有计算权限的同事更新。</span>}
          </div>
        ) : null}
        {recalculationError ? <ErrorState message={recalculationError} /> : null}
        {matrix.transitSnapshotAvailable === false ? <p className="muted" role="status">缺少当前在途快照，预计到货及预测库存余额待确认。</p> : null}
        <section className="full-matrix-overview" aria-label="全盘透视摘要">
          <div className="full-matrix-overview__metrics">
            <button
              aria-label={`风险组合，${summary.riskComboCount}，查看明细`}
              className="full-matrix-overview__metric full-matrix-overview__metric--risk"
              type="button"
              onClick={() => openSummaryDrawer('风险组合', '按当前订单、计划和到货预测，存在断货风险的组合。', rows.filter((row) => row.hasRisk), (cell) => cell.status !== 'covered' && cell.status !== 'none')}
            >
              <span className="full-matrix-overview__label">
                <AlertTriangle aria-hidden="true" size={16} />
                风险组合
              </span>
              <strong>
                <FormulaValue label="高风险" formula={fullMatrixFormula.highRisk}>
                  <span>{highRiskCount}</span>
                </FormulaValue>
                <small>高风险</small>
                <FormulaValue label="风险" formula={fullMatrixFormula.followRisk}>
                  <span>{followRiskCount}</span>
                </FormulaValue>
                <small>风险</small>
              </strong>
              <em>高风险需优先 · 风险 30 天内跟进</em>
            </button>
            <button
              aria-label={`最早断货，${hasUnknownProjection ? '待确认' : summary.earliestStockoutDate ? displayDate(summary.earliestStockoutDate) : '不断货'}，查看明细`}
              className="full-matrix-overview__metric full-matrix-overview__metric--calendar"
              type="button"
              onClick={() => openSummaryDrawer(
                '最早断货',
                '观察范围内逐日预测曾出现负余量的组合。',
                rows.filter((row) => stockoutDate(row)).sort((left, right) => String(stockoutDate(left)).localeCompare(String(stockoutDate(right)))),
                (cell) => Boolean(cell.intraPeriodStockoutDate),
                'stockout',
              )}
            >
              <span className="full-matrix-overview__label">
                <CalendarClock aria-hidden="true" size={16} />
                最早断货
              </span>
              <strong>
                <FormulaValue label="最早断货" formula={fullMatrixFormula.earliestStockout}>
                  <span>{hasUnknownProjection ? '待确认' : summary.earliestStockoutDate ? shortDate(summary.earliestStockoutDate) : '—'}</span>
                </FormulaValue>
                <small>{hasUnknownProjection ? '资料不完整' : daysUntilLabel(summary.earliestStockoutDate)}</small>
              </strong>
              <em>{hasUnknownProjection ? '部分库存基线待确认' : earliestStockoutRow ? `${earliestStockoutRow.productName} · ${earliestStockoutRow.warehouseName}` : summary.earliestStockoutDate ? '断货组合待确认' : '当前筛选范围内不断货'}</em>
            </button>
            <button
              aria-label={`最低期末，${hasUnknownProjection ? '待确认' : summary.lowestProjectedBalanceQtyTon ? `${ton(summary.lowestProjectedBalanceQtyTon)} 吨` : '无'}，查看明细`}
              className="full-matrix-overview__metric full-matrix-overview__metric--balance"
              type="button"
              onClick={() => openSummaryDrawer('最低期末', '期末余量最低的组合，用于判断最容易断供的位置。', [...rows].sort(compareLowestBalance))}
            >
              <span className="full-matrix-overview__label">
                <TrendingDown aria-hidden="true" size={16} />
                最低期末
              </span>
              <strong>
                <FormulaValue label="最低期末" formula={fullMatrixFormula.lowestBalance}>
                  <span>{hasUnknownProjection ? '待确认' : summary.lowestProjectedBalanceQtyTon ? ton(summary.lowestProjectedBalanceQtyTon) : '—'}</span>
                </FormulaValue>
                <small>吨</small>
              </strong>
              <em>{lowestRow ? `${lowestRow.productName} · ${lowestRow.warehouseName}` : '暂无组合'}</em>
            </button>
          </div>
          <button
            aria-label={`观察周期，${periodLabel}，查看明细`}
            className="full-matrix-overview__range"
            type="button"
            onClick={() => openSummaryDrawer('观察周期', `${displayDate(matrix.from)} 至 ${displayDate(matrix.to)}，当前按${grain === 'week' ? '周' : '日'}查看。`, rows)}
          >
            <span>范围</span>
            <strong>观察 {periodLabel} <i>组合 {summary.comboCount}</i></strong>
            <small>
              <FormulaValue label="观察周期" formula={fullMatrixFormula.period}>
                {matrix.from && matrix.to ? `${shortDate(matrix.from)}-${shortDate(matrix.to)}` : '暂无日期'}
              </FormulaValue>
              {' · '}
              <FormulaValue label="组合数" formula={fullMatrixFormula.comboCount}>
                口径 {matrix.planModelLabel ?? PLAN_MODEL_LABELS[planModel]}
              </FormulaValue>
            </small>
          </button>
        </section>

        <div id="full-matrix-filters-panel">
          <Panel title="筛选" titleHint="期末余量 = 库存 + 入仓 − 需求。" hint={`当前口径：${matrix.planModelLabel ?? '周线性'}`}>
            <div className="full-matrix-filters" aria-label="全盘透视筛选">
              <div className="full-matrix-filter-grid">
                <Field label="开始" type="date" value={from} onChange={(value) => applyMatrixRange({ from: value })} />
                <Field label="结束" type="date" value={to} onChange={(value) => applyMatrixRange({ to: value })} />
                <ChoiceSelectField
                  label="产品"
                  selectedValues={productIds}
                  options={productOptions}
                  allLabel="全部产品"
                  allowMultiSelect
                  onSelectedValuesChange={setProductIds}
                />
                <ChoiceSelectField
                  label="大仓"
                  selectedValues={warehouseIds}
                  options={warehouseOptions}
                  allLabel="全部大仓"
                  allowMultiSelect
                  onSelectedValuesChange={setWarehouseIds}
                />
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
              </div>
            </div>
          </Panel>
        </div>

        {rangeTruncated ? <p className="muted" role="status">供需明细表的观察范围超过矩阵容量；当前矩阵仅保留 {displayDate(from)} 至 {displayDate(to)}。完整范围仍保留在供需明细表。</p> : null}

        {initialMatrixLoading ? <LoadingState message="全盘透视加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && !hasRows ? <EmptyState title="暂无可透视组合" /> : null}

        {hasRows ? (
          <div className="full-matrix-board" id="full-matrix-board">
            <div className="full-matrix-legend">
              <span className="full-matrix-legend__items" role="group" aria-label="颜色说明">
                <span className="full-matrix-legend__label">状态</span>
                {LEGEND_DEFINITIONS.map(({ status, standard }) => (
                  <LegendStatusItem key={status} status={status} standard={standard} />
                ))}
              </span>
            </div>
            <MatrixTable wrapClassName="full-matrix-scroll" tableClassName="full-matrix-table" ariaLabel="全盘透视矩阵">
              <thead>
                <tr>
                  <th className="full-matrix-sticky full-matrix-sticky--identity" rowSpan={2}>大仓 · 产品</th>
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
                        <span>{row.warehouseName}</span>
                      </strong>
                      <span className="full-matrix-dimension__product">
                        <span>{row.productName}</span>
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
                      return (
                        <td key={period.key}>
                          <button
                            className={`full-matrix-cell full-matrix-cell--${visibleStatus}`}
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
                              ...(cell.intraPeriodStockoutDate ? [stockoutLabel] : []),
                            ].join(' · ')}
                            onClick={() => setSelected({ row, cell })}
                          >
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
                                <FormulaValue label="订单消耗" formula={fullMatrixFormula.order}>
                                  <span>{signedConsumption(cell.customerOrderQtyTon)}</span>
                                </FormulaValue>
                              </span>
                              <span className="full-matrix-cell__row full-matrix-cell__row--out">
                                <span>计划</span>
                                <FormulaValue label="计划消耗" formula={fullMatrixFormula.plan}>
                                  <span>{signedConsumption(cell.uncoveredPlannedQtyTon)}</span>
                                </FormulaValue>
                              </span>
                              <span className="full-matrix-cell__row">
                                <span>入仓</span>
                                <FormulaValue label="入仓补充" formula={fullMatrixFormula.inbound} className="full-matrix-cell__num--in">
                                  <span>{signedInbound(cell.inboundQtyTon)}</span>
                                </FormulaValue>
                              </span>
                              <span className="full-matrix-cell__row full-matrix-cell__ending">
                                <span>{isRecordedInventoryBalance ? '日终实绩' : '期末'}</span>
                                <FormulaValue label={endingBalanceLabel} formula={fullMatrixFormula.ending} className={balanceQty < 0 ? 'full-matrix-cell__num--neg' : undefined}>
                                  <span>{projectedBalanceLabel}</span>
                                  <i aria-label={balanceDelta.label}>{balanceDelta.icon}</i>
                                </FormulaValue>
                              </span>
                            </span>
                            <span className="full-matrix-cell__footer">
                              <FormulaValue label="可撑天数" formula={fullMatrixFormula.runway} className="full-matrix-cell__runway">
                                <i aria-hidden="true" />可撑 {runwayText(cell.runwayDays, cell.runwayCensored)}
                              </FormulaValue>
                              {cell.intraPeriodStockoutDate ? (
                                <span className="full-matrix-cell__stockout">{stockoutLabel}</span>
                              ) : null}
                            </span>
                          </button>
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
                    <strong>{ton(detail.inventories[0].availableQtyTon)} 吨</strong>
                    <small>可用 · 账面 {ton(detail.inventories[0].onHandQtyTon)} 吨 · 冻结 {ton(detail.inventories[0].frozenQtyTon)} 吨</small>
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
