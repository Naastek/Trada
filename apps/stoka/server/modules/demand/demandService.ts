import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { assertCustomerOwnsDc, assertCustomerProductBinding } from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'
import { badRequest, notFound } from '../../shared/errors'

const allowedDemandTypes = new Set(['estimated', 'precise'])
const allowedDemandTiers = new Set(['rough_midterm', 'detailed_nearterm', 'actual_pickup'])
const customerTotalEstimateSplitSource = 'customer_total_estimate_split'
const effectiveTierPriority: Record<string, number> = {
  actual_pickup: 1,
  detailed_nearterm: 2,
  rough_midterm: 3,
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

function shiftDateYears(date: string, yearOffset: number) {
  const [year, month, day] = date.split('-').map(Number)
  const shifted = new Date(Date.UTC(year + yearOffset, month - 1, day))
  if (shifted.getUTCMonth() !== month - 1 || shifted.getUTCDate() !== day) {
    badRequest('历史同期日期不存在')
  }
  return shifted.toISOString().slice(0, 10)
}

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function daysInclusive(start: string, end: string) {
  const startMs = Date.parse(`${start}T00:00:00.000Z`)
  const endMs = Date.parse(`${end}T00:00:00.000Z`)
  return Math.max(Math.floor((endMs - startMs) / 86_400_000) + 1, 1)
}

function dateText(value: unknown, label: string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10)
  }
  const text = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    badRequest(`${label}格式不正确`)
  }
  const [year, month, day] = text.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    badRequest(`${label}格式不正确`)
  }
  return text
}

function demandPeriodFromInput(input: Record<string, unknown>, fallback?: { demandDate: string; start: string; end: string }) {
  const start = dateText(input.demandStartDate ?? input.demandDate ?? fallback?.start, '需求开始日期')
  const end = dateText(input.demandEndDate ?? input.demandDate ?? fallback?.end ?? start, '需求结束日期')
  if (end < start) {
    badRequest('需求结束日期不能早于开始日期')
  }
  const demandDate = dateText(
    input.demandDate ?? (input.demandStartDate !== undefined || input.demandEndDate !== undefined ? end : fallback?.demandDate) ?? end,
    '需求日期',
  )
  if (demandDate < start || demandDate > end) {
    badRequest('需求日期必须在需求起止日期范围内')
  }
  return { demandDate, demandStartDate: start, demandEndDate: end }
}

function demandType(value: unknown) {
  const next = String(value ?? 'precise')
  if (!allowedDemandTypes.has(next)) {
    badRequest('需求类型只支持预估或精确')
  }
  return next
}

function demandTierFromType(type: string) {
  return type === 'estimated' ? 'rough_midterm' : 'detailed_nearterm'
}

function demandTypeFromTier(tier: string) {
  return tier === 'rough_midterm' ? 'estimated' : 'precise'
}

function demandTier(value: unknown, fallbackType?: string) {
  const next = String(value ?? (fallbackType ? demandTierFromType(fallbackType) : 'detailed_nearterm'))
  if (!allowedDemandTiers.has(next)) {
    badRequest('旧需求接口已废弃，请使用客户计划或实际提货接口')
  }
  return next
}

function granularityValue(value: unknown) {
  const next = String(value ?? 'day')
  if (!['quarter', 'month', 'week', 'day'].includes(next)) {
    badRequest('需求颗粒度只支持 quarter/month/week/day')
  }
  return next
}

function requiredDemandQuantity(value: unknown): number {
  const quantityTon = toNumber(value)
  if (!Number.isFinite(quantityTon) || quantityTon < 0) {
    badRequest('需求吨数不能小于 0')
  }
  return quantityTon
}

function dcIdOrEmpty(value: unknown): string {
  return String(value ?? '').trim()
}

