import { useEffect, useId, useMemo, useState } from 'react'
import { BarChart3, ChevronDown, ClipboardList, RefreshCw, Ship } from 'lucide-react'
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
type MatrixCardStatus = 'ok' | 'risk' | 'critical' | 'missing'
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
  planPostingMode: 'linear' | 'plan_start_date'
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
  planPostingMode: 'linear',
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
  const [open, setOpen] = useState(false)
  const visibleOptions = options.slice().sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'))
  const selectedOptions = visibleOptions.filter((option) => values.includes(option.value))
  const selectedValues = new Set(values)
  const summary = selectedOptions.length === 0
    ? `全部${label}`
    : selectedOptions.length === 1
      ? selectedOptions[0].label
      : `已选 ${selectedOptions.length} 项`

  function toggleValue(value: string) {
    onChange(selectedValues.has(value)
      ? values.filter((current) => current !== value)
      : [...values, value])
    setOpen(false)
  }

  return (
    <div className="field full-matrix-choice-field">
      <span>{label}</span>
      <div className="full-matrix-choice">
        <button
          aria-controls={open ? listId : undefined}
          aria-expanded={open}
          aria-label={`选择${label}`}
          className="full-matrix-choice-trigger"
          type="button"
          onClick={() => setOpen((current) => !current)}
        >
          <span>{summary}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        {open ? (
          <div className="full-matrix-choice-list" id={listId} role="group" aria-label={`${label}选项`}>
            <div className="full-matrix-choice-options">
              {visibleOptions.map((option) => (
                <label key={option.value} className="full-matrix-choice-option">
                  <input
                    aria-label={`选择${label} ${option.label}`}
                    checked={selectedValues.has(option.value)}
                    type="checkbox"
                    onChange={() => toggleValue(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
            {selectedOptions.length > 0 ? (
              <div className="full-matrix-choice-actions">
                <button
                  type="button"
                  onClick={() => {
                    onChange([])
                    setOpen(false)
                  }}
                >
                  清空
                </button>
              </div>
            ) : null}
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

const LEGEND_STATUSES: MatrixCardStatus[] = ['ok', 'risk', 'critical', 'missing']

function metricValueText(cell: FullMatrixCell, metric: MatrixMetric) {
  if (metric === 'demand') return ton(cell.projectedDemandQtyTon)
  if (metric === 'planned') return ton(cell.plannedQtyTon)
  if (metric === 'shortage') return ton(cell.shortageQtyTon)
  if (metric === 'alerts') return `${cell.openAlertCount}`
  return ton(cell.projectedBalanceQtyTon)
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
  const plannedQty = n(cell.uncoveredPlannedQtyTon)
  if (orderQty > 0 && plannedQty > 0) {
    return `订单 ${ton(cell.customerOrderQtyTon)} 吨 + 计划尾段 ${ton(cell.uncoveredPlannedQtyTon)} 吨`
  }
  if (orderQty > 0) {
    return `订单 ${ton(cell.customerOrderQtyTon)} 吨`
  }
  if (plannedQty > 0) {
    return `计划尾段 ${ton(cell.uncoveredPlannedQtyTon)} 吨`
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
            { label: '高风险', value: summary.p0p1ComboCount, tone: summary.p0p1ComboCount > 0 ? 'danger' : 'ok', description: '紧急/高风险状态' },
            { label: '最低期末余量', value: summary.lowestProjectedBalanceQtyTon ? `${ton(summary.lowestProjectedBalanceQtyTon)} 吨` : '-', description: '库存+入仓-需求' },
            { label: '最早断货', value: summary.earliestStockoutDate ? displayDate(summary.earliestStockoutDate) : '不断货' },
          ]}
        />

        <Panel title="筛选" hint={matrix.planPostingMode === 'linear' ? '需求=订单+未接管计划尾段（按周期日速率线性归集），期末余量=库存+入仓-需求' : '需求=订单+未下单计划，期末余量=库存+入仓-需求'}>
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
          <div className="full-matrix-board">
            <div className="full-matrix-legend">
              <span className="full-matrix-legend__note">
                {metric === 'alerts' ? '主值：预警（条）· 明细：吨' : `主值：${metricLabel(metric)} · 单位：吨`}
              </span>
              <span className="full-matrix-legend__items" role="img" aria-label="颜色说明">
                {LEGEND_STATUSES.map((status) => (
                  <span key={status} className="full-matrix-legend__item">
                    <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
                    {statusLabel(status)}
                  </span>
                ))}
              </span>
            </div>
            <div className="full-matrix-scroll">
            <table className="full-matrix-table" aria-label="全盘透视矩阵">
              <thead>
                <tr>
                  <th className="full-matrix-sticky full-matrix-sticky--identity">客户 / 产品</th>
                  <th className="full-matrix-sticky full-matrix-sticky--warehouse">大仓 / 当前库存</th>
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
                      const shortageQty = n(cell.shortageQtyTon)
                      const demandQty = n(cell.projectedDemandQtyTon)
                      const balanceQty = n(cell.projectedBalanceQtyTon)
                      const demandLabel = `客户需求 ${ton(cell.projectedDemandQtyTon)} 吨`
                      const sourceLabel = demandSourceText(cell)
                      const visibleStatus = cardStatus(cell.status)
                      return (
                        <td key={period.key}>
                          <button
                            className={`full-matrix-cell full-matrix-cell--${visibleStatus}`}
                            type="button"
                            aria-label={[
                              row.customerName,
                              row.productName,
                              row.warehouseName,
                              displayDateRange(cell.periodStart, cell.periodEnd),
                              statusLabel(visibleStatus),
                              demandLabel,
                              `来源 ${sourceLabel}`,
                              `期末余量 ${ton(cell.projectedBalanceQtyTon)} 吨`,
                            ].join(' · ')}
                            onClick={() => setSelected({ row, cell })}
                          >
                            {metric === 'demand' && demandQty <= 0 ? (
                              <span className="full-matrix-cell__value full-matrix-cell__value--empty">无需求</span>
                            ) : (
                              <strong className="full-matrix-cell__value">
                                {metricValueText(cell, metric)}{' '}
                                <span className="full-matrix-cell__unit">{metric === 'alerts' ? '条' : '吨'}</span>
                              </strong>
                            )}
                            <span className="full-matrix-cell__rows">
                              {metric !== 'demand' ? (
                                <span className="full-matrix-cell__row"><span>需求</span><span>{ton(cell.projectedDemandQtyTon)}</span></span>
                              ) : null}
                              <span className="full-matrix-cell__row"><span>订单</span><span>{ton(cell.customerOrderQtyTon)}</span></span>
                              <span className="full-matrix-cell__row"><span>计划</span><span>{ton(cell.uncoveredPlannedQtyTon)}</span></span>
                              {metric !== 'projected' ? (
                                <span className="full-matrix-cell__row">
                                  <span>期末</span>
                                  <span className={balanceQty < 0 ? 'full-matrix-cell__num--neg' : undefined}>{ton(cell.projectedBalanceQtyTon)}</span>
                                </span>
                              ) : null}
                              {metric !== 'shortage' && shortageQty > 0 ? (
                                <span className="full-matrix-cell__row"><span>缺口</span><span className="full-matrix-cell__num--neg">{ton(cell.shortageQtyTon)}</span></span>
                              ) : null}
                            </span>
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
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
              <div><span>未接管计划尾段</span><strong>{ton(selected.cell.uncoveredPlannedQtyTon)} 吨</strong></div>
              <div><span>安全计划</span><strong>{ton(selected.cell.bufferedPlannedQtyTon)} 吨</strong></div>
              <div><span>客户订单</span><strong>{ton(selected.cell.customerOrderQtyTon)} 吨</strong></div>
              <div><span>期末余量</span><strong>{ton(selected.cell.projectedBalanceQtyTon)} 吨</strong></div>
              <div><span>缺口</span><strong>{ton(selected.cell.shortageQtyTon)} 吨</strong></div>
              <div><span>未处理预警</span><strong>{selected.cell.openAlertCount}</strong></div>
            </div>
            <div className="full-matrix-drawer-note">
              <strong>口径</strong>
              <span>订单按出货日期接管对应的计划日期段；客户需求=真实订单+未接管计划尾段（按周期日速率线性归集），订单和计划不做数量抵扣。</span>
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
