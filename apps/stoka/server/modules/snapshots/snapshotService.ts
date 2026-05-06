import { badRequest, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import type { Queryable } from '../../shared/types'
import { buildCoverageSnapshotSummary } from '../coverage/coverageService'
import { logOperation } from '../operationLog/operationLogService'
import { getParameterNumber } from '../parameters/parameterService'

type SnapshotRow = {
  id: string
  calculation_run_id: string
  created_at: unknown
  summary_json: unknown
  pinned: boolean
}

type SnapshotSummary = {
  totals?: {
    requiredQtyTon?: string
    allocatedQtyTon?: string
    shortageQtyTon?: string
    coveragePercent?: number
    openAlerts?: number
  }
  customers?: Array<{
    customerId: string
    customerName: string
    coveragePercent: number
    shortageQtyTon: string
    products?: Array<{
      productId: string
      productName: string
      coveragePercent: number
      shortageQtyTon: string
    }>
  }>
  items?: Array<{
    key: string
    customerId: string
    customerName: string
    productId: string
    productName: string
    weekStart: string
    weekEnd: string
    coveragePercent: number
    shortageQtyTon: string
  }>
}

function normalizeSummary(value: unknown): SnapshotSummary {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as SnapshotSummary
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' ? (value as SnapshotSummary) : {}
}

function snapshotDto(row: SnapshotRow) {
  return {
    id: row.id,
    calculationRunId: row.calculation_run_id,
    createdAt: row.created_at,
    summaryJson: normalizeSummary(row.summary_json),
    pinned: row.pinned,
  }
}

export async function cleanupPlanSnapshots(pool: Queryable) {
  const retentionDays = await getParameterNumber(pool, 'snapshot_retention_days', 180)
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString()
  const result = await pool.query<{ id: string }>(
    `delete from plan_snapshots
     where pinned = false
       and created_at < $1::timestamptz
     returning id`,
    [cutoff],
  )
  return { deleted: result.rows.map((row) => row.id), retentionDays }
}

export async function createPlanSnapshot(pool: Queryable, calculationRunId: string, asOf?: string) {
  const summary = await buildCoverageSnapshotSummary(pool, asOf)
  const id = createId('SNAP')
  const result = await pool.query<SnapshotRow>(
    `insert into plan_snapshots (id, calculation_run_id, summary_json)
     values ($1, $2, $3)
     returning *`,
    [id, calculationRunId, JSON.stringify(summary)],
  )
  await cleanupPlanSnapshots(pool)
  return snapshotDto(result.rows[0])
}

export async function listPlanSnapshots(
  pool: Queryable,
  filters: { from?: unknown; to?: unknown; pinnedOnly?: unknown } = {},
) {
  const clauses: string[] = []
  const values: unknown[] = []
  if (typeof filters.from === 'string' && filters.from) {
    values.push(filters.from)
    clauses.push(`created_at >= $${values.length}::timestamptz`)
  }
  if (typeof filters.to === 'string' && filters.to) {
    values.push(filters.to)
    clauses.push(`created_at <= $${values.length}::timestamptz`)
  }
  if (String(filters.pinnedOnly ?? '') === 'true') {
    clauses.push('pinned = true')
  }
  const whereClause = clauses.length ? `where ${clauses.join(' and ')}` : ''
  const result = await pool.query<SnapshotRow>(
    `select *
     from plan_snapshots
     ${whereClause}
     order by pinned desc, created_at desc
     limit 50`,
    values,
  )
  return result.rows.map(snapshotDto)
}

async function getSnapshot(pool: Queryable, id: string) {
  const result = await pool.query<SnapshotRow>('select * from plan_snapshots where id = $1', [id])
  const row = result.rows[0]
  if (!row) notFound('计划快照不存在')
  return row
}

async function getDefaultSnapshots(pool: Queryable): Promise<{ from: SnapshotRow; to: SnapshotRow }> {
  const latest = await pool.query<SnapshotRow>('select * from plan_snapshots order by created_at desc limit 1')
  const to = latest.rows[0]
  if (!to) notFound('暂无计划快照')

  const prior = await pool.query<SnapshotRow>(
    `select *
     from plan_snapshots
     where created_at <= $1::timestamptz - interval '7 days'
     order by created_at desc
     limit 1`,
    [to.created_at],
  )
  if (prior.rows[0]) return { from: prior.rows[0], to }

  const fallback = await pool.query<SnapshotRow>(
    `select *
     from plan_snapshots
     where id <> $1
     order by created_at asc
     limit 1`,
    [to.id],
  )
  if (!fallback.rows[0]) badRequest('至少需要两个计划快照才能比较')
  return { from: fallback.rows[0], to }
}

function productSummary(summary: SnapshotSummary) {
  const rows = new Map<string, {
    customerId: string
    customerName: string
    productId: string
    productName: string
    weekStart?: string
    weekEnd?: string
    coveragePercent: number
    shortageQtyTon: number
  }>()
  if (summary.items?.length) {
    for (const item of summary.items) {
      rows.set(item.key, {
        customerId: item.customerId,
        customerName: item.customerName,
        productId: item.productId,
        productName: item.productName,
        weekStart: item.weekStart,
        weekEnd: item.weekEnd,
        coveragePercent: Number(item.coveragePercent ?? 0),
        shortageQtyTon: Number(item.shortageQtyTon ?? 0),
      })
    }
    return rows
  }

  for (const customer of summary.customers ?? []) {
    for (const product of customer.products ?? []) {
      rows.set(`${customer.customerId}::${product.productId}`, {
        customerId: customer.customerId,
        customerName: customer.customerName,
        productId: product.productId,
        productName: product.productName,
        coveragePercent: Number(product.coveragePercent ?? 0),
        shortageQtyTon: Number(product.shortageQtyTon ?? 0),
      })
    }
  }
  return rows
}

function diffSnapshots(from: SnapshotSummary, to: SnapshotSummary) {
  const fromProducts = productSummary(from)
  const toProducts = productSummary(to)
  const keys = new Set([...fromProducts.keys(), ...toProducts.keys()])
  const improved = []
  const worsened = []
  const newRisks = []
  const resolved = []

  for (const key of keys) {
    const before = fromProducts.get(key)
    const after = toProducts.get(key)
    const beforeShortage = before?.shortageQtyTon ?? 0
    const afterShortage = after?.shortageQtyTon ?? 0
    const row = {
      customerId: after?.customerId ?? before?.customerId,
      customerName: after?.customerName ?? before?.customerName,
      productId: after?.productId ?? before?.productId,
      productName: after?.productName ?? before?.productName,
      weekStart: after?.weekStart ?? before?.weekStart,
      weekEnd: after?.weekEnd ?? before?.weekEnd,
      fromCoveragePercent: before?.coveragePercent ?? 0,
      toCoveragePercent: after?.coveragePercent ?? 0,
      fromShortageQtyTon: beforeShortage.toFixed(3),
      toShortageQtyTon: afterShortage.toFixed(3),
    }
    const coverageDelta = row.toCoveragePercent - row.fromCoveragePercent
    const shortageDelta = afterShortage - beforeShortage
    if (beforeShortage <= 0 && afterShortage > 0) newRisks.push(row)
    if (beforeShortage > 0 && afterShortage <= 0) resolved.push(row)
    if (coverageDelta >= 5 || shortageDelta <= -5) improved.push(row)
    if (coverageDelta <= -5 || shortageDelta >= 5) worsened.push(row)
  }

  return {
    totalsDelta: {
      coveragePercent: Number((Number(to.totals?.coveragePercent ?? 0) - Number(from.totals?.coveragePercent ?? 0)).toFixed(1)),
      shortageQtyTon: (Number(to.totals?.shortageQtyTon ?? 0) - Number(from.totals?.shortageQtyTon ?? 0)).toFixed(3),
      openAlerts: Number(to.totals?.openAlerts ?? 0) - Number(from.totals?.openAlerts ?? 0),
    },
    improved,
    worsened,
    newRisks,
    resolved,
    newShortages: newRisks,
    resolvedShortages: resolved,
    changedCoverage: [...improved, ...worsened],
  }
}

export async function getPlanSnapshotDiff(pool: Queryable, fromId?: unknown, toId?: unknown) {
  const pair =
    typeof fromId === 'string' && fromId && typeof toId === 'string' && toId
      ? { from: await getSnapshot(pool, fromId), to: await getSnapshot(pool, toId) }
      : await getDefaultSnapshots(pool)
  const from = snapshotDto(pair.from)
  const to = snapshotDto(pair.to)
  const categories = diffSnapshots(from.summaryJson, to.summaryJson)
  return {
    baseline: { id: from.id, createdAt: from.createdAt },
    target: { id: to.id, createdAt: to.createdAt },
    from,
    to,
    improved: categories.improved,
    worsened: categories.worsened,
    newRisks: categories.newRisks,
    resolved: categories.resolved,
    categories,
  }
}

export async function setSnapshotPinned(pool: Queryable, userId: string | undefined, id: string, pinned: boolean) {
  const result = await pool.query<SnapshotRow>(
    `update plan_snapshots
     set pinned = $2
     where id = $1
     returning *`,
    [id, pinned],
  )
  const row = result.rows[0]
  if (!row) notFound('计划快照不存在')
  await logOperation(pool, {
    userId,
    actionType: pinned ? 'snapshot_pin' : 'snapshot_unpin',
    objectType: 'plan_snapshot',
    objectId: id,
    newValue: { id, pinned },
  })
  return snapshotDto(row)
}