function splitQuantityByRatios(totalQuantityTon: number, ratios: number[]): string[] {
  const totalMills = Math.round(totalQuantityTon * 1000)
  const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0)
  const rawSplits = ratios.map((ratio, index) => {
    const rawMills = (totalMills * ratio) / ratioSum
    const baseMills = Math.floor(rawMills)
    return { index, baseMills, remainder: rawMills - baseMills }
  })
  let remainingMills = totalMills - rawSplits.reduce((sum, row) => sum + row.baseMills, 0)
  const extraMillsByIndex = new Map<number, number>()
  for (const row of [...rawSplits].sort((left, right) => right.remainder - left.remainder)) {
    if (remainingMills <= 0) break
    extraMillsByIndex.set(row.index, (extraMillsByIndex.get(row.index) ?? 0) + 1)
    remainingMills -= 1
  }
  return rawSplits
    .sort((left, right) => left.index - right.index)
    .map((row) => ((row.baseMills + (extraMillsByIndex.get(row.index) ?? 0)) / 1000).toFixed(3))
}

type DemandPayload = {
  id: string
  customerId: string
  dcId: string
  productId: string
  demandType: string
  demandTier: string
  granularity: string
  demandDate: string
  demandStartDate: string
  demandEndDate: string
  quantityTon: string
  source: string
}

type RawEffectiveDemandRow = {
  id: string
  customer_id: string
  dc_id: string
  product_id: string
  demand_tier: string
  demand_start_date: unknown
  demand_end_date: unknown
  quantity_ton: string
  updated_at: unknown
  safety_stock_ratio?: string
  customer_name?: string
  dc_name?: string
  product_name?: string
}

type EffectiveDemandRow = {
  customer_id: string
  dc_id: string
  product_id: string
  demand_date: string
  quantity_ton: string
  source_tier: string
  source_demand_id: string
  source_demand_ids?: string[]
  safety_stock_ratio?: string
  customer_name?: string
  dc_name?: string
  product_name?: string
}

export function expandEffectiveDemandRows(rows: RawEffectiveDemandRow[]): EffectiveDemandRow[] {
  const effectiveRows = new Map<string, EffectiveDemandRow & { priority: number; updatedAt: number; sourceDemandIds: string[] }>()

  for (const row of rows) {
    const start = dateOnly(row.demand_start_date)
    const end = dateOnly(row.demand_end_date)
    const dayCount = daysInclusive(start, end)
    const dailyQuantity = toNumber(row.quantity_ton) / dayCount
    const priority = effectiveTierPriority[row.demand_tier] ?? 99
    const updatedAt = Date.parse(row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at))

    for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
      const key = `${row.customer_id}::${row.dc_id}::${row.product_id}::${cursor}`
      const current = effectiveRows.get(key)
      if (current?.source_tier === 'actual_pickup' && row.demand_tier === 'actual_pickup' && current.priority === priority) {
        current.quantity_ton = toFixedTon(toNumber(current.quantity_ton) + dailyQuantity)
        current.sourceDemandIds.push(row.id)
        current.updatedAt = Math.max(current.updatedAt, updatedAt)
        continue
      }
      if (current && (current.priority < priority || (current.priority === priority && current.updatedAt >= updatedAt))) {
        continue
      }
      effectiveRows.set(key, {
        customer_id: row.customer_id,
        dc_id: row.dc_id,
        product_id: row.product_id,
        demand_date: cursor,
        quantity_ton: toFixedTon(dailyQuantity),
        source_tier: row.demand_tier,
        source_demand_id: row.id,
        sourceDemandIds: [row.id],
        safety_stock_ratio: row.safety_stock_ratio,
        customer_name: row.customer_name,
        dc_name: row.dc_name,
        product_name: row.product_name,
        priority,
        updatedAt,
      })
    }
  }

  return [...effectiveRows.values()]
    .map((row) => ({
      customer_id: row.customer_id,
      dc_id: row.dc_id,
      product_id: row.product_id,
      demand_date: row.demand_date,
      quantity_ton: row.quantity_ton,
      source_tier: row.source_tier,
      source_demand_id: row.source_demand_id,
      source_demand_ids: row.sourceDemandIds,
      safety_stock_ratio: row.safety_stock_ratio,
      customer_name: row.customer_name,
      dc_name: row.dc_name,
      product_name: row.product_name,
    }))
    .sort((left, right) => (
      left.demand_date.localeCompare(right.demand_date) ||
      String(left.customer_name ?? '').localeCompare(String(right.customer_name ?? '')) ||
      String(left.dc_name ?? '').localeCompare(String(right.dc_name ?? '')) ||
      String(left.product_name ?? '').localeCompare(String(right.product_name ?? ''))
    ))
}

