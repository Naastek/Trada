import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { requestJson } from '../api/client'
import { DEFAULT_PLAN_MODEL, PLAN_MODEL_LABELS, type PlanModel } from '../planModel'
import type { Product, WarehouseRow } from '../types'
import { displayDateRange, todayLocalDate, ton } from '../utils/format'
import { DataTable, Field, FilterGrid, Panel, SegmentedControl, SelectField } from './Primitives'

type PlanOrderComparisonSummary = {
  plannedQtyTon: string
  orderQtyTon: string
  varianceQtyTon: string
  fillRatePct: number | null
  rowCount: number
}

type PlanOrderComparisonGrain = 'month' | 'week' | 'day'

type PlanOrderComparisonStatus =
  | 'matched'
  | 'under_ordered'
  | 'over_ordered'
  | 'no_order'
  | 'unplanned_order'
  | 'empty'

type PlanOrderComparisonCell = {
  plannedQtyTon: string
  orderQtyTon: string
  varianceQtyTon: string
  fillRatePct: number | null
  uncoveredPlannedQtyTon: string
  status: PlanOrderComparisonStatus
  orderCount: number
  planCount: number
}

type PlanOrderComparisonResponse = {
  customerId: string
  from: string
  to: string
  grain: PlanOrderComparisonGrain
  planModel: PlanModel
  planModelLabel: string
  summary: PlanOrderComparisonSummary
  periods: Array<{ key: string; label: string; start: string; end: string }>
  rows: Array<{
    productId: string
    productName: string
    warehouseId: string
    warehouseName: string
    cells: Record<string, PlanOrderComparisonCell>
  }>
}

type ComparisonTableRow = {
  id: string
  productName: string
  warehouseName: string
  periodLabel: string
  cell: PlanOrderComparisonCell
}

function pct(value: unknown) {
  if (value === null || value === undefined || value === '') return '-'
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) : '-'
}

function monthEnd(date: string) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + 1)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

function currentMonthRange() {
  const currentDate = todayLocalDate()
  return {
    from: `${currentDate.slice(0, 7)}-01`,
    to: monthEnd(currentDate),
  }
}

const DAY_MS = 86_400_000

const GRAIN_OPTIONS: Array<{ value: PlanOrderComparisonGrain; label: string; description: string }> = [
  { value: 'day', label: '日', description: '每日一列，适合日线性口径和短周期核对。' },
  { value: 'week', label: '周', description: 'ISO 自然周一列，适合周线性口径。' },
  { value: 'month', label: '月', description: '自然月一列，适合月初备齐口径和跨月范围。' },
]

const GRAIN_LABELS: Record<PlanOrderComparisonGrain, string> = {
  day: '按日汇总',
  week: '按周汇总',
  month: '按月汇总',
}

const STATUS_LABELS: Record<PlanOrderComparisonStatus, string> = {
  matched: '吻合',
  under_ordered: '低于计划',
  over_ordered: '超计划',
  no_order: '未叫货',
  unplanned_order: '计划外订单',
  empty: '无数据',
}

const STATUS_TONES: Record<PlanOrderComparisonStatus, string> = {
  matched: 'ok',
  under_ordered: 'warning',
  over_ordered: 'risk',
  no_order: 'danger',
  unplanned_order: 'pending',
  empty: 'inactive',
}

function productOptionLabel(product: Product) {
  return `${product.product_name}${product.product_code ? ` / ${product.product_code}` : ''}${product.specification ? ` / ${product.specification}` : ''}`
}

function preferredGrainForPlanModel(planModel: PlanModel): PlanOrderComparisonGrain {
  if (planModel === 'month_start_full') return 'month'
  if (planModel === 'daily_linear') return 'day'
  return 'week'
}

function dateTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(time) ? time : null
}

function inclusiveDays(from: string, to: string) {
  const start = dateTime(from)
  const end = dateTime(to)
  if (start === null || end === null || end < start) return null
  return Math.floor((end - start) / DAY_MS) + 1
}

function startOfIsoWeekTime(value: string) {
  const time = dateTime(value)
  if (time === null) return null
  const date = new Date(time)
  const day = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() - day + 1)
  return date.getTime()
}

