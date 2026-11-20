import type { ActualPickupRow, CustomerPlanRow } from '../../types'

type PlanSplit = CustomerPlanRow['splits'][number]
type PlanWarehouse = { plan: CustomerPlanRow; split: PlanSplit | null }

export type PlanAchievement = {
  originalQtyTon: number | null
  orderedQtyTon: number | null
  ratePct: number | null
  reason: 'orders_permission' | 'missing_data' | null
}

function quantity(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function bucketKey(customerId: string, productId: string, warehouseId: string) {
  return JSON.stringify([customerId, productId, warehouseId])
}

function result(original: number | null, ordered: number | null, reason: PlanAchievement['reason']): PlanAchievement {
  const originalQtyTon = original === null ? null : Number(original.toFixed(6))
  const orderedQtyTon = ordered === null ? null : Number(ordered.toFixed(6))
  return {
    originalQtyTon,
    orderedQtyTon,
    ratePct: !reason && originalQtyTon !== null && originalQtyTon > 0 && orderedQtyTon !== null
      ? Number((orderedQtyTon / originalQtyTon * 100).toFixed(1))
      : null,
    reason,
  }
}

/**
 * Read-only comparison of the complete, authorized order list with original
 * plan splits. This is customer call-off, not confirmed physical dispatch.
 * Future-dated posted orders inside the period are already registered call-off.
 * No amplification, time-takeover proration or SKU substitution applies here.
 */
export function createPlanAchievementReader(orders: ActualPickupRow[], canReadOrders: boolean) {
  const buckets = new Map<string, ActualPickupRow[]>()
  if (canReadOrders) {
    for (const order of orders) {
      if (order.status !== 'posted') continue
      const key = bucketKey(order.customerId, order.productId, order.warehouseId)
      const bucket = buckets.get(key) ?? []
      bucket.push(order)
      buckets.set(key, bucket)
    }
  }

  // Each order retains its business identity. Equal quantities/dates/warehouses
  // from different Feishu records remain separate orders.
  function matchingOrders(plan: CustomerPlanRow, split: PlanSplit | null) {
    if (!split || !validDate(plan.planStartDate) || !validDate(plan.planEndDate)
      || plan.planStartDate > plan.planEndDate) return null
    const bucket = buckets.get(bucketKey(plan.customerId, plan.productId, split.warehouseId)) ?? []
    if (bucket.some((order) => order.arrivalDate !== null && !validDate(order.arrivalDate))) return null
    return bucket.filter((order) => order.arrivalDate !== null && order.arrivalDate >= plan.planStartDate && order.arrivalDate <= plan.planEndDate)
  }

  function summary(rows: readonly PlanWarehouse[]): PlanAchievement {
    let original = 0
    let missingOriginal = false
    let missingOrders = false
    const seenSplits = new Set<string>()
    const seenOrders = new Map<string, number>()
    for (const { plan, split } of rows) {
      const splitKey = JSON.stringify([plan.id, split?.id ?? null])
      if (seenSplits.has(splitKey)) continue
      seenSplits.add(splitKey)
      const baseline = quantity(split?.splitQtyTon)
      if (baseline === null) missingOriginal = true
      else original += baseline
      if (!canReadOrders) continue
      const matching = matchingOrders(plan, split)
      if (matching === null) {
        missingOrders = true
        continue
      }
      for (const order of matching) {
        const amount = quantity(order.qtyTon)
        const previous = seenOrders.get(order.id)
        if (!order.id || amount === null || (previous !== undefined && previous !== amount)) {
          missingOrders = true
          continue
        }
        seenOrders.set(order.id, amount)
      }
    }
    const ordered = [...seenOrders.values()].reduce((sum, value) => sum + value, 0)
    return result(
      missingOriginal ? null : original,
      !canReadOrders || missingOrders ? null : ordered,
      !canReadOrders ? 'orders_permission' : missingOriginal || missingOrders ? 'missing_data' : null,
    )
  }

  const cache = new WeakMap<CustomerPlanRow, Map<PlanSplit | null, PlanAchievement>>()
  function forSplit(plan: CustomerPlanRow, split: PlanSplit | null): PlanAchievement {
    const splits = cache.get(plan) ?? new Map<PlanSplit | null, PlanAchievement>()
    const cached = splits.get(split)
    if (cached) return cached
    const achievement = summary([{ plan, split }])
    splits.set(split, achievement)
    cache.set(plan, splits)
    return achievement
  }

  // The table footer takes a union of matched order IDs, so overlapping plans
  // never multiply the call-off total. Individual rows remain period comparisons,
  // not an invented allocation of each order to one particular plan.
  return { forSplit, summary }
}
