import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, BarChart3, ClipboardList, RefreshCw, Warehouse } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import type { AppData, User } from '../../types'
import { DrillDrawer } from '../../components/DrillDrawer'
import { Button, ChoiceSelectField, DataTable, Field, InfoPopover, MatrixTable, Page, PageActions, Panel, SegmentedControl, Stack, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { DEFAULT_PLAN_MODEL, PLAN_MODEL_LABELS, type PlanModel } from '../../planModel'
import {
  activeCustomers,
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
type MatrixCardStatus = 'ok' | 'risk' | 'critical' | 'missing'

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
  openingBalanceQtyTon: string
  inboundQtyTon: string
  inboundEvents?: FullMatrixInboundEvent[]
  intraPeriodLowestBalanceQtyTon?: string
  intraPeriodStockoutDate?: string | null
  intraPeriodStockoutGapQtyTon?: string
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
  netChangeQtyTon: string
  projectedBalanceQtyTon: string
  runwayDays: number | null
}

type FullMatrixRow = {
  rowKey: string
  customerId: string
  customerName: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  currentInventoryQtyTon: string
  dailyConsumptionQtyTon: string
  currentRunwayDays: number | null
  lowestProjectedBalanceQtyTon: string
  earliestRiskDate: string | null
  nearestRiskLevel: string | null
  hasRisk: boolean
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
    customerId: string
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
  }[status]
}

// 与服务端 statusFromCell 的折叠标准保持一致，图例气泡可见
const LEGEND_DEFINITIONS: Array<{ status: MatrixCardStatus; standard: string }> = [
  { status: 'ok', standard: '周期内逐日余量与期末余量都不为负；若存在消耗速率，库存可撑超过 30 天，没有补货缺口和未处理预警。' },
  { status: 'risk', standard: '出现补货缺口、未处理预警，或库存可撑 8-30 天，表示 30 天内可能断货，需要跟进。' },
  { status: 'critical', standard: '补货缺口需要优先处理，或库存可撑 1-7 天，表示 7 天内可能断货。' },
  { status: 'missing', standard: '周期内任一天余量为负、期末余量为负，或库存可撑 0 天及以下，表示已经耗尽或当天断货。' },
]

function shortDate(date: string) {
  return date.slice(5).replace('-', '/')
}

function shortYearDate(date: string) {
  return date.slice(2).replaceAll('-', '/')
}