function inclusiveIsoWeeks(from: string, to: string) {
  const start = startOfIsoWeekTime(from)
  const end = dateTime(to)
  if (start === null || end === null || end < start) return null
  return Math.floor((end - start) / (DAY_MS * 7)) + 1
}

function isGrainAllowed(grain: PlanOrderComparisonGrain, from: string, to: string) {
  if (grain === 'day') {
    const days = inclusiveDays(from, to)
    return days === null || days <= 92
  }
  if (grain === 'week') {
    const weeks = inclusiveIsoWeeks(from, to)
    return weeks === null || weeks <= 13
  }
  return true
}

function fallbackGrainForRange(preferred: PlanOrderComparisonGrain, from: string, to: string): PlanOrderComparisonGrain {
  if (isGrainAllowed(preferred, from, to)) return preferred
  if (isGrainAllowed('week', from, to)) return 'week'
  return 'month'
}

function emptyCell(): PlanOrderComparisonCell {
  return {
    plannedQtyTon: '0.000',
    orderQtyTon: '0.000',
    varianceQtyTon: '0.000',
    fillRatePct: null,
    uncoveredPlannedQtyTon: '0.000',
    status: 'empty',
    orderCount: 0,
    planCount: 0,
  }
}

function buildComparisonRows(comparison: PlanOrderComparisonResponse | null): ComparisonTableRow[] {
  if (!comparison) return []
  return comparison.rows.flatMap((row) => comparison.periods.map((period) => ({
    id: `${row.productId}::${row.warehouseId}::${period.key}`,
    productName: row.productName,
    warehouseName: row.warehouseName,
    periodLabel: period.label,
    cell: row.cells[period.key] ?? emptyCell(),
  })))
}

