import { dateOnly } from '../../shared/dates.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'
import type { CustomerPlanDemandRow, PlanModel } from '../customerPlan/customerPlanService.js'

export type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_warehouse'
export type CoverageStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none' | 'unknown'

export type Period = { key: string; label: string; start: string; end: string }

export type AllocationLookupRow = {
  id: string
  plan_model: PlanModel
  demand_id: string
  customer_id: string
  product_id: string
  source_type: string
  source_id: string
  source_warehouse_id: string
  required_date: unknown
  available_date: unknown
  allocated_qty_ton: string
  status: string
  customer_name: string
  product_name: string
  warehouse_name: string
}

export type ShortageLookupRow = {
  id: string
  plan_model: PlanModel
  demand_id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  demand_date: unknown
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  affected_warehouse_id: string | null
  reason: string
  risk_level: string
  suggested_action: string
  owner: string | null
  status: string
  customer_name: string
  product_name: string
  warehouse_name: string | null
}

export type AlertLookupRow = {
  id: string
  plan_model: PlanModel
  alert_type: string
  risk_level: string
  customer_id: string | null
  warehouse_id: string | null
  product_id: string | null
  affected_qty_ton: string | null
  affected_date: unknown
  reason: string
  suggested_action: string
  status: string
  created_at: unknown
  customer_name?: string | null
  product_name?: string | null
  warehouse_name?: string | null
}

export type ReplenishmentRequirementRow = {
  id: string
  calculation_run_id: string | null
  plan_model: PlanModel
  demand_id: string | null
  customer_id: string
  warehouse_id: string
  product_id: string
  period_start: unknown
  period_end: unknown
  required_qty_ton: string
  reserved_qty_ton: string
  shortage_qty_ton: string
  source: string
  status: string
  customer_name: string
  warehouse_name: string
  product_name: string
}

export type CoverageCellRow = {
  plan_model: PlanModel
  period_key: string
  period_label: string
  period_start: unknown
  period_end: unknown
  lens: CoverageLens
  row_key: string
  row_label_primary: string
  row_label_secondary: string
  customer_id: string | null
  warehouse_id: string | null
  product_id: string | null
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  coverage_percent: string
  open_alert_count: number
  total_alert_count: number
  status: CoverageStatus
  forecast_known?: boolean
}

export type CoverageData = {
  demands: CustomerPlanDemandRow[]
  allocations: AllocationLookupRow[]
  shortages: ShortageLookupRow[]
  alerts: AlertLookupRow[]
  requirements: ReplenishmentRequirementRow[]
  transitSnapshotAvailable: boolean
  transitKnownForProduct: (productId: string | null | undefined) => boolean
}

export function within(date: unknown, period: Pick<Period, 'start' | 'end'>) {
  const value = dateOnly(date)
  return value >= period.start && value <= period.end
}

export function overlaps(start: unknown, end: unknown, period: Pick<Period, 'start' | 'end'>) {
  return dateOnly(start) <= period.end && dateOnly(end) >= period.start
}

export function coverageStatus(coveragePercent: number, requiredQtyTon = 1): CoverageStatus {
  if (requiredQtyTon <= 0) return 'none'
  if (coveragePercent >= 100) return 'covered'
  if (coveragePercent >= 80) return 'warning'
  if (coveragePercent >= 50) return 'risk'
  if (coveragePercent > 0) return 'critical'
  return 'missing'
}

export function percent(allocated: number, required: number) {
  if (required <= 0) return 100
  return Math.min((allocated / required) * 100, 999)
}

export function formatNumber(value: number) {
  return toFixedTon(Math.max(value, 0))
}

export function splitLabel(label: string) {
  const [primary, ...rest] = label.split(' / ')
  return { primary: primary || label, secondary: rest.join(' / ') }
}

export function lensKey(lens: CoverageLens, row: { customer_id?: string | null; product_id?: string | null; warehouse_id?: string | null; source_warehouse_id?: string | null; affected_warehouse_id?: string | null }) {
  if (lens === 'warehouse_product') return `${row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? ''}::${row.product_id ?? ''}`
  if (lens === 'customer_warehouse') return `${row.customer_id ?? ''}::${row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? ''}`
  return `${row.customer_id ?? ''}::${row.product_id ?? ''}`
}

export function groupMeta(
  lens: CoverageLens,
  row: {
    customer_id?: string | null
    product_id?: string | null
    warehouse_id?: string | null
    source_warehouse_id?: string | null
    affected_warehouse_id?: string | null
    customer_name?: string | null
    product_name?: string | null
    warehouse_name?: string | null
  },
) {
  if (lens === 'warehouse_product') {
    return {
      warehouseId: row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '',
      productId: row.product_id ?? '',
      label: `${row.warehouse_name ?? row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '未配置仓'} / ${row.product_name ?? row.product_id ?? '未配置 SKU'}`,
    }
  }
  if (lens === 'customer_warehouse') {
    return {
      customerId: row.customer_id ?? '',
      warehouseId: row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '',
      label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.warehouse_name ?? row.warehouse_id ?? row.source_warehouse_id ?? row.affected_warehouse_id ?? '未配置仓'}`,
    }
  }
  return {
    customerId: row.customer_id ?? '',
    productId: row.product_id ?? '',
    label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.product_name ?? row.product_id ?? '未配置 SKU'}`,
  }
}

