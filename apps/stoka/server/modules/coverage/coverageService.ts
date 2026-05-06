import { dateOnly, endOfIsoWeekNumber, getIsoWeek, resolvePeriod, startOfIsoWeekNumber, today, weekBuckets } from '../../shared/dates'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { Queryable } from '../../shared/types'
import { listCustomerPlanDemandRows } from '../customerPlan/customerPlanService'

export type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_dc'

type AllocationLookupRow = {
  id: string
  demand_id: string
  customer_id: string
  dc_id: string
  product_id: string
  source_type: string
  source_id: string
  source_warehouse_id: string
  target_dc_id: string
  required_date: unknown
  available_date: unknown
  allocated_qty_ton: string
  status: string
  customer_name: string
  dc_name: string
  product_name: string
  warehouse_name: string
}

type ShortageLookupRow = {
  id: string
  demand_id: string
  customer_id: string
  dc_id: string
  product_id: string
  demand_date: unknown
  required_qty_ton: string
  allocated_qty_ton: string
  shortage_qty_ton: string
  affected_warehouse_id: string | null
  reason: string
  risk_level: string
  suggested_action: string
  status: string
  customer_name: string
  dc_name: string
  product_name: string
  warehouse_name: string | null
}

type AlertLookupRow = {
  id: string
  alert_type: string
  risk_level: string
  customer_id: string | null
  dc_id: string | null
  product_id: string | null
  affected_qty_ton: string | null
  affected_date: unknown
  reason: string
  suggested_action: string
  status: string
  created_at: unknown
}

type QuotaLookupRow = {
  id: string
  calculation_run_id: string | null
  customer_id: string
  dc_id: string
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
  dc_name: string
  warehouse_name: string
  product_name: string
}

type Period = { start: string; end: string; from?: string; to?: string; label?: string }

function within(date: unknown, period: Period) {
  const value = dateOnly(date)
  return value >= period.start && value <= period.end
}

function overlaps(start: unknown, end: unknown, period: Period) {
  return dateOnly(start) <= period.end && dateOnly(end) >= period.start
}

export function coverageStatus(coveragePercent: number): 'covered' | 'warning' | 'risk' | 'critical' | 'missing' {
  if (coveragePercent >= 100) return 'covered'
  if (coveragePercent >= 80) return 'warning'
  if (coveragePercent >= 50) return 'risk'
  if (coveragePercent > 0) return 'critical'
  return 'missing'
}

function add(map: Map<string, number>, key: string, value: unknown) {
  map.set(key, (map.get(key) ?? 0) + toNumber(value))
}

function formatNumber(value: number) {
  return toFixedTon(Math.max(value, 0))
}

function formatPercent(value: number) {
  return value.toFixed(1)
}

function percent(allocated: number, required: number) {
  if (required <= 0) return allocated > 0 ? 100 : 0
  return Math.min((allocated / required) * 100, 999)
}

function signedPercent(value: number) {
  return `${value >= 0 ? '+' : ''}${formatPercent(value)}`
}

function signedTon(value: number) {
  return `${value >= 0 ? '+' : ''}${value.toFixed(3)}`
}

function formatTimestampShanghai(value: unknown = new Date()) {
  const parsed = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(parsed.getTime())) return null
  return new Date(parsed.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19) + '+08:00'
}

async function getLastCalculationAt(pool: Queryable) {
  const result = await pool.query<{ created_at: unknown }>('select created_at from calculation_runs order by created_at desc limit 1')
  return result.rows[0] ? formatTimestampShanghai(result.rows[0].created_at) : null
}

function periodLabel(period: Period, periodName?: unknown) {
  const { isoWeek } = getIsoWeek(period.start)
  const name = String(periodName ?? '')
  if (name === 'next_week') return `下周 (W${isoWeek})`
  if (name === 'this_month') return `${period.start.slice(0, 7)}`
  if (name === 'next_30_days') return '未来 30 天'
  if (name === 'custom') return `自定义 (${period.start}~${period.end})`
  return `本周 (W${isoWeek})`
}