function compactDateRange(start: string, end: string) {
  return start === end ? shortYearDate(start) : `${shortYearDate(start)}-${shortYearDate(end)}`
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

function periodDateLabel(period: FullMatrixPeriod) {
  return compactDateRange(period.start, period.end)
}

function cellContext(row: FullMatrixRow, cell: FullMatrixCell): FullMatrixContext {
  return {
    customerId: row.customerId,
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
  return `-${ton(Math.abs(amount))}`
}

function signedInbound(value: string | number | null | undefined) {
  const amount = n(value)
  if (amount === 0) return '—'
  return `+${ton(Math.abs(amount))}`
}

function runwayText(days: number | null | undefined) {
  if (days === null || days === undefined || !Number.isFinite(days)) return '—'
  return `${Math.max(0, Math.ceil(days))} 天`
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
  for (const row of rows) {
    const cell = row.cells[periodKey]
    if (!cell) continue
    const visibleStatus = cardStatus(cell.status)
    if (visibleStatus === 'critical' || visibleStatus === 'missing') {
      criticalCount += 1
    } else if (visibleStatus === 'risk') {
      riskCount += 1
    }
  }
  if (criticalCount > 0) return { tone: 'critical', label: `${criticalCount} 项紧急` }
  if (riskCount > 0) return { tone: 'risk', label: `${riskCount} 项风险` }
  return { tone: 'ok', label: '全部充足' }
}

export function FullMatrixPage({
  data,
  planModel = DEFAULT_PLAN_MODEL,
  user,
  onOpenShortage,
  onOpenTrend,
}: {
  data: AppData
  planModel?: PlanModel
  user?: User
  onOpenShortage: (context: FullMatrixContext) => void
  onOpenTrend: (context: FullMatrixContext) => void
}) {
  const defaultManagedCustomerIds = useMemo(
    () => (user?.defaultManagedCustomerIds ?? []).filter((customerId) => data.customers.some((row) => row.id === customerId)),
    [data.customers, user?.defaultManagedCustomerIds],
  )
  const [from, setFrom] = useState(todayLocalDate())
  const [to, setTo] = useState(() => addDays(todayLocalDate(), 41))
  const [grain, setGrain] = useState<'week' | 'day'>('week')
  const [riskOnly, setRiskOnly] = useState(false)
  const [customerIds, setCustomerIds] = useState<string[]>(() => defaultManagedCustomerIds)
  const [productIds, setProductIds] = useState<string[]>([])
  const [warehouseIds, setWarehouseIds] = useState<string[]>([])
  const [selected, setSelected] = useState<{ row: FullMatrixRow; cell: FullMatrixCell } | null>(null)
  const [summaryDrawer, setSummaryDrawer] = useState<SummaryDrawerState | null>(null)
  const [detail, setDetail] = useState<FullMatrixDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const query = useMemo(() => buildQuery({
    from,
    to,
    grain,
    riskOnly,
    customerIds,
    productIds,
    warehouseIds,
    planModel,
  }), [customerIds, from, grain, planModel, productIds, riskOnly, to, warehouseIds])
  const { data: matrix, loading, error, reload } = useApi<FullMatrixResponse>(`/api/inspection/full-matrix?${query}`, emptyMatrix)
  const periods = useMemo(() => matrix.periods ?? [], [matrix.periods])
  const rows = useMemo(() => matrix.rows ?? [], [matrix.rows])
  const hasRows = rows.length > 0
  const initialMatrixLoading = loading && !hasRows
  const summary = matrix.summary ?? emptyMatrix.summary
  const periodLabel = periods.length === 0
    ? '0 周'
    : grain === 'week'
      ? `${periods.length} 周`
      : `${periods.length} 天`
  const periodSummaries = useMemo(
    () => Object.fromEntries(periods.map((period) => [period.key, periodStatusSummary(rows, period.key)])),
    [periods, rows],
  )

  const customerOptions = activeCustomers(data).map((customer) => ({
    value: customer.id,
    label: customer.customer_name,
  }))
  const productOptions = activeProducts(data).map((product) => ({
    value: product.id,
    label: product.product_name,
  }))
  const warehouseOptions = activeWarehouses(data).map((warehouse) => ({
    value: warehouse.id,
    label: formatWarehouseName(warehouse),
  }))

  useEffect(() => {
    setCustomerIds((currentIds) => {
      const validIds = currentIds.filter((customerId) => data.customers.some((row) => row.id === customerId))
      return validIds.length === currentIds.length ? currentIds : validIds
    })
  }, [data.customers])

  useEffect(() => {
    if (!selected) {
      setDetail(null)
      setDetailError('')
      setDetailLoading(false)
      return
    }

    let active = true
    const params = buildQuery({
      customerId: selected.row.customerId,
      productId: selected.row.productId,
      warehouseId: selected.row.warehouseId,
      from: selected.cell.periodStart,
      to: selected.cell.periodEnd,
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
  }, [planModel, selected])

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
  ) {
    setSelected(null)
    setSummaryDrawer({
      title,
      description,
      rows: drawerRows,
      cellForRow: (row) => firstCell(row, matches),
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

  return (
    <Page
      eyebrow="INSPECTION"
      title="全盘透视"
      description="横向扫描客户、SKU、港口大仓在各周期的期初库存、需求、入仓和期末余量。"
      action={(
        <Button disabled={loading} icon={<RefreshCw size={15} />} variant="primary" onClick={() => void reload()}>
          刷新
        </Button>
      )}
    >
      <Stack>
        <StatGrid
          stats={[
            {
              label: '观察周期',
              value: periodLabel,
              description: grain === 'week' ? '周视图' : '日视图',
              onClick: () => openSummaryDrawer('观察周期', `${displayDate(matrix.from)} 至 ${displayDate(matrix.to)}，当前按${grain === 'week' ? '周' : '日'}查看。`, rows),
            },
            {
              label: '透视组合',
              value: summary.comboCount,
              description: matrix.truncated ? `已截取 ${rows.length} / ${matrix.totalRowCount}` : `共 ${matrix.totalRowCount} 个组合`,
              onClick: () => openSummaryDrawer('透视组合', '当前筛选下的客户、SKU、港口大仓组合。', rows),
            },
            {
              label: '风险组合',
              value: summary.riskComboCount,
              tone: summary.riskComboCount > 0 ? 'danger' : 'ok',
              onClick: () => openSummaryDrawer('风险组合', '未来周期存在风险、断供、负余量或预警的组合。', rows.filter((row) => row.hasRisk), (cell) => cell.status !== 'covered' && cell.status !== 'none'),
            },
            {
              label: '高风险组合',
              value: summary.p0p1ComboCount,
              tone: summary.p0p1ComboCount > 0 ? 'danger' : 'ok',
              description: '紧急/高风险状态',
              onClick: () => openSummaryDrawer('高风险组合', '需要优先检查的高风险或断供组合。', rows.filter((row) => row.hasRisk), (cell) => cell.status === 'critical' || cell.status === 'missing' || cell.riskLevel === 'P0' || cell.riskLevel === 'P1'),
            },
            {
              label: '最低期末',
              value: summary.lowestProjectedBalanceQtyTon ? `${ton(summary.lowestProjectedBalanceQtyTon)} 吨` : '-',
              description: '库存+入仓-需求',
              onClick: () => openSummaryDrawer('最低期末', '期末余量最低的组合，用于判断最容易断供的位置。', [...rows].sort((left, right) => n(left.lowestProjectedBalanceQtyTon) - n(right.lowestProjectedBalanceQtyTon))),
            },
            {
              label: '最早断货',
              value: summary.earliestStockoutDate ? displayDate(summary.earliestStockoutDate) : '不断货',
              onClick: () => openSummaryDrawer('最早断货', '最早出现负余量或补货缺口的组合。', rows.filter((row) => row.earliestRiskDate), (cell) => n(cell.projectedBalanceQtyTon) < 0 || n(cell.shortageQtyTon) > 0),
            },
          ]}
        />

        <div id="full-matrix-filters-panel">
          <Panel title="筛选" hint={`当前口径：${matrix.planModelLabel ?? '周线性'}；期末余量=库存+入仓-需求`}>
            <div className="full-matrix-filters">
              <div className="full-matrix-filter-grid">
                <Field label="开始" type="date" value={from} onChange={setFrom} />
                <Field label="结束" type="date" value={to} onChange={setTo} />
                <div className="full-matrix-control">
                  <span>颗粒度</span>
                  <SegmentedControl
                    label="颗粒度"
                    value={grain}
                    options={[
                      { value: 'week', label: '周' },
                      { value: 'day', label: '日' },
                    ]}
                    onChange={(value) => setGrain(value as 'week' | 'day')}
                  />
                </div>
                <label className="full-matrix-toggle">
                  <input type="checkbox" checked={riskOnly} onChange={(event) => setRiskOnly(event.target.checked)} />
                  <span>只看风险</span>
                </label>
                <ChoiceSelectField
                  label="客户"
                  selectedValues={customerIds}
                  options={customerOptions}
                  allLabel="全部客户"
                  allowMultiSelect
                  onSelectedValuesChange={setCustomerIds}
                />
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
              </div>
            </div>
          </Panel>
        </div>

        {initialMatrixLoading ? <Skeleton label="全盘透视加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && !hasRows ? <EmptyState title="暂无可透视组合" /> : null}

        {hasRows ? (
          <div className="full-matrix-board" id="full-matrix-board">
            <div className="full-matrix-legend">
              <span className="full-matrix-legend__items" role="group" aria-label="颜色说明">
                <span className="full-matrix-legend__label">状态</span>
                {LEGEND_DEFINITIONS.map(({ status }) => (
                  <InfoPopover
                    key={status}
                    label="颜色说明"
                    triggerLabel={`${statusLabel(status)}：查看颜色说明`}
                    triggerClassName="full-matrix-legend__item"
                    trigger={(
                      <>
                        <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
                        {statusLabel(status)}
                      </>
                    )}
                  >
                    <span className="full-matrix-legend-detail">
                      {LEGEND_DEFINITIONS.map(({ status: detailStatus, standard }) => (
                        <span key={detailStatus} className="full-matrix-legend-detail__item">
                          <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${detailStatus}`} aria-hidden="true" />
                          <strong>{statusLabel(detailStatus)}</strong>
                          <span>{standard}</span>
                        </span>
                      ))}
                    </span>
                  </InfoPopover>
                ))}
                <span className="full-matrix-legend__separator" aria-hidden="true" />
                <span className="full-matrix-legend__label">读数</span>
                <span className="full-matrix-reading-key"><strong>-</strong> 订单 / 计划 <span>消耗</span></span>
                <span className="full-matrix-reading-key full-matrix-reading-key--inbound"><strong>+</strong> 入仓 <span>到货</span></span>
                <span className="full-matrix-reading-key"><strong>▲</strong><strong>▼</strong> 期末 <span>较期初</span></span>
              </span>
              <span className="full-matrix-legend__formula">期末 = 期初 + 入仓 - 订单 - 计划</span>
            </div>
            <MatrixTable wrapClassName="full-matrix-scroll" tableClassName="full-matrix-table" ariaLabel="全盘透视矩阵">
              <thead>
                <tr>
                  <th className="full-matrix-sticky full-matrix-sticky--identity" rowSpan={3}>客户 / 产品</th>
                  <th className="full-matrix-sticky full-matrix-sticky--warehouse" rowSpan={3}>大仓 / 当前库存</th>
                  {periods.map((period) => (
                    <th className="full-matrix-period-week" key={period.key} scope="col">
                      <span className="full-matrix-week-badge">{periodWeekLabel(period)}</span>
                    </th>
                  ))}
                </tr>
                <tr>
                  {periods.map((period) => (
                    <th className="full-matrix-period-date" key={`${period.key}-date`} scope="col">
                      <span className="full-matrix-period-date-label">{periodDateLabel(period)}</span>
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
                      <strong>{row.customerName}</strong>
                      <span>{row.productName}</span>
                    </th>
                    <td className="full-matrix-warehouse-inventory full-matrix-sticky full-matrix-sticky--warehouse">
                      <strong>{row.warehouseName}</strong>
                      <span>{ton(row.currentInventoryQtyTon)} 吨</span>
                    </td>
                    {periods.map((period) => {
                      const cell = row.cells[period.key]
                      if (!cell) return <td key={period.key} className="full-matrix-empty">-</td>
                      const balanceQty = n(cell.projectedBalanceQtyTon)
                      const visibleStatus = cardStatus(cell.status)
                      const inboundLabel = inboundLabelText(cell)
                      const stockoutLabel = stockoutLabelText(cell, shortDate)
                      return (
                        <td key={period.key}>
                          <button
                            className={`full-matrix-cell full-matrix-cell--${visibleStatus}`}
                            type="button"
                            aria-label={[
                              row.customerName,
                              row.productName,
                              row.warehouseName,
                              compactDateRange(cell.periodStart, cell.periodEnd),
                              statusLabel(visibleStatus),
                              `期初 ${ton(cell.openingBalanceQtyTon)} 吨`,
                              `订单 ${ton(cell.customerOrderQtyTon)} 吨`,
                              `计划 ${ton(cell.uncoveredPlannedQtyTon)} 吨`,
                              `${inboundLabel} ${ton(cell.inboundQtyTon)} 吨`,
                              `期末余量 ${ton(cell.projectedBalanceQtyTon)} 吨`,
                              ...(cell.intraPeriodStockoutDate ? [stockoutLabel] : []),
                            ].join(' · ')}
                            onClick={() => setSelected({ row, cell })}
                          >
                            <span className="full-matrix-cell__headline">
                              <strong className="full-matrix-cell__value">
                                {ton(cell.openingBalanceQtyTon)}{' '}
                                <span className="full-matrix-cell__unit">吨</span>
                              </strong>
                              <span className="full-matrix-cell__label">期初</span>
                            </span>
                            <span className="full-matrix-cell__rows">
                              <span className="full-matrix-cell__row"><span>订单</span><span>{ton(cell.customerOrderQtyTon)}</span></span>
                              <span className="full-matrix-cell__row"><span>计划</span><span>{ton(cell.uncoveredPlannedQtyTon)}</span></span>
                              <span className="full-matrix-cell__row">
                                <span>{inboundLabel}</span>
                                <span>{ton(cell.inboundQtyTon)}</span>
                              </span>
                              <span className="full-matrix-cell__row">
                                <span>期末</span>
                                <span className={balanceQty < 0 ? 'full-matrix-cell__num--neg' : undefined}>{ton(cell.projectedBalanceQtyTon)}</span>
                              </span>
                            </span>
                            {cell.intraPeriodStockoutDate ? (
                              <span className="full-matrix-cell__stockout">{stockoutLabel}</span>
                            ) : null}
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
                <strong>{ton(selected.cell.openingBalanceQtyTon)}</strong>
              </span>
              <ArrowRight aria-hidden="true" size={24} />
              <span>
                <small>期末</small>
                <strong className={n(selected.cell.projectedBalanceQtyTon) < 0 ? 'full-matrix-drawer-summary__danger' : undefined}>
                  {ton(selected.cell.projectedBalanceQtyTon)}
                </strong>
              </span>
              <span>
                <small>可撑</small>
                <strong className="full-matrix-drawer-summary__runway">{runwayText(selected.cell.runwayDays)}</strong>
              </span>
            </div>
            {detailLoading ? <Skeleton label="单元格明细加载中" /> : null}
            {detailError ? <ErrorState message={detailError} /> : null}
            {detail ? (
              <div className="full-matrix-source-stack">
                <h3 className="full-matrix-source-stack__title">本期增减来源</h3>
                <MatrixSourceSection title="订单" subtitle="消耗" total={signedConsumption(selected.cell.customerOrderQtyTon)}>
                  {detail.orders.length ? detail.orders.map((order) => (
                    <div className="full-matrix-source-row" key={order.id}>
                      <span>
                        <strong>{selected.row.customerName}</strong>
                        <small>{order.id} · {statusText(order.source)}</small>
                        <small>{displayDate(order.outboundDate)}</small>
                        <small>{remarkText(order.remark)}</small>
                      </span>
                      <strong>{signedConsumption(order.qtyTon)}</strong>
                    </div>
                  )) : <p className="full-matrix-source-empty">本周期无订单消耗</p>}
                </MatrixSourceSection>
                <MatrixSourceSection title="计划" subtitle="消耗" total={signedConsumption(selected.cell.uncoveredPlannedQtyTon)}>
                  {detail.plans.length ? detail.plans.map((plan) => (
                    <div className="full-matrix-source-row" key={plan.splitId}>
                      <span>
                        <strong>{selected.row.customerName}</strong>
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
                  {n(selected.cell.inboundQtyTon) === 0 ? (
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
              </div>
            ) : null}
            <PageActions>
              <Button icon={<ClipboardList size={15} />} onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                看补货建议
              </Button>
              <Button icon={<BarChart3 size={15} />} onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                看库存走势
              </Button>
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
                { key: 'customer', title: '客户', render: (row) => String((row as unknown as FullMatrixRow).customerName) },
                { key: 'product', title: 'SKU', render: (row) => String((row as unknown as FullMatrixRow).productName) },
                { key: 'warehouse', title: '大仓', render: (row) => String((row as unknown as FullMatrixRow).warehouseName) },
                { key: 'current', title: '当前库存', render: (row) => `${ton((row as unknown as FullMatrixRow).currentInventoryQtyTon)} 吨` },
                { key: 'lowest', title: '最低期末', render: (row) => `${ton((row as unknown as FullMatrixRow).lowestProjectedBalanceQtyTon)} 吨` },
                { key: 'date', title: '最早风险日', render: (row) => displayDate((row as unknown as FullMatrixRow).earliestRiskDate) },
              ]}
            />
            <PageActions>
              <Button
                disabled={!summaryContext}
                icon={<ClipboardList size={15} />}
                onClick={() => {
                  if (summaryContext) onOpenShortage(summaryContext.context)
                }}
              >
                看补货建议
              </Button>
              <Button
                disabled={!summaryContext}
                icon={<BarChart3 size={15} />}
                onClick={() => {
                  if (summaryContext) onOpenTrend(summaryContext.context)
                }}
              >
                看库存走势
              </Button>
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
    </Page>
  )
}
