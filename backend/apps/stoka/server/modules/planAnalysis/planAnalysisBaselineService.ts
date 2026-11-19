import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import type { Queryable } from '../../shared/types.js'
import { planPackageShareInRange } from '../customerPlan/planPackageSchedule.js'
import { logOperation } from '../operationLog/operationLogService.js'

export const PLAN_ANALYSIS_BASELINE_CANDIDATE_MONTHS = 24

export function planAnalysisBusinessDate(now = new Date()) {
  return stokaBusinessDate(now)
}

export type StoredPlanAnalysisPlanDetail = {
  planId: string
  splitId: string
  sourceKey: string
  sourceRecordId: string
  planStartDate: string
  planEndDate: string
  qtyTon: number
}

export type StoredPlanAnalysisRow = {
  month: string
  customerId: string
  customerCode: string
  customerName: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  planQtyTon: number
  planDetails: StoredPlanAnalysisPlanDetail[]
}

type SourcePlanRow = {
  plan_id: string
  split_id: string
  customer_id: string
  customer_code: string
  customer_name: string
  product_id: string
  product_code: string
  product_name: string
  warehouse_id: string
  warehouse_code: string
  warehouse_name: string
  plan_start_date: unknown
  plan_end_date: unknown
  split_box_qty: number
  box_weight_kg: string
  source: string
  feishu_record_id: string
}

function monthStart(value: string) {
  return `${value.slice(0, 7)}-01`
}