export function PlanOrderComparisonPanel({
  customerId,
  planModel = DEFAULT_PLAN_MODEL,
  products = [],
  warehouses = [],
}: {
  customerId: string
  planModel?: PlanModel
  products?: Product[]
  warehouses?: WarehouseRow[]
}) {
  const currentMonth = useMemo(() => currentMonthRange(), [])
  const [from, setFrom] = useState(currentMonth.from)
  const [to, setTo] = useState(currentMonth.to)
  const [grain, setGrain] = useState<PlanOrderComparisonGrain>(() => preferredGrainForPlanModel(planModel))
  const [productId, setProductId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [comparison, setComparison] = useState<PlanOrderComparisonResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null)
  const previousPlanModelRef = useRef(planModel)
  const effectiveGrain = fallbackGrainForRange(grain, from, to)

  const productOptions = useMemo(
    () => products.map((product) => ({ value: product.id, label: productOptionLabel(product) })),
    [products],
  )
  const warehouseOptions = useMemo(
    () => warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name })),
    [warehouses],
  )

  useEffect(() => {
    if (productId && !products.some((product) => product.id === productId)) setProductId('')
  }, [productId, products])

  useEffect(() => {
    if (warehouseId && !warehouses.some((warehouse) => warehouse.id === warehouseId)) setWarehouseId('')
  }, [warehouseId, warehouses])

  useEffect(() => {
    setGrain((current) => {
      const preferred = preferredGrainForPlanModel(planModel)
      const next = previousPlanModelRef.current === planModel ? current : preferred
      return fallbackGrainForRange(next, from, to)
    })
    previousPlanModelRef.current = planModel
  }, [from, planModel, to])

  useEffect(() => {
    if (grain !== effectiveGrain) setGrain(effectiveGrain)
  }, [effectiveGrain, grain])

  useEffect(() => {
    setExpandedRowId(null)
    if (!customerId) {
      setComparison(null)
      setError('')
      setLoading(false)
      return undefined
    }

    let cancelled = false
    setLoading(true)
    setError('')
    const params = new URLSearchParams({ customerId, from, to, grain: effectiveGrain, planModel })
    if (productId) params.set('productId', productId)
    if (warehouseId) params.set('warehouseId', warehouseId)

    void requestJson<PlanOrderComparisonResponse>(`/api/plan-order-comparison?${params.toString()}`)
      .then((result) => {
        if (!cancelled) setComparison(result)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setComparison(null)
          setError(caught instanceof Error ? caught.message : '计划订单对比读取失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [customerId, effectiveGrain, from, planModel, productId, to, warehouseId])

  const tableRows = useMemo(() => buildComparisonRows(comparison), [comparison])
  const summary = comparison?.summary
  const panelHint = comparison
    ? `${displayDateRange(comparison.from, comparison.to)} · 口径：${comparison.planModelLabel} · ${GRAIN_LABELS[comparison.grain]}`
    : `口径：${PLAN_MODEL_LABELS[planModel]}`

  return (
    <Panel title="计划 vs 订单" hint={panelHint}>
      <FilterGrid>
        <Field label="开始日期" type="date" value={from} onChange={setFrom} />
        <Field label="结束日期" type="date" value={to} onChange={setTo} />
        <div className="field plan-order-grain-control">
          <span>汇总方式</span>
          <SegmentedControl
            label="汇总方式"
            value={effectiveGrain}
            options={GRAIN_OPTIONS}
            onChange={(value) => setGrain(value as PlanOrderComparisonGrain)}
          />
        </div>
        <SelectField
          label="SKU"
          value={productId}
          onChange={setProductId}
          options={productOptions}
          emptyLabel="全部 SKU"
        />
        <SelectField
          label="港口大仓"
          value={warehouseId}
          onChange={setWarehouseId}
          options={warehouseOptions}
          emptyLabel="全部大仓"
        />
      </FilterGrid>
      <div className="plan-order-summary">
        <span>计划 {ton(summary?.plannedQtyTon ?? 0)} 吨</span>
        <span>订单 {ton(summary?.orderQtyTon ?? 0)} 吨</span>
        <span>叫货率 {summary?.fillRatePct == null ? '-' : `${pct(summary.fillRatePct)}%`}</span>
        <span>差异 {ton(summary?.varianceQtyTon ?? 0)} 吨</span>
        <span>行数 {summary?.rowCount ?? 0}</span>
      </div>
      {error ? <p className="inline-error">{error}</p> : null}
      <DataTable
        rows={tableRows as unknown as Record<string, unknown>[]}
        empty={loading ? '正在读取计划订单对比' : '当前周期没有计划或订单数据'}
        columns={[
          {
            key: 'period',
            title: '周期',
            render: (row) => {
              const current = row as unknown as ComparisonTableRow
              const expanded = expandedRowId === current.id
              return (
                <button
                  className="plan-order-period-button"
                  type="button"
                  onClick={() => setExpandedRowId(expanded ? null : current.id)}
                >
                  {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  <span>{current.periodLabel}</span>
                  {expanded ? (
                    <small>
                      计划拆分 {current.cell.planCount} 条 · 订单 {current.cell.orderCount} 条
                    </small>
                  ) : null}
                </button>
              )
            },
          },
          { key: 'product', title: 'SKU', render: (row) => String((row as unknown as ComparisonTableRow).productName) },
          { key: 'warehouse', title: '港口大仓', render: (row) => String((row as unknown as ComparisonTableRow).warehouseName) },
          { key: 'planned', title: '计划量', render: (row) => `${ton((row as unknown as ComparisonTableRow).cell.plannedQtyTon)} 吨` },
          { key: 'orders', title: '订单量', render: (row) => `${ton((row as unknown as ComparisonTableRow).cell.orderQtyTon)} 吨` },
          { key: 'variance', title: '差异量', render: (row) => `${ton((row as unknown as ComparisonTableRow).cell.varianceQtyTon)} 吨` },
          {
            key: 'fillRate',
            title: '叫货率',
            render: (row) => {
              const fillRate = (row as unknown as ComparisonTableRow).cell.fillRatePct
              return fillRate == null ? '-' : `${pct(fillRate)}%`
            },
          },
          { key: 'uncovered', title: '未下单计划', render: (row) => `${ton((row as unknown as ComparisonTableRow).cell.uncoveredPlannedQtyTon)} 吨` },
          {
            key: 'status',
            title: '状态',
            render: (row) => {
              const status = (row as unknown as ComparisonTableRow).cell.status
              return <span className={`badge badge--${STATUS_TONES[status]}`}>{STATUS_LABELS[status]}</span>
            },
          },
        ]}
      />
    </Panel>
  )
}