function periodResponse(period: Period, periodName?: unknown) {
  return {
    start: period.start,
    end: period.end,
    from: period.start,
    to: period.end,
    label: period.label ?? periodLabel(period, periodName),
  }
}

function splitLabel(label: string) {
  const [primary, ...rest] = label.split(' / ')
  return { primary: primary || label, secondary: rest.join(' / ') }
}

async function loadCoverageData(pool: Queryable) {
  const [demands, allocations, shortages, alerts, quotas] = await Promise.all([
    listCustomerPlanDemandRows(pool, { validOnly: true }),
    pool.query<AllocationLookupRow>(
      `select a.*, c.customer_name, dc.dc_name, p.product_name, w.warehouse_name
       from allocations a
       join customers c on c.id = a.customer_id
       join customer_dcs dc on dc.id = a.dc_id
       join products p on p.id = a.product_id
       join warehouses w on w.id = a.source_warehouse_id`,
    ),
    pool.query<ShortageLookupRow>(
      `select s.*, c.customer_name, dc.dc_name, p.product_name, w.warehouse_name
       from shortages s
       join customers c on c.id = s.customer_id
       join customer_dcs dc on dc.id = s.dc_id
       join products p on p.id = s.product_id
       left join warehouses w on w.id = s.affected_warehouse_id`,
    ),
    pool.query<AlertLookupRow>('select * from alerts'),
    pool.query<QuotaLookupRow>(
      `select q.*, c.customer_name, dc.dc_name, w.warehouse_name, p.product_name
       from dc_warehouse_quotas q
       join customers c on c.id = q.customer_id
       join customer_dcs dc on dc.id = q.dc_id
       join warehouses w on w.id = q.warehouse_id
       join products p on p.id = q.product_id`,
    ),
  ])
  return { demands, allocations: allocations.rows, shortages: shortages.rows, alerts: alerts.rows, quotas: quotas.rows }
}

function summarizeCustomerPeriod(data: Awaited<ReturnType<typeof loadCoverageData>>, period: Period) {
  const requiredByCustomer = new Map<string, number>()
  const allocatedByCustomer = new Map<string, number>()
  const shortageByCustomer = new Map<string, number>()

  for (const row of data.demands) {
    if (within(row.demand_date, period)) add(requiredByCustomer, row.customer_id, row.quantity_ton)
  }
  for (const row of data.allocations) {
    if (within(row.required_date, period)) add(allocatedByCustomer, row.customer_id, row.allocated_qty_ton)
  }
  for (const row of data.shortages) {
    if (within(row.demand_date, period)) add(shortageByCustomer, row.customer_id, row.shortage_qty_ton)
  }

  return { requiredByCustomer, allocatedByCustomer, shortageByCustomer }
}

