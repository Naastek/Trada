import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import type { Queryable } from '../../shared/types.js'
import { planPackageShareInRange } from '../customerPlan/planPackageSchedule.js'
import { effectivePlanAmplification, loadEffectivePlanAmplifications } from '../customerPlan/personalPlanView.js'
import { withPlanAnalysisReadSnapshot } from '../planAnalysis/planAnalysisReadSnapshot.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'

/** Full current-month commitment follows the effective plan view; never use the residual as denominator. */
export async function monthlyPlanProgress(pool: Queryable, observationDate: string | undefined, customerIds: string[]) {
  return withPlanAnalysisReadSnapshot(pool, async (client) => {
    const today = observationDate ?? stokaBusinessDate()
    const month = today.slice(0, 7)
    const start = `${month}-01`
    const endDate = new Date(`${start}T00:00:00Z`)
    endDate.setUTCMonth(endDate.getUTCMonth() + 1, 0)
    const end = endDate.toISOString().slice(0, 10)
    const sources = await loadCurrentFeishuSourceKeys(client)
    const amplification = await loadEffectivePlanAmplifications(client, sources.plans)
    const plans = sources.plans ? (await client.query<{
      plan_id: string; customer_id: string; product_id: string; warehouse_id: string;
      plan_start_date: unknown; plan_end_date: unknown; split_box_qty: number; box_weight_kg: string;
    }>(`select p.id as plan_id, p.customer_id, s.product_id, s.warehouse_id,
          to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
          to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
          s.split_box_qty, product.box_weight_kg
        from customer_plans p join customer_plan_splits s on s.plan_id = p.id
        join products product on product.id = s.product_id
        where p.status = 'active' and p.source = $1 and p.feishu_record_id is not null
          and p.plan_start_date <= $3 and p.plan_end_date >= $2`, [sources.plans, start, end])).rows : []
    const totals = new Map<string, { planQtyTon: number; orderQtyTon: number; hasPlan: boolean }>()
    const entry = (productId: string, warehouseId: string) => {
      const key = `${productId}::${warehouseId}`
      if (!totals.has(key)) totals.set(key, { planQtyTon: 0, orderQtyTon: 0, hasPlan: false })
      return totals.get(key)!
    }
    for (const plan of plans) {
      if (customerIds.length && !customerIds.includes(plan.customer_id)) continue
      const total = entry(plan.product_id, plan.warehouse_id)
      total.planQtyTon += planPackageShareInRange({
        planStartDate: dateOnly(plan.plan_start_date), planEndDate: dateOnly(plan.plan_end_date),
        splitBoxQty: Number(plan.split_box_qty), packageWeightKg: Number(plan.box_weight_kg),
        amplificationPct: Number(effectivePlanAmplification(plan.plan_id, amplification)),
      }, start, end).bufferedQtyTon
      total.hasPlan = true
    }
    const orders = await client.query<{ product_id: string; warehouse_id: string; customer_id: string; qty: string }>(
      `select product_id, warehouse_id, customer_id, sum(qty_ton) as qty
       from actual_pickups
       where status = 'posted' and source = $3 and feishu_record_id is not null
         and outbound_date >= $1 and outbound_date <= $2
       group by product_id, warehouse_id, customer_id`, [start, end, sources.orders],
    )
    for (const order of orders.rows) {
      if (customerIds.length && !customerIds.includes(order.customer_id)) continue
      entry(order.product_id, order.warehouse_id).orderQtyTon += Number(order.qty)
    }
    return {
      month,
      elapsedPct: Number((Number(today.slice(8, 10)) / endDate.getUTCDate() * 100).toFixed(1)),
      forRow: (key: string) => {
        const total = totals.get(key)
        return {
          month,
          planQtyTon: sources.plans ? total?.planQtyTon ?? 0 : null,
          orderQtyTon: sources.orders ? total?.orderQtyTon ?? 0 : null,
          status: !sources.plans || !sources.orders ? 'unavailable' : !total?.hasPlan ? 'no_plan' : total.planQtyTon === 0 ? 'zero_plan' : 'ready',
          achievementPct: sources.plans && sources.orders && total && total.planQtyTon > 0
            ? Number((total.orderQtyTon / total.planQtyTon * 100).toFixed(1)) : null,
        }
      },
    }
  })
}