export async function listEffectiveDemandRows(
  pool: Queryable,
  filters: { customerId?: unknown; dcId?: unknown; productId?: unknown; date?: unknown; validOnly?: boolean } = {},
) {
  const clauses = ["d.status = 'confirmed'"]
  const values: string[] = []
  const addFilter = (column: string, value: unknown) => {
    if (typeof value !== 'string' || value.length === 0) return
    values.push(value)
    clauses.push(`${column} = $${values.length}`)
  }
  addFilter('d.customer_id', filters.customerId)
  addFilter('d.dc_id', filters.dcId)
  addFilter('d.product_id', filters.productId)
  if (filters.validOnly) {
    clauses.push(
      'c.id is not null',
      "dc.id is not null and dc.status = 'active'",
      "p.id is not null and p.status = 'active'",
      'pcb.id is not null',
    )
  }
  const result = await pool.query<RawEffectiveDemandRow>(
    `select d.id, d.customer_id, d.dc_id, d.product_id, d.demand_tier,
            d.demand_start_date, d.demand_end_date, d.quantity_ton, d.updated_at,
            dc.safety_stock_ratio::text, c.customer_name, dc.dc_name, p.product_name
     from demand_plans d
     left join customers c on c.id = d.customer_id
     left join customer_dcs dc on dc.id = d.dc_id
     left join products p on p.id = d.product_id
     left join product_customer_bindings pcb on pcb.customer_id = d.customer_id and pcb.product_id = d.product_id
     where ${clauses.join(' and ')}
     order by d.demand_start_date, d.updated_at`,
    values,
  )
  const rows = expandEffectiveDemandRows(result.rows)
  return typeof filters.date === 'string' && filters.date
    ? rows.filter((row) => row.demand_date === filters.date)
    : rows
}

async function insertDemand(pool: Queryable, userId: string | undefined, payload: DemandPayload): Promise<void> {
  await pool.query(
    `insert into demand_plans
      (id, customer_id, dc_id, product_id, demand_type, demand_tier, granularity, demand_date, demand_start_date, demand_end_date, quantity_ton, source, status, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'confirmed', $13)`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandType,
      payload.demandTier,
      payload.granularity,
      payload.demandDate,
      payload.demandStartDate,
      payload.demandEndDate,
      payload.quantityTon,
      payload.source,
      userId ?? null,
    ],
  )
}

async function findOverlappingRows(pool: Queryable, payload: Pick<DemandPayload, 'id' | 'customerId' | 'dcId' | 'productId' | 'demandTier' | 'demandStartDate' | 'demandEndDate'>) {
  const result = await pool.query<{ id: string }>(
    `select id
     from demand_plans
     where customer_id = $1
       and dc_id = $2
       and product_id = $3
       and demand_tier = $4
       and status = 'confirmed'
       and id <> $5
       and demand_start_date <= $7
       and demand_end_date >= $6
     order by updated_at, id`,
    [
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandTier,
      payload.id,
      payload.demandStartDate,
      payload.demandEndDate,
    ],
  )
  return result.rows
}