export function buildCellsForPeriod(data: CoverageData, period: Period, lens: CoverageLens) {
  const groups = new Map<string, {
    key: string
    label: string
    meta: ReturnType<typeof groupMeta>
    required: number
    allocated: number
    shortage: number
    forecastKnown: boolean
  }>()
  const ensure = (key: string, meta: ReturnType<typeof groupMeta>) => {
    const current = groups.get(key) ?? {
      key,
      label: meta.label,
      meta,
      required: 0,
      allocated: 0,
      shortage: 0,
      forecastKnown: data.transitSnapshotAvailable && ('productId' in meta ? data.transitKnownForProduct(meta.productId) : true),
    }
    groups.set(key, current)
    return current
  }
  const seedGroup = (row: Record<string, unknown>) => {
    const key = lensKey(lens, row)
    if (!key.replace(/:/g, '')) return
    ensure(key, groupMeta(lens, row))
  }

  const unavailableBuckets = new Set(data.alerts
    .filter((row) => (
      (row.alert_type === 'master_data_missing' || row.alert_type === 'master_data_invalid')
      && row.warehouse_id
      && row.product_id
    ))
    .map((row) => `${row.warehouse_id}::${row.product_id}`))
  const demandForecastKnown = (row: { warehouse_id: string; product_id: string }) => (
    data.transitSnapshotAvailable && data.transitKnownForProduct(row.product_id) && !unavailableBuckets.has(`${row.warehouse_id}::${row.product_id}`)
  )

  if (lens === 'warehouse_product') {
    for (const row of data.requirements) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.demands) seedGroup(row as unknown as Record<string, unknown>)
  } else {
    for (const row of data.demands) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.allocations) seedGroup(row as unknown as Record<string, unknown>)
    for (const row of data.shortages) seedGroup(row as unknown as Record<string, unknown>)
  }

  if (lens === 'warehouse_product') {
    for (const row of data.demands) {
      if (!within(row.demand_date, period) || demandForecastKnown(row)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      group.forecastKnown = false
      group.required += toNumber(row.quantity_ton)
    }
    for (const row of data.requirements) {
      if (!overlaps(row.period_start, row.period_end, period)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      if (group.forecastKnown) {
        group.required += toNumber(row.required_qty_ton)
        group.allocated += toNumber(row.reserved_qty_ton)
        group.shortage += toNumber(row.shortage_qty_ton)
      }
    }
  } else {
    for (const row of data.demands) {
      if (!within(row.demand_date, period)) continue
      const group = ensure(lensKey(lens, row), groupMeta(lens, row))
      group.required += toNumber(row.quantity_ton)
      if (!demandForecastKnown(row)) group.forecastKnown = false
    }
    for (const row of data.allocations) {
      if (!within(row.required_date, period)) continue
      ensure(lensKey(lens, row), groupMeta(lens, row)).allocated += toNumber(row.allocated_qty_ton)
    }
    for (const row of data.shortages) {
      if (!within(row.demand_date, period)) continue
      ensure(lensKey(lens, row), groupMeta(lens, row)).shortage += toNumber(row.shortage_qty_ton)
    }
  }

  const alertCounts = new Map<string, { open: number; total: number }>()
  for (const alert of data.alerts) {
    if (alert.alert_type === 'overstock') continue
    const affectedDate = dateOnly(alert.affected_date)
    if (affectedDate && (affectedDate < period.start || affectedDate > period.end)) continue
    const key = lensKey(lens, alert)
    if (!key.replace(/:/g, '')) continue
    // Order-only demand is represented by the current calculation's shortage
    // alert.  It is a coverage input; unrelated alerts never affect quantities.
    if (alert.alert_type === 'order_coverage_shortage') {
      const group = ensure(key, groupMeta(lens, alert))
      const affectedQtyTon = toNumber(alert.affected_qty_ton)
      group.required += affectedQtyTon
      group.shortage += affectedQtyTon
    }
    const current = alertCounts.get(key) ?? { open: 0, total: 0 }
    current.total += 1
    if (alert.status === 'open') current.open += 1
    alertCounts.set(key, current)
  }

  return [...groups.values()].map((group) => {
    const forecastKnown = group.forecastKnown
    const coveragePercent = forecastKnown ? percent(group.allocated, group.required) : 0
    const shortage = forecastKnown ? group.shortage || Math.max(group.required - group.allocated, 0) : 0
    const alertCount = alertCounts.get(group.key) ?? { open: 0, total: 0 }
    const label = splitLabel(group.label)
    return {
      period,
      lens,
      rowKey: group.key,
      rowLabelPrimary: label.primary,
      rowLabelSecondary: label.secondary,
      customerId: 'customerId' in group.meta ? group.meta.customerId : null,
      warehouseId: 'warehouseId' in group.meta ? group.meta.warehouseId : null,
      productId: 'productId' in group.meta ? group.meta.productId : null,
      requiredQtyTon: formatNumber(group.required),
      allocatedQtyTon: formatNumber(group.allocated),
      shortageQtyTon: formatNumber(shortage),
      coveragePercent: coveragePercent.toFixed(1),
      openAlertCount: alertCount.open,
      totalAlertCount: alertCount.total,
      status: forecastKnown ? coverageStatus(coveragePercent, group.required) : 'unknown' as const,
      forecastKnown,
    }
  })
}

export function builtCellToRow(cell: ReturnType<typeof buildCellsForPeriod>[number], planModel: PlanModel): CoverageCellRow {
  return {
    plan_model: planModel,
    period_key: cell.period.key,
    period_label: cell.period.key === 'custom' ? `${cell.period.start} 至 ${cell.period.end}` : cell.period.label,
    period_start: cell.period.start,
    period_end: cell.period.end,
    lens: cell.lens,
    row_key: cell.rowKey,
    row_label_primary: cell.rowLabelPrimary,
    row_label_secondary: cell.rowLabelSecondary,
    customer_id: cell.customerId || null,
    warehouse_id: cell.warehouseId || null,
    product_id: cell.productId || null,
    required_qty_ton: cell.requiredQtyTon,
    allocated_qty_ton: cell.allocatedQtyTon,
    shortage_qty_ton: cell.shortageQtyTon,
    coverage_percent: cell.coveragePercent,
    open_alert_count: cell.openAlertCount,
    total_alert_count: cell.totalAlertCount,
    status: cell.status,
    forecast_known: cell.forecastKnown,
  }
}

export function buildRowsForPeriods(data: CoverageData, periods: Period[], lens: CoverageLens, planModel: PlanModel) {
  return periods.flatMap((period) => buildCellsForPeriod(data, period, lens).map((cell) => builtCellToRow(cell, planModel)))
}

export function summarizeCells(
  cells: Array<ReturnType<typeof buildCellsForPeriod>[number]>,
  transitSnapshotAvailable: boolean,
) {
  const primaryCells = cells.filter((cell) => cell.lens === 'warehouse_product' && cell.period.key === 'this_week')
  const forecastKnown = transitSnapshotAvailable && primaryCells.every((cell) => cell.forecastKnown)
  const totals = primaryCells.reduce(
    (summary, cell) => ({
      requiredQtyTon: summary.requiredQtyTon + Number(cell.requiredQtyTon),
      allocatedQtyTon: summary.allocatedQtyTon + Number(cell.allocatedQtyTon),
      shortageQtyTon: summary.shortageQtyTon + Number(cell.shortageQtyTon),
      openAlerts: summary.openAlerts + cell.openAlertCount,
    }),
    { requiredQtyTon: 0, allocatedQtyTon: 0, shortageQtyTon: 0, openAlerts: 0 },
  )
  return {
    periodKey: 'this_week',
    requiredQtyTon: formatNumber(totals.requiredQtyTon),
    allocatedQtyTon: forecastKnown ? formatNumber(totals.allocatedQtyTon) : null,
    shortageQtyTon: forecastKnown ? formatNumber(totals.shortageQtyTon) : null,
    coveragePercent: forecastKnown
      ? percent(totals.allocatedQtyTon, totals.requiredQtyTon).toFixed(1)
      : null,
    openAlerts: totals.openAlerts,
    forecastKnown,
  }
}

export function cellDto(row: CoverageCellRow) {
  const forecastKnown = row.forecast_known !== false
  return {
    planModel: row.plan_model,
    periodKey: row.period_key,
    periodLabel: row.period_label,
    periodStart: dateOnly(row.period_start),
    periodEnd: dateOnly(row.period_end),
    lens: row.lens,
    rowKey: row.row_key,
    labelPrimary: row.row_label_primary,
    labelSecondary: row.row_label_secondary,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    productId: row.product_id,
    requiredQtyTon: formatNumber(toNumber(row.required_qty_ton)),
    allocatedQtyTon: forecastKnown ? formatNumber(toNumber(row.allocated_qty_ton)) : null,
    shortageQtyTon: forecastKnown ? formatNumber(toNumber(row.shortage_qty_ton)) : null,
    coveragePercent: forecastKnown ? Number(row.coverage_percent).toFixed(1) : null,
    openAlertCount: Number(row.open_alert_count ?? 0),
    totalAlertCount: Number(row.total_alert_count ?? 0),
    status: row.status,
    forecastKnown,
  }
}

export function periodDto(row: Pick<CoverageCellRow, 'period_key' | 'period_label' | 'period_start' | 'period_end'>): Period {
  return {
    key: row.period_key,
    label: row.period_label,
    start: dateOnly(row.period_start),
    end: dateOnly(row.period_end),
  }
}
