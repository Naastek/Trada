import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import type { Queryable } from '../../shared/types.js'
import { planPackageShareInRange } from '../customerPlan/planPackageSchedule.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from '../customerPlan/personalPlanView.js'
import { withPlanAnalysisReadSnapshot } from '../planAnalysis/planAnalysisReadSnapshot.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'

export type PlanProgressPeriod = {
  key: string
  start: string
  end: string
}

export type PlanProgress = {
  planQtyTon: number | null
  orderQtyTon: number | null
  achievementPct: number | null
  status: 'unavailable' | 'no_plan' | 'zero_plan' | 'ready'
}

type ProgressTotal = {
  planQtyTon: number
  orderQtyTon: number
  hasPlan: boolean
}

function monthRange(date: string) {
  const month = date.slice(0, 7)
  const start = `${month}-01`
  const endDate = new Date(`${start}T00:00:00Z`)
  endDate.setUTCMonth(endDate.getUTCMonth() + 1, 0)
  return { month, start, end: endDate.toISOString().slice(0, 10), days: endDate.getUTCDate() }
}

/**
 * Plan execution deliberately has a separate read model from inventory
 * forecasting. It compares the complete effective plan share with current
 * Feishu orders in each displayed period; neither inventory baselines nor
 * order deduction can clip either number.
 */
export async function planProgressForPeriods(
  pool: Queryable,
  input: { observationDate?: string; customerIds: string[]; periods: PlanProgressPeriod[] },
) {
  const today = input.observationDate ?? stokaBusinessDate()
  const progressMonth = monthRange(today)
  const periods = input.periods.filter(period => period.start <= period.end)
  const earliest = periods.map(period => period.start).sort()[0]
  const latest = periods.map(period => period.end).sort().at(-1)
  const totals = new Map<string, ProgressTotal>()
  const entry = (rowKey: string, periodKey: string) => {
    const key = `${rowKey}::${periodKey}`
    if (!totals.has(key)) totals.set(key, { planQtyTon: 0, orderQtyTon: 0, hasPlan: false })
    return totals.get(key)!
  }
  let sourceAvailable = { plans: false, orders: false }

  if (earliest && latest) await withPlanAnalysisReadSnapshot(pool, async (client) => {
    const sources = await loadCurrentFeishuSourceKeys(client)
    sourceAvailable = { plans: Boolean(sources.plans), orders: Boolean(sources.orders) }
    const amplification = await loadEffectivePlanAmplifications(client, sources.plans)
    const plans = sources.plans ? (await client.query<{
      plan_id: string; customer_id: string; product_id: string; warehouse_id: string
      plan_start_date: unknown; plan_end_date: unknown; split_box_qty: number; box_weight_kg: string
    }>(`select p.id as plan_id, p.customer_id, s.product_id, s.warehouse_id,
          to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
          to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
          s.split_box_qty, coalesce(p.package_weight_kg, product.box_weight_kg) as box_weight_kg
        from customer_plans p join customer_plan_splits s on s.plan_id = p.id
        join products product on product.id = s.product_id
        where p.status = 'active' and p.source = $1 and p.feishu_record_id is not null
          and p.plan_start_date <= $3 and p.plan_end_date >= $2`, [sources.plans, earliest, latest])).rows : []
    for (const plan of plans) {
      if (input.customerIds.length && !input.customerIds.includes(plan.customer_id)) continue
      const rowKey = `${plan.product_id}::${plan.warehouse_id}`
      for (const period of periods) {
        if (dateOnly(plan.plan_start_date) > period.end || dateOnly(plan.plan_end_date) < period.start) continue
        const total = entry(rowKey, period.key)
        total.planQtyTon += planPackageShareInRange({
          planStartDate: dateOnly(plan.plan_start_date), planEndDate: dateOnly(plan.plan_end_date),
          splitBoxQty: Number(plan.split_box_qty), packageWeightKg: Number(plan.box_weight_kg),
          amplificationPct: Number(effectivePlanAmplification(plan.plan_id, amplification)),
        }, period.start, period.end).bufferedQtyTon
        total.hasPlan = true
      }
    }
    const orders = sources.orders ? (await client.query<{
      product_id: string; warehouse_id: string; customer_id: string; outbound_date: unknown; qty: string
    }>(`select product_id, warehouse_id, customer_id,
          to_char(outbound_date, 'YYYY-MM-DD') as outbound_date, sum(qty_ton) as qty
       from actual_pickups
       where status = 'posted' and source = $3 and feishu_record_id is not null
         and outbound_date >= $1 and outbound_date <= $2
       group by product_id, warehouse_id, customer_id, outbound_date`, [earliest, latest, sources.orders])).rows : []
    for (const order of orders) {
      if (input.customerIds.length && !input.customerIds.includes(order.customer_id)) continue
      const orderDate = dateOnly(order.outbound_date)
      const period = periods.find(candidate => orderDate >= candidate.start && orderDate <= candidate.end)
      if (period) entry(`${order.product_id}::${order.warehouse_id}`, period.key).orderQtyTon += Number(order.qty)
    }
  })

  const forCell = (rowKey: string, periodKey: string): PlanProgress => {
    const total = totals.get(`${rowKey}::${periodKey}`)
    const sourcesAvailable = sourceAvailable.plans && sourceAvailable.orders
    const hasPlan = total?.hasPlan ?? false
    const planQtyTon = sourceAvailable.plans ? total?.planQtyTon ?? 0 : null
    const orderQtyTon = sourceAvailable.orders ? total?.orderQtyTon ?? 0 : null
    return {
      planQtyTon,
      orderQtyTon,
      status: !sourcesAvailable ? 'unavailable' : !hasPlan ? 'no_plan' : planQtyTon === 0 ? 'zero_plan' : 'ready',
      achievementPct: sourcesAvailable && planQtyTon !== null && orderQtyTon !== null && planQtyTon > 0
        ? Number((orderQtyTon / planQtyTon * 100).toFixed(1)) : null,
    }
  }

  return {
    progressMonth: { month: progressMonth.month, elapsedPct: Number((Number(today.slice(8, 10)) / progressMonth.days * 100).toFixed(1)) },
    forCell,
  }
}

/** Narrow analysis helper retained for its direct test and local-fixture callers. */
export async function monthlyPlanProgress(pool: Queryable, observationDate: string | undefined, customerIds: string[]) {
  const today = observationDate ?? stokaBusinessDate()
  const month = monthRange(today)
  const progress = await planProgressForPeriods(pool, {
    observationDate: today,
    customerIds,
    periods: [{ key: month.month, start: month.start, end: month.end }],
  })
  return {
    month: month.month,
    elapsedPct: progress.progressMonth.elapsedPct,
    forRow: (rowKey: string) => ({ month: month.month, ...progress.forCell(rowKey, month.month) }),
  }
}