async function markSupersededRows(
  pool: Queryable,
  userId: string | undefined,
  newDemandId: string,
  overlaps: Array<{ id: string }>,
) {
  for (const row of overlaps) {
    const old = await pool.query<Record<string, unknown>>('select * from demand_plans where id = $1', [row.id])
    await pool.query(
      `update demand_plans
       set status = 'superseded',
           supersedes_demand_id = $2,
           updated_at = now()
       where id = $1`,
      [row.id, newDemandId],
    )
    await logOperation(pool, {
      userId,
      actionType: 'demand_supersede',
      objectType: 'demand',
      objectId: row.id,
      oldValue: old.rows[0] ?? null,
      newValue: { id: row.id, status: 'superseded', supersedesDemandId: newDemandId },
    })
  }
}

async function createCustomerTotalEstimatedDemand(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
  basePayload: Omit<DemandPayload, 'id' | 'dcId' | 'quantityTon' | 'source'> & { quantityTon: number },
) {
  await assertCustomerProductBinding(pool, basePayload.customerId, basePayload.productId)
  const splitDcs = await pool.query<{ id: string; demand_split_ratio: string }>(
    `select id, demand_split_ratio::text
     from customer_dcs
     where customer_id = $1
       and status = 'active'
       and demand_split_ratio > 0
     order by id`,
    [basePayload.customerId],
  )
  if (splitDcs.rowCount === 0) {
    badRequest('请先在客户 DC 中配置预估分摊%')
  }

  const ratios = splitDcs.rows.map((row) => Number(row.demand_split_ratio))
  const splitQuantities = splitQuantityByRatios(basePayload.quantityTon, ratios)
  const baseId = String(input.id || createId('DEM'))
  const rows: DemandPayload[] = splitDcs.rows.map((row, index) => ({
    id: `${baseId}-${String(index + 1).padStart(3, '0')}`,
    customerId: basePayload.customerId,
    dcId: row.id,
    productId: basePayload.productId,
    demandType: demandTypeFromTier(basePayload.demandTier),
    demandTier: basePayload.demandTier,
    granularity: basePayload.granularity,
    demandDate: basePayload.demandDate,
    demandStartDate: basePayload.demandStartDate,
    demandEndDate: basePayload.demandEndDate,
    quantityTon: splitQuantities[index],
    source: customerTotalEstimateSplitSource,
  }))

  const supersededRows: string[] = []
  for (const row of rows) {
    await insertDemand(pool, userId, row)
    const overlaps = await findOverlappingRows(pool, row)
    await markSupersededRows(pool, userId, row.id, overlaps)
    supersededRows.push(...overlaps.map((overlap) => overlap.id))
  }

  const payload = {
    id: baseId,
    customerId: basePayload.customerId,
    productId: basePayload.productId,
    demandType: demandTypeFromTier(basePayload.demandTier),
    demandTier: basePayload.demandTier,
    granularity: basePayload.granularity,
    demandDate: basePayload.demandDate,
    demandStartDate: basePayload.demandStartDate,
    demandEndDate: basePayload.demandEndDate,
    totalQuantityTon: toFixedTon(basePayload.quantityTon),
    source: customerTotalEstimateSplitSource,
    rows,
    supersededRows,
  }
  await logOperation(pool, {
    userId,
    actionType: 'create',
    objectType: 'demand_total_estimate',
    objectId: baseId,
    newValue: payload,
  })
  return payload
}