export async function getCoverageBoard(
  pool: Queryable,
  periodName: unknown,
  asOf = today(),
  lens: CoverageLens = 'customer_product',
  customPeriod?: Period,
) {
  const period = customPeriod ?? resolvePeriod(periodName, asOf)
  const data = await loadCoverageData(pool)
  if (lens !== 'customer_product') {
    return {
      asOf: formatTimestampShanghai(),
      lastCalculationAt: await getLastCalculationAt(pool),
      ...buildLensCoverageBoard(data, period, lens, periodName),
    }
  }
  const previousPeriodLength = Math.max(1, Math.floor((Date.parse(`${period.end}T00:00:00.000Z`) - Date.parse(`${period.start}T00:00:00.000Z`)) / 86_400_000) + 1)
  const previousPeriod = resolvePeriod('next_30_days', period.start)
  previousPeriod.end = dateOnly(new Date(Date.parse(`${period.start}T00:00:00.000Z`) - 86_400_000))
  previousPeriod.start = dateOnly(new Date(Date.parse(`${period.start}T00:00:00.000Z`) - previousPeriodLength * 86_400_000))

  const currentSummary = summarizeCustomerPeriod(data, period)
  const previousSummary = summarizeCustomerPeriod(data, previousPeriod)
  const productRows = new Map<string, {
    customerId: string
    customerName: string
    productId: string
    productName: string
    requiredQtyTon: number
    allocatedQtyTon: number
    shortageQtyTon: number
  }>()
  const customerNames = new Map<string, string>()

  for (const row of data.demands) {
    if (!within(row.demand_date, period)) continue
    const key = `${row.customer_id}::${row.product_id}`
    customerNames.set(row.customer_id, row.customer_name ?? row.customer_id)
    const current = productRows.get(key) ?? {
      customerId: row.customer_id,
      customerName: row.customer_name ?? row.customer_id,
      productId: row.product_id,
      productName: row.product_name ?? row.product_id,
      requiredQtyTon: 0,
      allocatedQtyTon: 0,
      shortageQtyTon: 0,
    }
    current.requiredQtyTon += toNumber(row.quantity_ton)
    productRows.set(key, current)
  }

  for (const row of data.allocations) {
    if (!within(row.required_date, period)) continue
    const key = `${row.customer_id}::${row.product_id}`
    customerNames.set(row.customer_id, row.customer_name)
    const current = productRows.get(key) ?? {
      customerId: row.customer_id,
      customerName: row.customer_name,
      productId: row.product_id,
      productName: row.product_name,
      requiredQtyTon: 0,
      allocatedQtyTon: 0,
      shortageQtyTon: 0,
    }
    current.allocatedQtyTon += toNumber(row.allocated_qty_ton)
    productRows.set(key, current)
  }

  for (const row of data.shortages) {
    if (!within(row.demand_date, period)) continue
    const key = `${row.customer_id}::${row.product_id}`
    customerNames.set(row.customer_id, row.customer_name)
    const current = productRows.get(key) ?? {
      customerId: row.customer_id,
      customerName: row.customer_name,
      productId: row.product_id,
      productName: row.product_name,
      requiredQtyTon: 0,
      allocatedQtyTon: 0,
      shortageQtyTon: 0,
    }
    current.shortageQtyTon += toNumber(row.shortage_qty_ton)
    productRows.set(key, current)
  }

  const alertCounts = new Map<string, { total: number; open: number; P0: number; P1: number; P2: number; P3: number }>()
  for (const alert of data.alerts) {
    if (!alert.customer_id) continue
    const affectedDate = dateOnly(alert.affected_date)
    const inPeriod = affectedDate ? affectedDate >= period.start && affectedDate <= period.end : true
    if (!inPeriod) continue
    const current = alertCounts.get(alert.customer_id) ?? { total: 0, open: 0, P0: 0, P1: 0, P2: 0, P3: 0 }
    current.total += 1
    if (alert.status === 'open') current.open += 1
    if (alert.risk_level in current) current[alert.risk_level as 'P0' | 'P1' | 'P2' | 'P3'] += 1
    alertCounts.set(alert.customer_id, current)
  }

  const customerIds = new Set([
    ...currentSummary.requiredByCustomer.keys(),
    ...currentSummary.allocatedByCustomer.keys(),
    ...currentSummary.shortageByCustomer.keys(),
    ...customerNames.keys(),
  ])

  const rows = [...customerIds].map((customerId) => {
    const requiredQtyTon = currentSummary.requiredByCustomer.get(customerId) ?? 0
    const allocatedQtyTon = currentSummary.allocatedByCustomer.get(customerId) ?? 0
    const shortageQtyTon = currentSummary.shortageByCustomer.get(customerId) ?? Math.max(requiredQtyTon - allocatedQtyTon, 0)
    const coveragePercent = percent(allocatedQtyTon, requiredQtyTon)
    const previousCoverage = percent(
      previousSummary.allocatedByCustomer.get(customerId) ?? 0,
      previousSummary.requiredByCustomer.get(customerId) ?? 0,
    )
    const products = [...productRows.values()]
      .filter((row) => row.customerId === customerId)
      .map((row) => {
        const rowCoverage = percent(row.allocatedQtyTon, row.requiredQtyTon)
        return {
          productId: row.productId,
          productName: row.productName,
          requiredQtyTon: formatNumber(row.requiredQtyTon),
          allocatedQtyTon: formatNumber(row.allocatedQtyTon),
          shortageQtyTon: formatNumber(row.shortageQtyTon || Math.max(row.requiredQtyTon - row.allocatedQtyTon, 0)),
          coveragePercent: formatPercent(rowCoverage),
          status: coverageStatus(rowCoverage),
        }
      })
      .sort((left, right) => Number(right.shortageQtyTon) - Number(left.shortageQtyTon))

    return {
      customerId,
      customerName: customerNames.get(customerId) ?? customerId,
      period,
      requiredQtyTon: formatNumber(requiredQtyTon),
      allocatedQtyTon: formatNumber(allocatedQtyTon),
      shortageQtyTon: formatNumber(shortageQtyTon),
      coveragePercent: formatPercent(coveragePercent),
      deltaVsPreviousPeriod: {
        coveragePercent: signedPercent(coveragePercent - previousCoverage),
        shortageQtyTon: signedTon(shortageQtyTon - (previousSummary.shortageByCustomer.get(customerId) ?? 0)),
      },
      status: coverageStatus(coveragePercent),
      alertCounts: alertCounts.get(customerId) ?? { total: 0, open: 0, P0: 0, P1: 0, P2: 0, P3: 0 },
      products,
    }
  })

  rows.sort((left, right) => (
    Number(right.shortageQtyTon) - Number(left.shortageQtyTon) ||
    Number(left.coveragePercent) - Number(right.coveragePercent) ||
    left.customerName.localeCompare(right.customerName)
  ))

  return {
    asOf: formatTimestampShanghai(),
    lastCalculationAt: await getLastCalculationAt(pool),
    period: periodResponse(period, periodName),
    rows,
  }
}

