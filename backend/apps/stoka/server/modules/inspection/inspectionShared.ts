import { stokaBusinessDate as currentDate, dateOnly, isDateOnly } from '../../shared/dates.js'
import { badRequest, HttpError } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import {
  expandPlanSupplyDemands,
  type PlanModel,
  type PlanSupplyInputRow
} from '../customerPlan/customerPlanService.js'
import { activeShipmentSnapshotsSql } from '../inventory/inventorySourceSql.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'

export type PlanScenario = Record<string, string>

export const MAX_PLAN_SCENARIO_CUSTOMERS = 100

export function addDailyQty(bucket: Map<string, number>, date: string, qty: number) {
  bucket.set(date, (bucket.get(date) ?? 0) + qty)
}

export async function hasCurrentShipmentScheduleSnapshot(pool: Queryable) {
  const result = await pool.query<{ id: string }>(
    `select id
     from ${activeShipmentSnapshotsSql()} shipment_schedule_snapshots
     where is_current = true
     limit 1`,
  )
  return Boolean(result.rows[0])
}

export function parseFilterList(value: unknown) {
  if (value === undefined || value === null || value === '') return []
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}


// Retired URL input is validated, then rejected when it would override shared ratios.
export function parsePlanScenario(value: unknown, options: { includeBaseline?: boolean } = {}): PlanScenario {
  if (value === undefined || value === null || value === '') return {}

  let candidate: unknown = value
  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value)
    } catch {
      badRequest('计划推演参数必须是 JSON 对象')
    }
  }
  if (!candidate || Array.isArray(candidate) || typeof candidate !== 'object') {
    badRequest('计划推演参数必须是 JSON 对象')
  }
  const prototype = Object.getPrototypeOf(candidate)
  if (prototype !== Object.prototype && prototype !== null) {
    badRequest('计划推演参数必须是 JSON 对象')
  }

  const entries = Object.entries(candidate)
  if (entries.length > MAX_PLAN_SCENARIO_CUSTOMERS) {
    badRequest(`计划推演客户不能超过 ${MAX_PLAN_SCENARIO_CUSTOMERS} 个`)
  }

  const normalized: PlanScenario = Object.create(null) as PlanScenario
  for (const [customerId, percent] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    if (!customerId.trim() || customerId.length > 128 || customerId !== customerId.trim()) {
      badRequest('计划推演客户标识不正确')
    }
    const normalizedPercent = planAmplificationPercent(percent, '计划推演比例')
    if (options.includeBaseline || normalizedPercent !== '100.00') normalized[customerId] = normalizedPercent
  }
  if (Object.values(normalized).some((percent) => percent !== '100.00')) {
    throw new HttpError(410, '个人计划推演已停用，请通过全局计划放大按具体计划调整并共享。', { code: 'STOKA_PERSONAL_PLAN_SCENARIO_RETIRED' })
  }
  return normalized
}

export function savedPlanShares(plannedQty: number) {
  // 整包装分配器已应用逐计划倍率和期末补偿，不能再次按倍率推导。
  const bufferedQty = plannedQty
  return { plannedQty, bufferedQty }
}

export function inClause(params: unknown[], expression: string, values: string[]) {
  if (!values.length) return
  const placeholders = values.map((_, index) => `$${params.length + index + 1}`).join(', ')
  params.push(...values)
  return `${expression} in (${placeholders})`
}

export function addListFilter(params: unknown[], clause: string[], expression: string, values: string[]) {
  const clauseText = inClause(params, expression, values)
  if (clauseText) clause.push(clauseText)
}

export async function acceptedProductIdsForCustomers(pool: Queryable, customerIds: string[]) {
  if (customerIds.length === 0) return []
  const params: unknown[] = []
  const customerClause = inClause(params, 'customer_id', customerIds)
  const result = await pool.query<{ product_id: string }>(
    `select distinct product_id
     from product_customer_bindings
     where ${customerClause ?? 'false'}
     order by product_id`,
    params,
  )
  return result.rows.map((row) => row.product_id)
}


// 数量抵扣后的余量按固定业务日起均摊；from/to 仅裁剪展示区间。
// 已过期计划不作历史消耗回放，订单按已登记日期表达。
export function accumulatePlanDailyShares(input: {
  rows: PlanSupplyInputRow[]
  planModel: PlanModel
  from: string
  to: string
  add: (row: PlanSupplyInputRow, date: string, splitShare: number, bufferedShare: number) => void
}) {
  const rowBySplit = new Map(input.rows.map((row) => [row.splitId, row]))
  for (const point of expandPlanSupplyDemands(input.rows, input.planModel)) {
    if (point.demandDate < input.from || point.demandDate > input.to) continue
    const row = rowBySplit.get(point.splitId)
    if (!row) continue
    input.add(row, point.demandDate, point.splitQtyTon, point.bufferedQtyTon)
  }
}

export function requiredDate(value: unknown, label: string) {
  const text = dateOnly(value)
  if (!isDateOnly(text)) {
    badRequest(`${label}格式不正确`)
  }
  return text
}


// 观察日决定计划生命周期及余量分摊起点；默认北京时间业务日。
export function observationDate(value: unknown) {
  if (value === undefined || value === null || value === '') return currentDate()
  return requiredDate(value, '观察日期')
}
