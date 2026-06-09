import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react'
import { BarChart3, ClipboardList, RefreshCw, Ship } from 'lucide-react'
import type { AppData, User } from '../../types'
import { DrillDrawer } from '../../components/DrillDrawer'
import { Field, Page, Panel, SelectField, SegmentedControl, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import {
  activeCustomers,
  activeProducts,
  activeWarehouses,
  displayDate,
  displayDateRange,
  formatWarehouseName,
  n,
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
type MatrixMetric = 'projected' | 'planned' | 'demand' | 'shortage' | 'alerts'

type FullMatrixPeriod = {
  key: string
  label: string
  start: string
  end: string
}

type FullMatrixCell = {
  periodKey: string
  periodLabel: string
  periodStart: string
  periodEnd: string
  openingBalanceQtyTon: string
  inboundQtyTon: string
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
  planPostingMode: 'plan_start_date'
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

type MultiSelectOption = { value: string; label: string }

const emptyMatrix: FullMatrixResponse = {
  from: '',
  to: '',
  grain: 'week',
  planPostingMode: 'plan_start_date',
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

function MultiSelectField({
  label,
  values,
  options,
  onChange,
}: {
  label: string
  values: string[]
  options: MultiSelectOption[]
  onChange: (values: string[]) => void
}) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const visibleOptions = options.slice().sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'))
  const selectedOptions = visibleOptions.filter((option) => values.includes(option.value))
  const normalizedQuery = query.trim().toLowerCase()
  const availableOptions = visibleOptions.filter((option) => !values.includes(option.value))
  const filteredOptions = normalizedQuery
    ? availableOptions.filter((option) => option.label.toLowerCase().includes(normalizedQuery))
    : []
  const renderedOptions = filteredOptions.slice(0, 8)
  const normalizedActiveIndex = Math.min(activeIndex, Math.max(renderedOptions.length - 1, 0))

  function addValue(value: string) {
    onChange([...values, value])
    setQuery('')
    setActiveIndex(0)
  }

  function removeValue(value: string) {
    onChange(values.filter((current) => current !== value))
  }

  function updateQuery(value: string) {
    setQuery(value)
    setActiveIndex(0)
  }

  function handleQueryKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (renderedOptions.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => Math.min(index + 1, renderedOptions.length - 1))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => Math.max(index - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      addValue(renderedOptions[normalizedActiveIndex].value)
      return
    }
    if (event.key === 'Escape') {
      setQuery('')
      setActiveIndex(0)
    }
  }

  return (
    <div className="field full-matrix-multiselect-field">
      <span>{label}</span>
      <div className="full-matrix-multiselect">
        <input
          aria-activedescendant={renderedOptions.length > 0 ? `${listId}-${normalizedActiveIndex}` : undefined}
          aria-autocomplete="list"
          aria-controls={renderedOptions.length > 0 ? listId : undefined}
          aria-expanded={filteredOptions.length > 0}
          aria-label={`搜索${label}`}
          role="combobox"
          value={query}
          onChange={(event) => updateQuery(event.target.value)}
          onKeyDown={handleQueryKeyDown}
          placeholder={`搜索${label}`}
        />
        {selectedOptions.length > 0 ? (
          <div className="full-matrix-filter-chips" aria-label={`已选${label}`}>
            {selectedOptions.map((option) => (
              <button
                key={option.value}
                aria-label={`移除${label} ${option.label}`}
                className="full-matrix-filter-chip"
                type="button"
                onClick={() => removeValue(option.value)}
              >
                {option.label}
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        ) : null}
        {renderedOptions.length > 0 ? (
          <div className="full-matrix-option-list" id={listId} role="listbox" aria-label={`${label}选项`}>
            {renderedOptions.map((option, index) => (
              <button
                key={option.value}
                id={`${listId}-${index}`}
                aria-selected={index === normalizedActiveIndex}
                className={index === normalizedActiveIndex ? 'full-matrix-option full-matrix-option--active' : 'full-matrix-option'}
                role="option"
                type="button"
                onClick={() => addValue(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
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

function statusLabel(status: MatrixStatus) {
  return {
    covered: '稳',
    warning: '关注',
    risk: '风险',
    critical: '高风险',
    missing: '断供',
    none: '无变化',
  }[status]
}

function riskBadgeLabel(cell: FullMatrixCell) {
  if (cell.riskLevel === 'P0') return '紧急'
  if (cell.riskLevel === 'P1') return '风险'
  if (cell.riskLevel === 'P2') return '关注'
  if (cell.riskLevel === 'P3') return '观察'
  return statusLabel(cell.status)
}

function metricValue(cell: FullMatrixCell, metric: MatrixMetric) {
  if (metric === 'demand') return `${ton(cell.projectedDemandQtyTon)} 吨`
  if (metric === 'planned') return `${ton(cell.plannedQtyTon)} 吨`
  if (metric === 'shortage') return `${ton(cell.shortageQtyTon)} 吨`
  if (metric === 'alerts') return `${cell.openAlertCount}`
  return `${ton(cell.projectedBalanceQtyTon)} 吨`
}

function metricLabel(metric: MatrixMetric) {
  return {
    demand: '客户需求',
    projected: '期末余量',
    planned: '计划量',
    shortage: '缺口',
    alerts: '预警',
  }[metric]
}

function demandSourceText(cell: FullMatrixCell) {
  const orderQty = n(cell.customerOrderQtyTon)
  const plannedQty = n(cell.plannedQtyTon)
  const uncoveredPlannedQty = n(cell.uncoveredPlannedQtyTon)
  if (orderQty > 0 && uncoveredPlannedQty > 0) {
    return `订单 ${ton(cell.customerOrderQtyTon)} 吨 + 未下单 ${ton(cell.uncoveredPlannedQtyTon)} 吨`
  }
  if (orderQty > 0 && plannedQty > 0) {
    return `订单 ${ton(cell.customerOrderQtyTon)} 吨覆盖计划`
  }
  if (orderQty > 0) {
    return `订单 ${ton(cell.customerOrderQtyTon)} 吨`
  }
  if (uncoveredPlannedQty > 0) {
    return `未下单计划 ${ton(cell.uncoveredPlannedQtyTon)} 吨`
  }
  if (plannedQty > 0) {
    return '计划已覆盖'
  }
  return '无需求'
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

export function FullMatrixPage({
  data,
  user,
  onOpenShortage,
  onOpenTrend,
  onOpenShipments,
}: {
  data: AppData
  user?: User
  onOpenShortage: (context: FullMatrixContext) => void
  onOpenTrend: (context: FullMatrixContext) => void
  onOpenShipments: () => void
}) {
  const defaultManagedCustomerIds = useMemo(
    () => (user?.defaultManagedCustomerIds ?? []).filter((customerId) => data.customers.some((row) => row.id === customerId)),
    [data.customers, user?.defaultManagedCustomerIds],
  )
  const [from, setFrom] = useState(todayLocalDate())
  const [to, setTo] = useState(() => addDays(todayLocalDate(), 41))
  const [grain, setGrain] = useState<'week' | 'day'>('week')
  const [riskOnly, setRiskOnly] = useState(false)
  const [metric, setMetric] = useState<MatrixMetric>('demand')
  const [customerIds, setCustomerIds] = useState<string[]>(() => defaultManagedCustomerIds)
  const [productIds, setProductIds] = useState<string[]>([])
  const [warehouseIds, setWarehouseIds] = useState<string[]>([])
  const [selected, setSelected] = useState<{ row: FullMatrixRow; cell: FullMatrixCell } | null>(null)
  const query = useMemo(() => buildQuery({
    from,
    to,
    grain,
    riskOnly,
    customerIds,
    productIds,
    warehouseIds,
  }), [customerIds, from, grain, productIds, riskOnly, to, warehouseIds])
  const { data: matrix, loading, error, reload } = useApi<FullMatrixResponse>(`/api/inspection/full-matrix?${query}`, emptyMatrix)
  const periods = matrix.periods ?? []
  const rows = matrix.rows ?? []
  const summary = matrix.summary ?? emptyMatrix.summary
  const periodLabel = periods.length === 0
    ? '0 周'
    : grain === 'week'
      ? `${periods.length} 周`
      : `${periods.length} 天`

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

  return (
    <Page
      eyebrow="INSPECTION"
      title="全盘透视"
      action={(
        <button className="primary-button" type="button" disabled={loading} onClick={() => void reload()}>
          <RefreshCw size={15} />刷新
        </button>
      )}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '周期', value: periodLabel, description: grain === 'week' ? '周视图' : '日视图' },
            { label: '组合', value: summary.comboCount, description: matrix.truncated ? `已截取 ${rows.length} / ${matrix.totalRowCount}` : `共 ${matrix.totalRowCount} 个组合` },
            { label: '风险组合', value: summary.riskComboCount, tone: summary.riskComboCount > 0 ? 'danger' : 'ok' },
            { label: '高风险', value: summary.p0p1ComboCount, tone: summary.p0p1ComboCount > 0 ? 'danger' : 'ok', description: '紧急/风险状态' },
            { label: '最低期末余量', value: summary.lowestProjectedBalanceQtyTon ? `${ton(summary.lowestProjectedBalanceQtyTon)} 吨` : '-', description: '库存+入仓-需求' },
            { label: '最早断货', value: summary.earliestStockoutDate ? displayDate(summary.earliestStockoutDate) : '不断货' },
          ]}
        />

        <Panel title="筛选" hint={matrix.planPostingMode === 'plan_start_date' ? '需求=订单+未下单计划，期末余量=库存+入仓-需求' : undefined}>
          <div className="full-matrix-filters">
            <Field label="开始" type="date" value={from} onChange={setFrom} />
            <Field label="结束" type="date" value={to} onChange={setTo} />
            <SelectField
              label="指标"
              value={metric}
              onChange={(value) => setMetric(value as MatrixMetric)}
              emptyLabel="请选择"
              options={[
                { value: 'demand', label: '客户需求' },
                { value: 'projected', label: '期末余量' },
                { value: 'planned', label: '计划量' },
                { value: 'shortage', label: '缺口' },
                { value: 'alerts', label: '预警' },
              ]}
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
                onChange={(value) => setGrain(value as 'week' | 'day')}
              />
            </div>
            <label className="full-matrix-toggle">
              <input type="checkbox" checked={riskOnly} onChange={(event) => setRiskOnly(event.target.checked)} />
              <span>只看风险</span>
            </label>
            <MultiSelectField label="客户" values={customerIds} options={customerOptions} onChange={setCustomerIds} />
            <MultiSelectField label="产品" values={productIds} options={productOptions} onChange={setProductIds} />
            <MultiSelectField label="大仓" values={warehouseIds} options={warehouseOptions} onChange={setWarehouseIds} />
          </div>
        </Panel>

        {loading ? <Skeleton label="全盘透视加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && rows.length === 0 ? <EmptyState title="暂无可透视组合" /> : null}

        {!loading && !error && rows.length > 0 ? (
          <div className="full-matrix-scroll">
            <table className="full-matrix-table" aria-label="全盘透视矩阵">
              <thead>
                <tr>
                  <th className="full-matrix-sticky full-matrix-sticky--customer">客户</th>
                  <th className="full-matrix-sticky full-matrix-sticky--product">产品</th>
                  <th className="full-matrix-sticky full-matrix-sticky--warehouse">大仓</th>
                  <th className="full-matrix-sticky full-matrix-sticky--current">当前</th>
                  {periods.map((period) => (
                    <th key={period.key}>
                      <strong>{period.label}</strong>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.rowKey}>
                    <th className="full-matrix-dimension full-matrix-sticky full-matrix-sticky--customer" scope="row">
                      <strong>{row.customerName}</strong>
                    </th>
                    <td className="full-matrix-dimension full-matrix-sticky full-matrix-sticky--product">
                      <strong>{row.productName}</strong>
                    </td>
                    <td className="full-matrix-dimension full-matrix-sticky full-matrix-sticky--warehouse">
                      <strong>{row.warehouseName}</strong>
                    </td>
                    <td className="full-matrix-current full-matrix-sticky full-matrix-sticky--current">
                      <strong>{ton(row.currentInventoryQtyTon)} 吨</strong>
                      <span>日耗 {ton(row.dailyConsumptionQtyTon)} 吨</span>
                      <span>{row.currentRunwayDays === null ? '周转 -' : `周转 ${row.currentRunwayDays} 天`}</span>
                    </td>
                    {periods.map((period) => {
                      const cell = row.cells[period.key]
                      if (!cell) return <td key={period.key} className="full-matrix-empty">-</td>
                      const shortageQty = n(cell.shortageQtyTon)
                      const demandLabel = `客户需求 ${ton(cell.projectedDemandQtyTon)} 吨`
                      const sourceLabel = demandSourceText(cell)
                      return (
                        <td key={period.key}>
                          <button
                            className={`full-matrix-cell full-matrix-cell--${cell.status}`}
                            type="button"
                            aria-label={[
                              row.customerName,
                              row.productName,
                              row.warehouseName,
                              displayDateRange(cell.periodStart, cell.periodEnd),
                              demandLabel,
                              `来源 ${sourceLabel}`,
                              `期末余量 ${ton(cell.projectedBalanceQtyTon)} 吨`,
                            ].join(' · ')}
                            onClick={() => setSelected({ row, cell })}
                          >
                            <span className="full-matrix-cell__top">
                              <strong>{metricValue(cell, metric)}</strong>
                              <em>{riskBadgeLabel(cell)}</em>
                            </span>
                            <span className="full-matrix-cell__label">{metricLabel(metric)}</span>
                            <span className="full-matrix-cell__demand">
                              {metric === 'demand' ? `来源 ${sourceLabel}` : `需求 ${ton(cell.projectedDemandQtyTon)} 吨 · ${sourceLabel}`}
                            </span>
                            <span>期末余量 {ton(cell.projectedBalanceQtyTon)} 吨</span>
                            {shortageQty > 0 ? <span>缺口 {ton(cell.shortageQtyTon)} 吨</span> : null}
                            {cell.openAlertCount > 0 ? <span>预警 {cell.openAlertCount}</span> : null}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <DrillDrawer
        open={Boolean(selected)}
        title={selected ? `${selected.row.customerName} / ${selected.row.productName} / ${selected.row.warehouseName}` : '全盘透视明细'}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="stack">
            <div className="drawer-metrics">
              <div><span>周期</span><strong>{displayDateRange(selected.cell.periodStart, selected.cell.periodEnd)}</strong></div>
              <div><span>当前库存</span><strong>{ton(selected.row.currentInventoryQtyTon)} 吨</strong></div>
              <div><span>客户需求</span><strong>{ton(selected.cell.projectedDemandQtyTon)} 吨</strong></div>
              <div><span>需求来源</span><strong>{demandSourceText(selected.cell)}</strong></div>
              <div><span>计划量</span><strong>{ton(selected.cell.plannedQtyTon)} 吨</strong></div>
              <div><span>未下单计划</span><strong>{ton(selected.cell.uncoveredPlannedQtyTon)} 吨</strong></div>
              <div><span>安全计划</span><strong>{ton(selected.cell.bufferedPlannedQtyTon)} 吨</strong></div>
              <div><span>客户订单</span><strong>{ton(selected.cell.customerOrderQtyTon)} 吨</strong></div>
              <div><span>期末余量</span><strong>{ton(selected.cell.projectedBalanceQtyTon)} 吨</strong></div>
              <div><span>缺口</span><strong>{ton(selected.cell.shortageQtyTon)} 吨</strong></div>
              <div><span>未处理预警</span><strong>{selected.cell.openAlertCount}</strong></div>
            </div>
            <div className="full-matrix-drawer-note">
              <strong>口径</strong>
              <span>客户需求按订单加未下单计划计算，避免订单和计划重复扣减。</span>
              <span>期末余量按期初库存加入仓、再扣客户需求计算。</span>
            </div>
            <div className="page-actions">
              <button className="secondary-button" type="button" onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                <ClipboardList size={15} />看补货清单
              </button>
              <button className="secondary-button" type="button" onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                <BarChart3 size={15} />看库存走势
              </button>
              <button className="secondary-button" type="button" onClick={onOpenShipments}>
                <Ship size={15} />看未来供应
              </button>
            </div>
          </div>
        ) : null}
      </DrillDrawer>
    </Page>
  )
}