function buildLensCoverageBoard(
  data: Awaited<ReturnType<typeof loadCoverageData>>,
  period: Period,
  lens: CoverageLens,
  periodName?: unknown,
) {
  const groups = new Map<string, {
    key: string
    label: string
    meta: ReturnType<typeof groupMeta>
    requiredQtyTon: number
    allocatedQtyTon: number
    shortageQtyTon: number
  }>()
  const ensure = (key: string, meta: ReturnType<typeof groupMeta>) => {
    const current = groups.get(key) ?? {
      key,
      label: meta.label,
      meta,
      requiredQtyTon: 0,
      allocatedQtyTon: 0,
      shortageQtyTon: 0,
    }
    groups.set(key, current)
    return current
  }

  if (lens === 'warehouse_product') {
    for (const quota of data.quotas) {
      if (!overlaps(quota.period_start, quota.period_end, period)) continue
      ensure(lensKey(lens, quota), groupMeta(lens, quota)).requiredQtyTon += toNumber(quota.required_qty_ton)
      ensure(lensKey(lens, quota), groupMeta(lens, quota)).allocatedQtyTon += toNumber(quota.reserved_qty_ton)
      ensure(lensKey(lens, quota), groupMeta(lens, quota)).shortageQtyTon += toNumber(quota.shortage_qty_ton)
    }
  } else {
    for (const demand of data.demands) {
      if (!within(demand.demand_date, period)) continue
      ensure(lensKey(lens, demand), groupMeta(lens, demand)).requiredQtyTon += toNumber(demand.quantity_ton)
    }
  }

  for (const allocation of data.allocations) {
    if (!within(allocation.required_date, period)) continue
    ensure(lensKey(lens, allocation), groupMeta(lens, allocation)).allocatedQtyTon += toNumber(allocation.allocated_qty_ton)
  }
  for (const shortage of data.shortages) {
    if (!within(shortage.demand_date, period)) continue
    const source = lens === 'warehouse_product' ? { ...shortage, warehouse_id: shortage.affected_warehouse_id } : shortage
    ensure(lensKey(lens, source), groupMeta(lens, source)).shortageQtyTon += toNumber(shortage.shortage_qty_ton)
  }

  const rows = [...groups.values()].map((group) => {
    const coveragePercent = percent(group.allocatedQtyTon, group.requiredQtyTon)
    const shortageQtyTon = group.shortageQtyTon || Math.max(group.requiredQtyTon - group.allocatedQtyTon, 0)
    return {
      customerId: group.key,
      customerName: group.label,
      meta: group.meta,
      period,
      requiredQtyTon: formatNumber(group.requiredQtyTon),
      allocatedQtyTon: formatNumber(group.allocatedQtyTon),
      shortageQtyTon: formatNumber(shortageQtyTon),
      coveragePercent: formatPercent(coveragePercent),
      deltaVsPreviousPeriod: null,
      status: coverageStatus(coveragePercent),
      alertCounts: { total: 0, open: 0, P0: 0, P1: 0, P2: 0, P3: 0 },
      products: [{
        productId: String(group.meta.productId ?? group.meta.dcId ?? group.key),
        productName: lens === 'warehouse_product' ? '仓库 SKU 汇总' : '客户 DC 汇总',
        meta: group.meta,
        requiredQtyTon: formatNumber(group.requiredQtyTon),
        allocatedQtyTon: formatNumber(group.allocatedQtyTon),
        shortageQtyTon: formatNumber(shortageQtyTon),
        coveragePercent: formatPercent(coveragePercent),
        status: coverageStatus(coveragePercent),
      }],
    }
  })
  rows.sort((left, right) => (
    Number(right.shortageQtyTon) - Number(left.shortageQtyTon) ||
    Number(left.coveragePercent) - Number(right.coveragePercent) ||
    left.customerName.localeCompare(right.customerName)
  ))
  return { period: periodResponse(period, periodName), rows }
}

