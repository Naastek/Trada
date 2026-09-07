import { z } from 'zod'
import { addDays, daysBetween, endOfIsoWeek, isDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import type {
  SupplyDemandDataset, SupplyDemandField, SupplyDemandFilter, SupplyDemandGroup,
  SupplyDemandItem, SupplyDemandPeriod, SupplyDemandQuery, SupplyDemandRow,
  SupplyDemandSort, SupplyDemandSummary, TableScalar, TableValue,
} from './supplyDemandTypes.js'

const scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()])
const filterSchema: z.ZodType<SupplyDemandFilter> = z.lazy(() => z.union([
  z.object({ kind: z.literal('rule'), field: z.string().min(1).max(150),
    op: z.enum(['eq', 'neq', 'contains', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty']),
    value: z.union([scalar, z.array(scalar).max(500)]).optional() }).strict(),
  z.object({ kind: z.literal('group'), logic: z.enum(['and', 'or']), children: z.array(filterSchema).max(30) }).strict(),
]))
const ids = z.array(z.string().trim().min(1).max(128)).max(500).default([])
const sortSchema = z.array(z.object({ field: z.string().min(1).max(150), direction: z.enum(['asc', 'desc']) }).strict()).max(12)
const querySchema = z.object({
  planModel: z.enum(['iso_week_linear', 'daily_linear']).default('iso_week_linear'),
  from: z.string().optional(), to: z.string().optional(),
  mode: z.enum(['horizon', 'day', 'week', 'month', 'custom']).default('horizon'),
  horizonEnds: z.array(z.number().int().min(1).max(365)).length(3).default([7, 30, 90]),
  customEnds: z.array(z.string()).max(365).default([]),
  layout: z.enum(['wide', 'long']).default('wide'),
  customerIds: ids, productIds: ids, warehouseIds: ids,
  includeEmpty: z.boolean().default(false), filter: filterSchema.nullable().default(null),
  periodFilter: z.object({ quantifier: z.enum(['any', 'all', 'specific']), periodKey: z.string().max(150).optional(),
    samePeriod: z.boolean().default(true), filter: filterSchema }).strict().nullable().default(null),
  sort: sortSchema.default([]), groupBy: z.array(z.string()).max(3).default(['warehouseName']),
  groupSort: sortSchema.default([]), pageSize: z.number().int().min(1).max(200).default(50),
  queryId: z.string().regex(/^[\w-]{16,100}$/).optional(), cursor: z.string().max(256).optional(),
}).strict()

export function supplyDemandBusinessDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}`
}

function checkFilterDepth(filter: SupplyDemandFilter | null, depth = 0, budget = { rules: 0 }) {
  if (!filter) return
  if (filter.kind === 'rule') { if (++budget.rules > 60) badRequest('筛选条件最多 60 条'); return }
  if (depth >= 2) badRequest('筛选条件最多支持两层分组')
  for (const child of filter.children) checkFilterDepth(child, depth + 1, budget)
}

export function parseSupplyDemandQuery(input: unknown, businessDate: string): SupplyDemandQuery {
  // Bound input size/depth before recursive schema parsing, including malformed nested JSON.
  let serialized = ''
  try { serialized = JSON.stringify(input ?? {}) } catch { badRequest('表格查询格式不正确') }
  if (serialized.length > 80_000) badRequest('表格查询条件过多，请减少条件')
  const checkRawDepth = (value: unknown, depth: number): void => {
    if (depth > 12) badRequest('表格查询嵌套过深')
    if (value && typeof value === 'object') for (const child of Object.values(value)) checkRawDepth(child, depth + 1)
  }
  checkRawDepth(input, 0)
  const result = querySchema.safeParse(input ?? {})
  if (!result.success) badRequest('表格查询参数不正确，请检查日期、筛选或排序设置')
  const parsed = result.data
  const from = parsed.from ?? businessDate
  const to = parsed.to ?? addDays(from, parsed.mode === 'horizon' ? parsed.horizonEnds[2] - 1 : 89)
  if (!isDateOnly(from) || !isDateOnly(to) || from < businessDate || to < from || to > addDays(businessDate, 364)) {
    badRequest('观察日期必须从今天起，结束日期不能早于开始日期或超过未来 365 天')
  }
  if (new Set(parsed.groupBy).size !== parsed.groupBy.length) badRequest('不能重复设置同一分组')
  if (parsed.mode === 'horizon') {
    if (!(parsed.horizonEnds[0] < parsed.horizonEnds[1] && parsed.horizonEnds[1] < parsed.horizonEnds[2])) badRequest('近中远期终点必须依次递增')
    if (to !== addDays(from, parsed.horizonEnds[2] - 1)) badRequest('近中远期结束日期必须与远期终点一致')
  }
  if (parsed.mode === 'custom') {
    if (!parsed.customEnds.length || parsed.customEnds.at(-1) !== to) badRequest('自定义区间最后一天必须等于观察结束日期')
    let previous = addDays(from, -1)
    for (const end of parsed.customEnds) {
      if (!isDateOnly(end) || end <= previous || end > to) badRequest('自定义日期段必须连续且终点依次递增')
      previous = end
    }
  }
  checkFilterDepth(parsed.filter)
  checkFilterDepth(parsed.periodFilter?.filter ?? null)
  return { ...parsed, from, to, customerIds: [...new Set(parsed.customerIds)], productIds: [...new Set(parsed.productIds)], warehouseIds: [...new Set(parsed.warehouseIds)] }
}

export function buildSupplyDemandPeriods(query: SupplyDemandQuery): SupplyDemandPeriod[] {
  const periods: SupplyDemandPeriod[] = []
  const append = (start: string, end: string, label: string) => periods.push({ key: start, start, end, label })
  if (query.mode === 'horizon' || query.mode === 'custom') {
    const ends = query.mode === 'horizon' ? query.horizonEnds.map((end) => addDays(query.from, end - 1)) : query.customEnds
    let start = query.from
    ends.forEach((end, index) => { append(start, end, query.mode === 'horizon' ? ['近期', '中期', '远期'][index] : `区间 ${index + 1}`); start = addDays(end, 1) })
    return periods
  }
  for (let start = query.from; start <= query.to;) {
    let end = start
    if (query.mode === 'week') end = endOfIsoWeek(start)
    if (query.mode === 'month') {
      const date = new Date(`${start}T00:00:00Z`)
      date.setUTCMonth(date.getUTCMonth() + 1, 0)
      end = date.toISOString().slice(0, 10)
    }
    if (end > query.to) end = query.to
    append(start, end, query.mode === 'month' ? start.slice(0, 7) : query.mode === 'week' ? `${start.slice(5)} 至 ${end.slice(5)}` : start)
    start = addDays(end, 1)
  }
  return periods
}

const statusLabels: Record<string, string> = {
  covered: '可覆盖', warning: '需关注', risk: '有风险', critical: '预计断货', missing: '资料不全', none: '无需求',
  complete: '资料完整', dated: '历史实盘已推演，需关注期间偏差', no_records: '无记录', mixed_dates: '库存日期不一致', actual_pickups: '实际提货', allocations: '分配量估算',
  open: '未处理', completed: '已完成', cancelled: '已取消',
}
const alertTypeLabels: Record<string, string> = {
  plan_supply_shortage: '计划供应缺口', master_data_missing: '主数据缺失', master_data_invalid: '主数据异常',
  inventory_runway: '库存见底', overstock: '压仓库存', shipment_delay: '船期安排延误', order_coverage_shortage: '订单覆盖不足',
}
const riskRanks: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, critical: 0, risk: 1, warning: 2, missing: 3, covered: 4, none: 5 }

const field = (key: string, label: string, kind: SupplyDemandField['kind'], group: string, extra: Partial<SupplyDemandField> = {}): SupplyDemandField => ({ key, label, kind, group, ...extra })
export const cellFields: SupplyDemandField[] = [
  field('openingBalanceQtyTon', '期初库存', 'number', '供需', { unit: '吨' }),
  field('customerOrderQtyTon', '订单需求', 'number', '供需', { unit: '吨', additive: true }),
  field('uncoveredPlannedQtyTon', '未接管计划', 'number', '供需', { unit: '吨', additive: true }),
  field('projectedDemandQtyTon', '合计需求', 'number', '供需', { unit: '吨', additive: true }),
  field('inboundQtyTon', '预计入仓', 'number', '供需', { unit: '吨', additive: true }),
  field('projectedBalanceQtyTon', '期末余量', 'number', '供需', { unit: '吨' }),
  field('intraPeriodLowestBalanceQtyTon', '期间最低库存', 'number', '库存风险', { unit: '吨' }),
  field('intraPeriodStockoutDate', '最早预计断货日', 'date', '库存风险'),
  field('intraPeriodStockoutGapQtyTon', '首次断货缺口', 'number', '库存风险', { unit: '吨' }),
  field('status', '库存状态', 'enum', '库存风险'),
  field('isInventoryBaseline', '包含日终盘点基线', 'boolean', '供需'),
  field('openAlertCount', '未处理预警', 'number', '预警'),
  field('alertTypes', '预警类型', 'enum', '预警'),
  field('alertRiskLevel', '最高严重程度', 'enum', '预警'),
]
export const baseFields: SupplyDemandField[] = [
  field('warehouseName', '仓库', 'text', '身份', { identity: true }), field('warehouseCode', '仓库编码', 'text', '身份'),
  field('productName', '产品', 'text', '身份', { identity: true }), field('productCode', '产品编码', 'text', '身份'),
  field('productFamily', '产品系列', 'enum', '身份'), field('specification', '规格', 'enum', '身份'), field('unit', '单位', 'text', '身份'),
  ...[['onHandQtyTon', '实盘账面在库'], ['allocatedQtyTon', '已分配'], ['frozenQtyTon', '冻结'], ['currentInventoryQtyTon', '实盘可用库存']].map(([key, label]) => field(key, label, 'number', '实盘库存', { unit: '吨', additive: true })),
  field('projectedCurrentInventoryQtyTon', '推演期初可用量', 'number', '库存推演', { unit: '吨', additive: true }),
  field('inventoryEffectiveDate', '实盘有效日（日终）', 'date', '库存推演'),
  field('projectionStartDate', '预测起算日', 'date', '库存推演'),
  field('replayedUntil', '历史推演截止日', 'date', '库存推演'),
  field('currentProjectedRunwayDays', '推演可用量可撑天数', 'number', '库存推演', { unit: '天' }),
  field('forecastUnavailableReason', '预测不可用原因', 'text', '库存推演'),
  field('balanceDate', '库存事实起日', 'date', '当前库存'), field('balanceDateTo', '库存事实止日', 'date', '当前库存'),
  field('updateSource', '库存来源', 'enum', '当前库存'), field('inventoryUpdatedAt', '库存更新时间', 'text', '当前库存'),
  field('inventoryUpdatedDate', '库存更新日期（北京时间）', 'date', '当前库存'),
  field('dailyConsumptionQtyTon', '日均消耗', 'number', '消耗依据', { unit: '吨/日' }),
  field('consumptionSource', '消耗来源', 'enum', '消耗依据'), field('consumptionLookbackDays', '回看天数', 'number', '消耗依据', { unit: '天' }),
  field('consumptionBaseDate', '消耗基准日', 'date', '消耗依据'), field('currentRunwayDays', '实盘可撑天数', 'number', '消耗依据', { unit: '天' }),
  field('dataStatus', '库存资料状态', 'enum', '观察范围'), field('earliestRiskDate', '最早风险日', 'date', '观察范围'),
  field('earliestStockoutDate', '最早预计断货日', 'date', '观察范围'), field('lowestProjectedBalanceQtyTon', '范围最低库存', 'number', '观察范围', { unit: '吨' }),
  field('openAlertCount', '未处理预警总数', 'number', '观察范围'), field('undatedAlertCount', '日期待确认预警', 'number', '观察范围'),
  field('alertTypes', '预警类型', 'enum', '观察范围'), field('alertStatuses', '预警处理状态', 'enum', '观察范围'),
  field('nearestRiskLevel', '最高严重程度', 'enum', '观察范围'),
  field('hasRisk', '存在风险', 'boolean', '观察范围'), field('hasDemand', '存在需求', 'boolean', '观察范围'), field('hasInbound', '存在入仓', 'boolean', '观察范围'),
]

function readValue(value: unknown): TableValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value
  return null
}
export function cellColumnKey(periodKey: string, metric: string): string { return `period:${periodKey}:${metric}` }

export function supplyDemandFields(dataset: SupplyDemandDataset, layout: SupplyDemandQuery['layout']): SupplyDemandField[] {
  const fields = baseFields.map((value) => ({ ...value }))
  if (layout === 'wide') {
    for (const period of dataset.periods) for (const metric of cellFields) fields.push({ ...metric, key: cellColumnKey(period.key, metric.key), group: `${period.label} ${period.start} 至 ${period.end}`, periodKey: period.key })
  } else {
    fields.push(field('periodLabel', '日期段', 'text', '日期'), field('periodStart', '开始日期', 'date', '日期'), field('periodEnd', '结束日期', 'date', '日期'))
    for (const metric of cellFields) fields.push({ ...metric, key: `cell:${metric.key}`, group: '本期明细' })
  }
  // Options are derived only from this authorized snapshot. Never expose global master data.
  const enumKeys = fields.filter((value) => value.kind === 'enum')
  for (const column of enumKeys) {
    const values = new Set<string>()
    if (column.periodKey || column.key.startsWith('cell:')) {
      const metric = column.key.slice(column.key.lastIndexOf(':') + 1)
      for (const row of dataset.rows) {
        const cells = column.periodKey ? [row.cells[column.periodKey]] : Object.values(row.cells)
        for (const cell of cells) {
          const value = readValue((cell as unknown as Record<string, unknown> | undefined)?.[metric])
          for (const entry of Array.isArray(value) ? value : [value]) if (entry !== null) values.add(String(entry))
        }
      }
    } else for (const row of dataset.rows) {
      const value = readValue((row as unknown as Record<string, unknown>)[column.key])
      for (const entry of Array.isArray(value) ? value : [value]) if (entry !== null) values.add(String(entry))
    }
    column.options = [...values].sort().map((value) => ({ value, label: supplyDemandDisplayLabel(column.key, value) }))
  }
  return fields
}

export function supplyDemandDisplayLabel(key: string, value: string): string {
  if (key.endsWith('alertTypes')) return alertTypeLabels[value] ?? '其他预警'
  if (key === 'consumptionSource' && value === 'none') return '回看期无消耗'
  if (key === 'consumptionSource' && value === 'missing') return '消耗依据缺失'
  if (key === 'updateSource') return ({ manual: '人工维护', import: '库存导入', excel: '库存导入', initial: '初始化', alignment: '库存对齐' } as Record<string, string>)[value] ?? value
  return statusLabels[value] ?? value
}

export function validateFilterFields(filter: SupplyDemandFilter | null, columns: SupplyDemandField[]) {
  if (!filter) return
  const fields = new Map(columns.map((column) => [column.key, column]))
  const visit = (node: SupplyDemandFilter) => {
    if (node.kind === 'group') { node.children.forEach(visit); return }
    const column = fields.get(node.field)
    if (!column) badRequest('筛选字段已失效，请重新选择')
    if (node.op === 'empty' || node.op === 'not_empty') return
    if (node.value === undefined) badRequest('请填写筛选值')
    const values = Array.isArray(node.value) ? node.value : [node.value]
    if ((node.op === 'in' || node.op === 'not_in' || node.op === 'between') && !Array.isArray(node.value)) badRequest('筛选范围格式不正确')
    if (node.op === 'between' && values.length !== 2) badRequest('区间筛选需要两个端点')
    if (['gt', 'gte', 'lt', 'lte', 'between'].includes(node.op) && !['number', 'date'].includes(column.kind)) badRequest('该列不支持数值或日期范围比较')
    if (column.kind === 'number' && values.some((value) => typeof value !== 'number' && value !== null)) badRequest('数量筛选需要有效数字')
    if (column.kind === 'date' && values.some((value) => value !== null && (typeof value !== 'string' || !isDateOnly(value)))) badRequest('日期筛选需要有效日期')
    if (column.kind === 'boolean' && values.some((value) => typeof value !== 'boolean' && value !== null)) badRequest('状态筛选需要是或否')
    if (node.op === 'between' && values[0] !== null && values[1] !== null && values[0] > values[1]) badRequest('筛选区间终点不能小于起点')
  }
  visit(filter)
}

const isEmpty = (value: TableValue | undefined) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
function compareScalar(left: TableScalar, right: TableScalar): number {
  if (left === right) return 0
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'boolean' && typeof right === 'boolean') return Number(left) - Number(right)
  return String(left).localeCompare(String(right), 'zh-Hans-CN', { numeric: true })
}
export function matchesSupplyDemandFilter(filter: SupplyDemandFilter | null, values: Record<string, TableValue>): boolean {
  if (!filter) return true
  if (filter.kind === 'group') return filter.logic === 'and'
    ? filter.children.every((child) => matchesSupplyDemandFilter(child, values))
    : filter.children.length === 0 || filter.children.some((child) => matchesSupplyDemandFilter(child, values))
  const actual = values[filter.field] ?? null
  if (filter.op === 'empty') return isEmpty(actual)
  if (filter.op === 'not_empty') return !isEmpty(actual)
  const expected = filter.value ?? null
  const equal = (a: TableScalar, b: TableScalar) => a === b || (typeof a === 'string' && typeof b === 'string' && a.localeCompare(b, 'zh-Hans-CN', { sensitivity: 'accent' }) === 0)
  const list = Array.isArray(actual) ? actual : [actual]
  const candidates = Array.isArray(expected) ? expected : [expected]
  if (filter.op === 'eq' || filter.op === 'in') return list.some((value) => candidates.some((candidate) => equal(value, candidate)))
  if (filter.op === 'neq' || filter.op === 'not_in') return !list.some((value) => candidates.some((candidate) => equal(value, candidate)))
  if (isEmpty(actual)) return false
  if (filter.op === 'contains') return list.some((value) => String(value).toLocaleLowerCase().includes(String(expected).toLocaleLowerCase()))
  if (Array.isArray(actual) || actual === null) return false
  const left = typeof actual === 'string' && /^\d{4}-\d\d-\d\dT/.test(actual) ? actual.slice(0, 10) : actual
  const right = candidates[0]
  if (right === null) return false
  const difference = compareScalar(left, right)
  if (filter.op === 'gt') return difference > 0
  if (filter.op === 'gte') return difference >= 0
  if (filter.op === 'lt') return difference < 0
  if (filter.op === 'lte') return difference <= 0
  return difference >= 0 && candidates[1] !== null && compareScalar(left, candidates[1]) <= 0
}

function matchesPeriodFilter(row: SupplyDemandRow, query: SupplyDemandQuery, periods: SupplyDemandPeriod[]): boolean {
  const condition = query.periodFilter
  if (!condition) return true
  const selected = condition.quantifier === 'specific' ? periods.filter((period) => period.key === condition.periodKey) : periods
  if (!selected.length) return false
  const test = (filter: SupplyDemandFilter, period: SupplyDemandPeriod) => matchesSupplyDemandFilter(filter, row.cells[period.key] as unknown as Record<string, TableValue>)
  if (condition.samePeriod || condition.quantifier === 'specific') {
    return condition.quantifier === 'all' ? selected.every((period) => test(condition.filter, period)) : selected.some((period) => test(condition.filter, period))
  }
  // With independent-period semantics, each leaf may be satisfied in a different period.
  const independent = (filter: SupplyDemandFilter): boolean => filter.kind === 'rule'
    ? condition.quantifier === 'all' ? selected.every((period) => test(filter, period)) : selected.some((period) => test(filter, period))
    : filter.logic === 'and' ? filter.children.every(independent) : filter.children.length === 0 || filter.children.some(independent)
  return independent(condition.filter)
}

export function supplyDemandItems(dataset: SupplyDemandDataset, query: SupplyDemandQuery, columns: SupplyDemandField[]): SupplyDemandItem[] {
  validateFilterFields(query.filter, columns)
  validateFilterFields(query.periodFilter?.filter ?? null, cellFields)
  if (query.periodFilter?.quantifier === 'specific' && !dataset.periods.some((period) => period.key === query.periodFilter?.periodKey)) badRequest('筛选日期段已失效，请重新选择')
  const items: SupplyDemandItem[] = []
  // A large date-detail view must not duplicate every identity/stock value for every day.
  // Values are lazily projected from the immutable dataset; only a page/export row is materialized.
  type Projection = { sourceRow: SupplyDemandRow; sourcePeriod: SupplyDemandPeriod | null }
  const projectionPrototype = Object.create(null) as Record<string, unknown>
  for (const column of columns) {
    Object.defineProperty(projectionPrototype, column.key, { get(this: Projection) {
      if (column.periodKey) {
        const metric = column.key.slice(column.key.lastIndexOf(':') + 1)
        return readValue((this.sourceRow.cells[column.periodKey] as unknown as Record<string, unknown> | undefined)?.[metric])
      }
      if (column.key.startsWith('cell:')) return readValue((this.sourceRow.cells[this.sourcePeriod!.key] as unknown as Record<string, unknown> | undefined)?.[column.key.slice(5)])
      if (column.key === 'periodLabel') return `${this.sourcePeriod!.label} ${this.sourcePeriod!.start} 至 ${this.sourcePeriod!.end}`
      if (column.key === 'periodStart') return this.sourcePeriod?.start ?? null
      if (column.key === 'periodEnd') return this.sourcePeriod?.end ?? null
      if (column.key === 'inventoryUpdatedDate') {
        const timestamp = this.sourceRow.inventoryUpdatedAt
        return timestamp && Number.isFinite(Date.parse(timestamp)) ? supplyDemandBusinessDate(new Date(timestamp)) : null
      }
      return readValue((this.sourceRow as unknown as Record<string, unknown>)[column.key])
    } })
  }
  const project = (row: SupplyDemandRow, period: SupplyDemandPeriod | null) => Object.defineProperties(Object.create(projectionPrototype), {
    sourceRow: { value: row }, sourcePeriod: { value: period },
  }) as Record<string, TableValue>
  for (const row of dataset.rows) {
    if (!matchesPeriodFilter(row, query, dataset.periods)) continue
    if (query.layout === 'wide') {
      const values = project(row, null)
      if (matchesSupplyDemandFilter(query.filter, values)) items.push({ key: row.rowKey, rowKey: row.rowKey, periodKey: null, values, groupPath: [] })
    } else for (const period of dataset.periods) {
      const values = project(row, period)
      if (matchesSupplyDemandFilter(query.filter, values)) items.push({ key: `${row.rowKey}::${period.key}`, rowKey: row.rowKey, periodKey: period.key, values, groupPath: [] })
    }
  }
  return items
}

export function materializeSupplyDemandItem(item: SupplyDemandItem, columns: SupplyDemandField[]): SupplyDemandItem {
  return { ...item, values: Object.fromEntries(columns.map((column) => [column.key, item.values[column.key] ?? null])) }
}

function sortValue(key: string, value: TableValue | undefined): TableScalar {
  if (Array.isArray(value)) return value.join('、') || null
  if (value === undefined) return null
  if (typeof value === 'string' && (/RiskLevel$|riskLevel$|status$/.test(key))) return riskRanks[value] ?? value
  return value
}
function compareValues(left: Record<string, TableValue>, right: Record<string, TableValue>, sorts: SupplyDemandSort[]) {
  for (const sort of sorts) {
    const a = sortValue(sort.field, left[sort.field]); const b = sortValue(sort.field, right[sort.field])
    if (isEmpty(a) || isEmpty(b)) { if (isEmpty(a) !== isEmpty(b)) return isEmpty(a) ? 1 : -1; continue }
    const result = compareScalar(a, b)
    if (result) return sort.direction === 'asc' ? result : -result
  }
  return 0
}

export const defaultSupplyDemandSort: SupplyDemandSort[] = [
  { field: 'earliestStockoutDate', direction: 'asc' }, { field: 'nearestRiskLevel', direction: 'asc' }, { field: 'lowestProjectedBalanceQtyTon', direction: 'asc' },
]
const groupFields = new Set(['warehouseName', 'productName', 'productFamily', 'specification', 'periodLabel'])
const groupSortFields = new Set(['label', 'comboCount', 'recordCount', 'riskComboCount', 'stockoutComboCount', 'earliestStockoutDate', 'openAlertCount', 'lowestBalanceQtyTon'])

function datasetIndex(dataset: SupplyDemandDataset) {
  return { rowsByKey: new Map(dataset.rows.map((row) => [row.rowKey, row])), alertById: new Map(dataset.alerts.map((alert) => [alert.id, alert])) }
}
export function summarizeSupplyDemand(items: SupplyDemandItem[], dataset: SupplyDemandDataset, columns: SupplyDemandField[], index = datasetIndex(dataset)): SupplyDemandSummary {
  const { rowsByKey, alertById } = index
  const comboKeys = new Set<string>(), riskKeys = new Set<string>(), stockoutKeys = new Set<string>(), alertIds = new Set<string>(), undatedIds = new Set<string>()
  let earliest: string | null = null, lowest: number | null = null
  const additive = columns.filter((column) => column.additive)
  const totals: Record<string, number | null> = Object.fromEntries(additive.map((column) => [column.key, 0]))
  const hasUnknown = new Set<string>()
  for (const item of items) {
    const row = rowsByKey.get(item.rowKey)
    if (!row) continue
    const first = !comboKeys.has(item.rowKey)
    comboKeys.add(item.rowKey)
    const cells = item.periodKey ? [row.cells[item.periodKey]] : Object.values(row.cells)
    const rowAlerts = item.periodKey ? (row.alertIds.filter((id) => !alertById.get(id)?.affectedDate)) : row.alertIds
    for (const id of rowAlerts) {
      if (alertById.get(id)?.status === 'open') alertIds.add(id)
      if (alertById.get(id)?.status === 'open' && !alertById.get(id)?.affectedDate) undatedIds.add(id)
    }
    let risk = row.dataStatus !== 'complete' || [...rowAlerts].some((id) => alertById.get(id)?.status === 'open')
    for (const cell of cells) {
      if (!cell) continue
      if (['critical', 'risk', 'warning', 'missing'].includes(cell.status) || cell.openAlertCount > 0) risk = true
      for (const id of cell.alertIds) if (alertById.get(id)?.status === 'open') alertIds.add(id)
      if (cell.intraPeriodStockoutDate) {
        stockoutKeys.add(row.rowKey)
        if (!earliest || cell.intraPeriodStockoutDate < earliest) earliest = cell.intraPeriodStockoutDate
      }
      if (cell.intraPeriodLowestBalanceQtyTon !== null && (lowest === null || cell.intraPeriodLowestBalanceQtyTon < lowest)) lowest = cell.intraPeriodLowestBalanceQtyTon
    }
    if (risk) riskKeys.add(row.rowKey)
    for (const column of additive) {
      // Stock belongs to a warehouse/SKU once, even when period records repeat it.
      if (!column.periodKey && !column.key.startsWith('cell:') && !first) continue
      const value = item.values[column.key]
      if (typeof value !== 'number') hasUnknown.add(column.key)
      else totals[column.key] = (totals[column.key] ?? 0) + value
    }
  }
  for (const key of Object.keys(totals)) totals[key] = hasUnknown.has(key) ? null : Math.round((totals[key] ?? 0) * 1000) / 1000
  return { comboCount: comboKeys.size, recordCount: items.length, riskComboCount: riskKeys.size, stockoutComboCount: stockoutKeys.size,
    openAlertCount: alertIds.size, undatedAlertCount: undatedIds.size, earliestStockoutDate: earliest, lowestBalanceQtyTon: lowest, totals }
}

export function organizeSupplyDemand(items: SupplyDemandItem[], dataset: SupplyDemandDataset, query: SupplyDemandQuery, columns: SupplyDemandField[]): SupplyDemandGroup[] {
  const validColumns = new Set(columns.map((column) => column.key))
  for (const sort of query.sort) if (!validColumns.has(sort.field)) badRequest('排序字段已失效，请重新选择')
  for (const sort of query.groupSort) if (!groupSortFields.has(sort.field)) badRequest('分组排序字段不正确')
  for (const group of query.groupBy) if (!groupFields.has(group) || (group === 'periodLabel' && query.layout !== 'long')) badRequest('当前布局不支持该分组')
  const rowsByKey = new Map(dataset.rows.map((row) => [row.rowKey, row]))
  const buckets = new Map<string, { group: Omit<SupplyDemandGroup, 'summary'>; items: SupplyDemandItem[] }>()
  for (const item of items) {
    const path: string[] = []
    const row = rowsByKey.get(item.rowKey)!
    query.groupBy.forEach((group, depth) => {
      const raw = group === 'warehouseName' ? row.warehouseId : group === 'productName' ? row.productId : group === 'periodLabel' ? item.periodKey : item.values[group]
      const identity = JSON.stringify([group, raw])
      const parentKey = path.length ? path[path.length - 1] : null
      const key = JSON.stringify([parentKey, identity])
      path.push(key)
      if (!buckets.has(key)) buckets.set(key, { group: { key, parentKey, depth, field: group, label: String(item.values[group] ?? '未维护'), path: [...path] }, items: [] })
      buckets.get(key)!.items.push(item)
    })
    item.groupPath = path
  }
  const index = datasetIndex(dataset)
  const groups = [...buckets.values()].map(({ group, items: members }) => ({ ...group, summary: summarizeSupplyDemand(members, dataset, columns, index) }))
  const groupByKey = new Map(groups.map((group) => [group.key, group]))
  const groupSort = query.groupSort.length ? query.groupSort : [{ field: 'label', direction: 'asc' as const }]
  const compareGroups = (a: SupplyDemandGroup, b: SupplyDemandGroup) => compareValues({ label: a.label, ...a.summary } as unknown as Record<string, TableValue>, { label: b.label, ...b.summary } as unknown as Record<string, TableValue>, groupSort) || a.key.localeCompare(b.key)
  const sort = query.sort.length ? query.sort : defaultSupplyDemandSort
  items.sort((a, b) => {
    for (let depth = 0; depth < query.groupBy.length; depth++) if (a.groupPath[depth] !== b.groupPath[depth]) return compareGroups(groupByKey.get(a.groupPath[depth])!, groupByKey.get(b.groupPath[depth])!)
    return compareValues(a.values, b.values, sort) || a.key.localeCompare(b.key)
  })
  // Group order follows the actual record order, including nested groups.
  const order = new Map<string, number>(); let next = 0
  for (const item of items) for (const key of item.groupPath) if (!order.has(key)) order.set(key, next++)
  return groups.sort((a, b) => order.get(a.key)! - order.get(b.key)!)
}

export function supplyDemandBaseKey(query: SupplyDemandQuery): string {
  return JSON.stringify([query.planModel, query.from, query.to, query.mode, query.horizonEnds, query.customEnds,
    [...query.customerIds].sort(), [...query.productIds].sort(), [...query.warehouseIds].sort(), query.includeEmpty])
}

export function supplyDemandDuration(query: SupplyDemandQuery): number { return daysBetween(query.from, query.to) + 1 }