function addMonths(month: string, count: number) {
  const value = new Date(`${monthStart(month)}T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + count)
  return value.toISOString().slice(0, 10)
}

function monthEnd(month: string) {
  const value = new Date(`${addMonths(month, 1)}T00:00:00.000Z`)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

function rowKey(row: Pick<StoredPlanAnalysisRow, 'customerId' | 'productId' | 'warehouseId'>) {
  return `${row.customerId}\u0000${row.productId}\u0000${row.warehouseId}`
}

export async function buildPlanAnalysisRowsForMonths(
  pool: Queryable,
  sourceKey: string,
  months: string[],
): Promise<Map<string, StoredPlanAnalysisRow[]>> {
  const result = new Map(months.map((month) => [month, [] as StoredPlanAnalysisRow[]]))
  if (months.length === 0) return result
  const first = months[0]!
  const last = months.at(-1)!
  const plans = await pool.query<SourcePlanRow>(
    `select p.id as plan_id,
            s.id as split_id,
            p.customer_id,
            customer.customer_code,
            customer.customer_name,
            s.product_id,
            product.product_code,
            product.product_name,
            s.warehouse_id,
            warehouse.warehouse_code,
            warehouse.warehouse_name,
            to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
            to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
            s.split_box_qty,
            coalesce(p.package_weight_kg, product.box_weight_kg) as box_weight_kg,
            p.source,
            p.feishu_record_id
     from customer_plan_splits s
     join customer_plans p on p.id = s.plan_id
     join customers customer on customer.id = p.customer_id
     join products product on product.id = s.product_id
     join warehouses warehouse on warehouse.id = s.warehouse_id
     where p.status = 'active'
       and p.source = $1
       and p.feishu_record_id is not null
       and p.plan_start_date <= $3
       and p.plan_end_date >= $2
     order by p.plan_start_date, p.id, s.id`,
    [sourceKey, first, monthEnd(last)],
  )

  const accumulators = new Map<string, Map<string, StoredPlanAnalysisRow>>()
  for (const month of months) accumulators.set(month, new Map())
  for (const source of plans.rows) {
    const planStartDate = dateOnly(source.plan_start_date)
    const planEndDate = dateOnly(source.plan_end_date)
    for (const month of months) {
      const from = month
      const to = monthEnd(month)
      if (planEndDate < from || planStartDate > to) continue
      const share = planPackageShareInRange({
        planStartDate,
        planEndDate,
        splitBoxQty: Number(source.split_box_qty),
        packageWeightKg: Number(source.box_weight_kg),
        amplificationPct: 100,
      }, from, to)
      const identity = {
        month,
        customerId: source.customer_id,
        customerCode: source.customer_code,
        customerName: source.customer_name,
        productId: source.product_id,
        productCode: source.product_code,
        productName: source.product_name,
        warehouseId: source.warehouse_id,
        warehouseCode: source.warehouse_code,
        warehouseName: source.warehouse_name,
      }
      const monthRows = accumulators.get(month)!
      const key = rowKey(identity)
      const row = monthRows.get(key) ?? { ...identity, planQtyTon: 0, planDetails: [] }
      row.planQtyTon += share.splitQtyTon
      row.planDetails.push({
        planId: source.plan_id,
        splitId: source.split_id,
        sourceKey: source.source,
        sourceRecordId: source.feishu_record_id,
        planStartDate,
        planEndDate,
        qtyTon: share.splitQtyTon,
      })
      monthRows.set(key, row)
    }
  }
  for (const month of months) {
    result.set(month, [...accumulators.get(month)!.values()].sort((left, right) =>
      `${left.customerName}\u0000${left.productName}\u0000${left.warehouseName}`
        .localeCompare(`${right.customerName}\u0000${right.productName}\u0000${right.warehouseName}`, 'zh-Hans-CN')))
  }
  return result
}

export async function sealEligiblePlanAnalysisBaselines(
  pool: Queryable,
  userId?: string,
  now = new Date(),
) {
  const businessDate = planAnalysisBusinessDate(now)
  const currentMonth = monthStart(businessDate)
  const eligible = await pool.query<{
    month: unknown
    source_key: string
    captured_business_date: unknown
    row_count: number
  }>(
    `select to_char(month, 'YYYY-MM-DD') as month, source_key, to_char(captured_business_date, 'YYYY-MM-DD') as captured_business_date, row_count
     from plan_analysis_month_baselines
     where state = 'candidate'
       and month <= $1
       and captured_business_date < month
     order by month
     for update`,
    [currentMonth],
  )
  for (const row of eligible.rows) {
    const month = dateOnly(row.month)
    await pool.query(
      `update plan_analysis_month_baselines
       set state = 'frozen', frozen_at = $2, updated_at = $2
       where month = $1 and source_key = $3 and state = 'candidate'`,
      [month, now, row.source_key],
    )
    await logOperation(pool, {
      userId,
      actionType: 'plan_analysis_baseline_frozen',
      objectType: 'plan_analysis_month_baseline',
      objectId: month.slice(0, 7),
      newValue: {
        month: month.slice(0, 7),
        sourceKey: row.source_key,
        capturedBusinessDate: dateOnly(row.captured_business_date),
        rowCount: Number(row.row_count),
      },
    })
  }
  return eligible.rows.map((row) => dateOnly(row.month).slice(0, 7))
}

export async function refreshFuturePlanAnalysisBaselineCandidates(
  pool: Queryable,
  sourceKey: string,
  now = new Date(),
) {
  const businessDate = planAnalysisBusinessDate(now)
  const currentMonth = monthStart(businessDate)
  const months = Array.from(
    { length: PLAN_ANALYSIS_BASELINE_CANDIDATE_MONTHS },
    (_, index) => addMonths(currentMonth, index + 1),
  )
  const rowsByMonth = await buildPlanAnalysisRowsForMonths(pool, sourceKey, months)
  for (const month of months) {
    const rows = rowsByMonth.get(month) ?? []
    await pool.query(
      `insert into plan_analysis_month_baselines
         (month, state, source_key, captured_business_date, captured_at,
          frozen_at, row_count, rows_json, created_at, updated_at)
       values ($1, 'candidate', $2, $3, $4, null, $5, $6::jsonb, $4, $4)
       on conflict (month, source_key) do update set
         source_key = excluded.source_key,
         captured_business_date = excluded.captured_business_date,
         captured_at = excluded.captured_at,
         row_count = excluded.row_count,
         rows_json = excluded.rows_json,
         updated_at = excluded.updated_at
       where plan_analysis_month_baselines.state = 'candidate'`,
      [month, sourceKey, businessDate, now, rows.length, JSON.stringify(rows)],
    )
  }
  return months
}