function lensKey(lens: CoverageLens, row: { customer_id?: string | null; dc_id?: string | null; product_id?: string | null; warehouse_id?: string | null; source_warehouse_id?: string | null }) {
  if (lens === 'warehouse_product') return `${row.warehouse_id ?? row.source_warehouse_id ?? ''}::${row.product_id ?? ''}`
  if (lens === 'customer_dc') return `${row.customer_id ?? ''}::${row.dc_id ?? ''}`
  return `${row.customer_id ?? ''}::${row.product_id ?? ''}`
}

function groupMeta(
  lens: CoverageLens,
  row: {
    customer_id?: string | null
    dc_id?: string | null
    product_id?: string | null
    warehouse_id?: string | null
    source_warehouse_id?: string | null
    customer_name?: string | null
    dc_name?: string | null
    product_name?: string | null
    warehouse_name?: string | null
  },
) {
  if (lens === 'warehouse_product') {
    return {
      warehouseId: row.warehouse_id ?? row.source_warehouse_id ?? '',
      productId: row.product_id ?? '',
      label: `${row.warehouse_name ?? row.warehouse_id ?? row.source_warehouse_id ?? '未配置仓'} / ${row.product_name ?? row.product_id ?? '未配置产品'}`,
    }
  }
  if (lens === 'customer_dc') {
    return {
      customerId: row.customer_id ?? '',
      dcId: row.dc_id ?? '',
      label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.dc_name ?? row.dc_id ?? '未配置 DC'}`,
    }
  }
  return {
    customerId: row.customer_id ?? '',
    productId: row.product_id ?? '',
    label: `${row.customer_name ?? row.customer_id ?? '未配置客户'} / ${row.product_name ?? row.product_id ?? '未配置产品'}`,
  }
}

export async function getCoverageMatrix(pool: Queryable, lens: CoverageLens, from: unknown, weeksValue: unknown) {
  const weeks = Math.max(1, Math.min(Number(weeksValue ?? 8) || 8, 26))
  const buckets = weekBuckets(typeof from === 'string' ? from : today(), weeks)
  const data = await loadCoverageData(pool)
  const groups = new Map<string, { key: string; label: string; meta: Record<string, unknown> }>()
  const cells = new Map<string, { required: number; allocated: number; shortage: number }>()

  const ensureCell = (key: string, bucketIndex: number) => {
    const cellKey = `${key}::${bucketIndex}`
    const cell = cells.get(cellKey) ?? { required: 0, allocated: 0, shortage: 0 }
    cells.set(cellKey, cell)
    return cell
  }

  const addGroup = (key: string, meta: ReturnType<typeof groupMeta>) => {
    groups.set(key, { key, label: meta.label, meta })
  }

  if (lens === 'warehouse_product' && data.quotas.length > 0) {
    for (const quota of data.quotas) {
      const key = lensKey(lens, quota)
      addGroup(key, groupMeta(lens, quota))
      buckets.forEach((bucket) => {
        if (!overlaps(quota.period_start, quota.period_end, bucket)) return
        const cell = ensureCell(key, bucket.index)
        cell.required += toNumber(quota.required_qty_ton)
        cell.allocated += toNumber(quota.reserved_qty_ton)
        cell.shortage += toNumber(quota.shortage_qty_ton)
      })
    }
  } else {
    for (const demand of data.demands) {
      if (lens === 'warehouse_product') continue
      const key = lensKey(lens, demand)
      addGroup(key, groupMeta(lens, demand))
      const bucket = buckets.find((item) => within(demand.demand_date, item))
      if (bucket) ensureCell(key, bucket.index).required += toNumber(demand.quantity_ton)
    }
  }

  for (const allocation of data.allocations) {
    const key = lensKey(lens, allocation)
    addGroup(key, groupMeta(lens, allocation))
    const bucket = buckets.find((item) => within(allocation.required_date, item))
    if (bucket) ensureCell(key, bucket.index).allocated += toNumber(allocation.allocated_qty_ton)
  }
  for (const shortage of data.shortages) {
    const key = lensKey(lens, lens === 'warehouse_product' ? { ...shortage, warehouse_id: shortage.affected_warehouse_id } : shortage)
    addGroup(key, groupMeta(lens, lens === 'warehouse_product' ? { ...shortage, warehouse_id: shortage.affected_warehouse_id } : shortage))
    const bucket = buckets.find((item) => within(shortage.demand_date, item))
    if (bucket) ensureCell(key, bucket.index).shortage += toNumber(shortage.shortage_qty_ton)
  }

  const rows = [...groups.values()]
    .map((group) => ({
      ...group,
      cells: buckets.map((bucket) => {
        const cell = cells.get(`${group.key}::${bucket.index}`) ?? { required: 0, allocated: 0, shortage: 0 }
        const coveragePercent = percent(cell.allocated, cell.required)
        return {
          isoYear: bucket.isoYear,
          isoWeek: bucket.isoWeek,
          weekStart: bucket.start,
          weekEnd: bucket.end,
          from: bucket.from,
          to: bucket.to,
          requiredQtyTon: formatNumber(cell.required),
          allocatedQtyTon: formatNumber(cell.allocated),
          shortageQtyTon: formatNumber(cell.shortage || Math.max(cell.required - cell.allocated, 0)),
          coveragePercent: formatPercent(coveragePercent),
          status: coverageStatus(coveragePercent),
          tooltip: coveragePercent > 150 ? '已分配 > 1.5× 需求，请检查压仓风险' : null,
        }
      }),
    }))
    .sort((left, right) => {
      const leftShortage = left.cells.reduce((sum, cell) => sum + Number(cell.shortageQtyTon), 0)
      const rightShortage = right.cells.reduce((sum, cell) => sum + Number(cell.shortageQtyTon), 0)
      return rightShortage - leftShortage || left.label.localeCompare(right.label)
    })

  return {
    lens,
    weeks: buckets.map((bucket) => ({
      index: bucket.index,
      isoYear: bucket.isoYear,
      isoWeek: bucket.isoWeek,
      start: bucket.start,
      end: bucket.end,
      from: bucket.from,
      to: bucket.to,
      label: bucket.label,
    })),
    rows: rows.map((row) => ({ ...row, label: splitLabel(row.label) })),
  }
}

export async function getCoverageCell(
  pool: Queryable,
  lens: CoverageLens,
  query: Record<string, unknown>,
) {
  const rowKey = typeof query.rowKey === 'string' ? query.rowKey : ''
  const isoYear = Number(query.isoYear)
  const isoWeek = Number(query.isoWeek)
  if (rowKey && Number.isInteger(isoYear) && Number.isInteger(isoWeek)) {
    const [first, second] = rowKey.split('::')
    query.weekStart = startOfIsoWeekNumber(isoYear, isoWeek)
    query.weekEnd = endOfIsoWeekNumber(isoYear, isoWeek)
    if (lens === 'warehouse_product') {
      query.warehouseId = first
      query.productId = second
    } else if (lens === 'customer_dc') {
      query.customerId = first
      query.dcId = second
    } else {
      query.customerId = first
      query.productId = second
    }
  }
  const period = {
    start: typeof query.weekStart === 'string' ? query.weekStart : today(),
    end: typeof query.weekEnd === 'string' ? query.weekEnd : typeof query.weekStart === 'string' ? query.weekStart : today(),
  }
  const data = await loadCoverageData(pool)
  const expectedKey =
    lens === 'warehouse_product'
      ? `${String(query.warehouseId ?? '')}::${String(query.productId ?? '')}`
      : lens === 'customer_dc'
        ? `${String(query.customerId ?? '')}::${String(query.dcId ?? '')}`
        : `${String(query.customerId ?? '')}::${String(query.productId ?? '')}`

  const matches = (row: Record<string, unknown>) => lensKey(lens, row) === expectedKey
  const matchesWarehouseShortage = (row: ShortageLookupRow) =>
    lens === 'warehouse_product'
      ? `${row.affected_warehouse_id ?? ''}::${row.product_id}` === expectedKey
      : matches(row as unknown as Record<string, unknown>)

  const demands = data.demands.filter((row) => lens !== 'warehouse_product' && matches(row) && within(row.demand_date, period))
  const allocations = data.allocations.filter((row) => matches(row as unknown as Record<string, unknown>) && within(row.required_date, period))
  const shortages = data.shortages.filter((row) => matchesWarehouseShortage(row) && within(row.demand_date, period))
  const quotas = data.quotas.filter((row) => matches(row as unknown as Record<string, unknown>) && overlaps(row.period_start, row.period_end, period))
  const alerts = data.alerts.filter((row) => {
    if (lens === 'warehouse_product') return row.product_id === query.productId
    if (lens === 'customer_dc') return row.customer_id === query.customerId && row.dc_id === query.dcId
    return row.customer_id === query.customerId && row.product_id === query.productId
  })

  const totalDemand = demands.reduce((sum, row) => sum + toNumber(row.quantity_ton), 0)
  const sourceTiers = [...new Set(demands.map((row) => row.source_tier))]
  const sourceDemandIds = [...new Set(demands.flatMap((row) => (
    Array.isArray((row as { source_demand_ids?: unknown }).source_demand_ids)
      ? (row as { source_demand_ids: string[] }).source_demand_ids
      : [String(row.source_demand_id ?? '')]
  )).filter(Boolean))]
  const shortageQty = shortages.reduce((sum, row) => sum + toNumber(row.shortage_qty_ton), 0)
  const firstShortage = shortages[0]
  const contextSource = demands[0] ?? allocations[0] ?? shortages[0] ?? quotas[0]

  return {
    lens,
    period,
    group: query,
    context: {
      customerId: query.customerId ?? null,
      customerName: contextSource && 'customer_name' in contextSource ? contextSource.customer_name ?? null : null,
      dcId: query.dcId ?? null,
      dcName: contextSource && 'dc_name' in contextSource ? contextSource.dc_name ?? null : null,
      productId: query.productId ?? null,
      productName: contextSource && 'product_name' in contextSource ? contextSource.product_name ?? null : null,
      warehouseId: query.warehouseId ?? null,
      warehouseName: contextSource && 'warehouse_name' in contextSource ? contextSource.warehouse_name ?? null : null,
      isoYear: Number.isInteger(isoYear) ? isoYear : null,
      isoWeek: Number.isInteger(isoWeek) ? isoWeek : null,
      weekRange: `${period.start.slice(5)}-${period.end.slice(5)}`,
    },
    effectiveDemand: {
      totalQtyTon: formatNumber(totalDemand),
      sourceTier: sourceTiers[0] ?? null,
      sourceDemandIds,
      supersededHistory: [],
    },
    demands,
    allocations: allocations.map((row) => ({
      ...row,
      required_date: dateOnly(row.required_date),
      available_date: dateOnly(row.available_date),
      sourceType: row.source_type,
      warehouseId: row.source_warehouse_id,
      warehouseName: row.warehouse_name,
      qtyTon: row.allocated_qty_ton,
      availableDate: dateOnly(row.available_date),
    })),
    shortage: firstShortage ? {
      qtyTon: formatNumber(shortageQty),
      reason: firstShortage.reason,
      riskLevel: firstShortage.risk_level,
      suggestedAction: firstShortage.suggested_action,
    } : { qtyTon: '0.000', reason: null, riskLevel: null, suggestedAction: null },
    shortages: shortages.map((row) => ({ ...row, demand_date: dateOnly(row.demand_date) })),
    quotas: quotas.map((row) => ({ ...row, period_start: dateOnly(row.period_start), period_end: dateOnly(row.period_end) })),
    alerts: alerts.map((row) => ({
      ...row,
      type: row.alert_type,
      riskLevel: row.risk_level,
      affected_date: dateOnly(row.affected_date),
      created_at: dateOnly(row.created_at),
    })),
  }
}

export async function buildCoverageSnapshotSummary(pool: Queryable, asOf = today()) {
  const board = await getCoverageBoard(pool, 'next_30_days', asOf)
  const matrix = await getCoverageMatrix(pool, 'customer_product', asOf, 8)
  const totals = board.rows.reduce(
    (summary, row) => ({
      requiredQtyTon: summary.requiredQtyTon + Number(row.requiredQtyTon),
      allocatedQtyTon: summary.allocatedQtyTon + Number(row.allocatedQtyTon),
      shortageQtyTon: summary.shortageQtyTon + Number(row.shortageQtyTon),
      openAlerts: summary.openAlerts + row.alertCounts.open,
    }),
    { requiredQtyTon: 0, allocatedQtyTon: 0, shortageQtyTon: 0, openAlerts: 0 },
  )
  return {
    period: board.period,
    totals: {
      requiredQtyTon: formatNumber(totals.requiredQtyTon),
      allocatedQtyTon: formatNumber(totals.allocatedQtyTon),
      shortageQtyTon: formatNumber(totals.shortageQtyTon),
      coveragePercent: Number(percent(totals.allocatedQtyTon, totals.requiredQtyTon).toFixed(1)),
      openAlerts: totals.openAlerts,
    },
    customers: board.rows.map((row) => ({
      customerId: row.customerId,
      customerName: row.customerName,
      coveragePercent: row.coveragePercent,
      shortageQtyTon: row.shortageQtyTon,
      products: row.products.map((product) => ({
        productId: product.productId,
        productName: product.productName,
        coveragePercent: product.coveragePercent,
        shortageQtyTon: product.shortageQtyTon,
      })),
    })),
    items: matrix.rows.flatMap((row) => row.cells.map((cell) => ({
      key: `${String(row.meta.customerId ?? '')}::${String(row.meta.productId ?? '')}::${cell.weekStart}`,
      customerId: String(row.meta.customerId ?? ''),
      customerName: String(row.label.primary ?? ''),
      productId: String(row.meta.productId ?? ''),
      productName: String(row.label.secondary ?? ''),
      weekStart: cell.weekStart,
      weekEnd: cell.weekEnd,
      coveragePercent: Number(cell.coveragePercent),
      shortageQtyTon: cell.shortageQtyTon,
    }))),
  }
}