export async function createDemand(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  return withTransaction(pool, async (client) => {
    const customerId = String(input.customerId)
    const productId = String(input.productId)
    const fallbackType = input.demandType === undefined ? undefined : demandType(input.demandType)
    const nextDemandTier = demandTier(input.demandTier, fallbackType)
    const nextDemandType = demandTypeFromTier(nextDemandTier)
    const nextGranularity = granularityValue(input.granularity)
    const nextQuantityTon = requiredDemandQuantity(input.quantityTon)
    const period = demandPeriodFromInput(input)
    const dcId = dcIdOrEmpty(input.dcId)
    if (!dcId) {
      if (nextDemandTier !== 'rough_midterm') {
        badRequest('客户计划或实际提货必须选择客户 DC')
      }
      return createCustomerTotalEstimatedDemand(client, userId, input, {
        customerId,
        productId,
        demandType: nextDemandType,
        demandTier: nextDemandTier,
        granularity: nextGranularity,
        demandDate: period.demandDate,
        demandStartDate: period.demandStartDate,
        demandEndDate: period.demandEndDate,
        quantityTon: nextQuantityTon,
      })
    }

    await assertCustomerOwnsDc(client, customerId, dcId)
    await assertCustomerProductBinding(client, customerId, productId)
    const id = String(input.id || createId('DEM'))
    const payload: DemandPayload = {
      id,
      customerId,
      dcId,
      productId,
      demandType: nextDemandType,
      demandTier: nextDemandTier,
      granularity: nextGranularity,
      demandDate: period.demandDate,
      demandStartDate: period.demandStartDate,
      demandEndDate: period.demandEndDate,
      quantityTon: String(input.quantityTon),
      source: String(input.source ?? 'manual'),
    }
    await insertDemand(client, userId, payload)
    const overlaps = await findOverlappingRows(client, payload)
    await markSupersededRows(client, userId, id, overlaps)
    const result = { ...payload, supersededRows: overlaps.map((row) => row.id) }
    await logOperation(client, { userId, actionType: 'create', objectType: 'demand', objectId: id, newValue: result })
    return result
  })
}

export async function createHistoricalForecastDemand(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
) {
  const customerId = String(input.customerId)
  const dcId = String(input.dcId)
  const productId = String(input.productId)
  const period = demandPeriodFromInput(input)
  const demandDate = period.demandDate
  const demandYear = Number(demandDate.slice(0, 4))
  if (!Number.isFinite(demandYear)) {
    badRequest('需求日期格式不正确')
  }

  await assertCustomerOwnsDc(pool, customerId, dcId)
  await assertCustomerProductBinding(pool, customerId, productId)

  const lastYearQtyTon = toNumber(input.lastYearQtyTon)
  const twoYearsAgoQtyTon = toNumber(input.twoYearsAgoQtyTon)
  const manualAdjustmentRate = toNumber(input.manualAdjustmentRate)
  if (![lastYearQtyTon, twoYearsAgoQtyTon, manualAdjustmentRate].every(Number.isFinite)) {
    badRequest('历史数量或人工调整比例格式不正确')
  }
  if (lastYearQtyTon < 0 || twoYearsAgoQtyTon < 0) {
    badRequest('历史数量不能小于 0')
  }

  const baseForecastQtyTon = (lastYearQtyTon + twoYearsAgoQtyTon) / 2
  const finalForecastQtyTon = baseForecastQtyTon * (1 + manualAdjustmentRate / 100)
  if (finalForecastQtyTon < 0) {
    badRequest('人工调整后需求不能小于 0')
  }

  const historyRows = [
    { sourceYear: demandYear - 1, quantityTon: lastYearQtyTon },
    { sourceYear: demandYear - 2, quantityTon: twoYearsAgoQtyTon },
  ]

  for (const row of historyRows) {
    const yearOffset = row.sourceYear - demandYear
    const periodStart = shiftDateYears(period.demandStartDate, yearOffset)
    const periodEnd = shiftDateYears(period.demandEndDate, yearOffset)
    await pool.query(
      `insert into historical_sales
        (id, customer_id, dc_id, product_id, period_start, period_end, quantity_ton, source_year)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        createId('HIST'),
        customerId,
        dcId,
        productId,
        periodStart,
        periodEnd,
        toFixedTon(row.quantityTon),
        row.sourceYear,
      ],
    )
  }

  const demand = await createDemand(pool, userId, {
    customerId,
    dcId,
    productId,
    demandTier: 'rough_midterm',
    demandStartDate: period.demandStartDate,
    demandEndDate: period.demandEndDate,
    quantityTon: toFixedTon(finalForecastQtyTon),
    source: 'historical_manual',
  })

  const payload = {
    demandId: demand.id,
    customerId,
    dcId,
    productId,
    demandDate,
    demandStartDate: period.demandStartDate,
    demandEndDate: period.demandEndDate,
    baseForecastQtyTon: toFixedTon(baseForecastQtyTon),
    finalForecastQtyTon: toFixedTon(finalForecastQtyTon),
    manualAdjustmentRate,
  }
  await logOperation(pool, {
    userId,
    actionType: 'create',
    objectType: 'historical_forecast',
    objectId: demand.id,
    newValue: payload,
  })
  return payload
}

export async function updateDemand(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | null>>('select * from demand_plans where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('需求不存在')
  if (oldValue.source === 'outbound_registration') {
    badRequest('出库登记生成的实际提货需求不能直接编辑，请通过出库撤销处理')
  }
  if (oldValue.status === 'cancelled' || oldValue.status === 'superseded') {
    badRequest('已删除或已被覆盖需求不能修改')
  }
  if (input.status !== undefined && String(input.status) !== 'confirmed') {
    badRequest('需求状态不允许在编辑接口中修改')
  }

  const period = demandPeriodFromInput(input, {
    demandDate: String(oldValue.demand_date),
    start: String(oldValue.demand_start_date ?? oldValue.demand_date),
    end: String(oldValue.demand_end_date ?? oldValue.demand_date),
  })
  const requestedDemandType = input.demandType === undefined ? undefined : demandType(input.demandType)
  const nextTierInput = input.demandTier ?? (requestedDemandType ? demandTierFromType(requestedDemandType) : oldValue.demand_tier)
  const payload = {
    id,
    customerId: String(input.customerId ?? oldValue.customer_id),
    dcId: String(input.dcId ?? oldValue.dc_id),
    productId: String(input.productId ?? oldValue.product_id),
    demandTier: demandTier(nextTierInput, requestedDemandType ?? String(oldValue.demand_type)),
    granularity: granularityValue(input.granularity ?? oldValue.granularity ?? 'day'),
    demandDate: period.demandDate,
    demandStartDate: period.demandStartDate,
    demandEndDate: period.demandEndDate,
    quantityTon: String(input.quantityTon ?? oldValue.quantity_ton),
    source: String(input.source ?? oldValue.source ?? 'manual'),
    status: 'confirmed',
  }

  const nextDemandType = demandTypeFromTier(payload.demandTier)

  await assertCustomerOwnsDc(pool, payload.customerId, payload.dcId)
  await assertCustomerProductBinding(pool, payload.customerId, payload.productId)

  await pool.query(
    `update demand_plans
     set customer_id = $2,
	         dc_id = $3,
	         product_id = $4,
	         demand_type = $5,
	         demand_tier = $6,
	         granularity = $7,
	         demand_date = $8,
	         demand_start_date = $9,
	         demand_end_date = $10,
	         quantity_ton = $11,
	         source = $12,
	         status = $13,
	         updated_at = now()
	     where id = $1`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      nextDemandType,
      payload.demandTier,
      payload.granularity,
      payload.demandDate,
      payload.demandStartDate,
      payload.demandEndDate,
      payload.quantityTon,
      payload.source,
      payload.status,
    ],
	  )
  const overlaps = await findOverlappingRows(pool, { ...payload, id })
  await markSupersededRows(pool, userId, id, overlaps)

  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'demand',
    objectId: id,
    oldValue,
    newValue: { ...payload, demandType: nextDemandType, supersededRows: overlaps.map((row) => row.id) },
  })
  return { ...payload, demandType: nextDemandType, supersededRows: overlaps.map((row) => row.id) }
}

export async function deleteDemand(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from demand_plans where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('需求不存在')
  if (oldValue.source === 'outbound_registration') {
    badRequest('出库登记生成的实际提货需求不能直接删除，请通过出库撤销处理')
  }
  await pool.query('delete from allocations where demand_id = $1', [id])
  await pool.query('delete from shortages where demand_id = $1', [id])
  await pool.query('delete from demand_plans where id = $1', [id])
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'demand',
    objectId: id,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}
