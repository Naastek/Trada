import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { Queryable } from '../../shared/types'
import { assertCustomerOwnsDc, assertCustomerProductBinding } from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'
import { badRequest, notFound } from '../../shared/errors'

const allowedDemandTypes = new Set(['estimated', 'precise'])
const customerTotalEstimateSplitSource = 'customer_total_estimate_split'

function shiftDateYears(date: string, yearOffset: number) {
  const [year, month, day] = date.split('-').map(Number)
  const shifted = new Date(Date.UTC(year + yearOffset, month - 1, day))
  if (shifted.getUTCMonth() !== month - 1 || shifted.getUTCDate() !== day) {
    badRequest('历史同期日期不存在')
  }
  return shifted.toISOString().slice(0, 10)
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
  demandDate: string
  demandStartDate: string
  demandEndDate: string
  quantityTon: string
  source: string
}

async function insertDemand(pool: Queryable, userId: string | undefined, payload: DemandPayload): Promise<void> {
  await pool.query(
    `insert into demand_plans
      (id, customer_id, dc_id, product_id, demand_type, demand_date, demand_start_date, demand_end_date, quantity_ton, source, status, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'confirmed', $11)`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandType,
      payload.demandDate,
      payload.demandStartDate,
      payload.demandEndDate,
      payload.quantityTon,
      payload.source,
      userId ?? null,
    ],
  )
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
    demandType: 'estimated',
    demandDate: basePayload.demandDate,
    demandStartDate: basePayload.demandStartDate,
    demandEndDate: basePayload.demandEndDate,
    quantityTon: splitQuantities[index],
    source: customerTotalEstimateSplitSource,
  }))

  for (const row of rows) {
    await insertDemand(pool, userId, row)
  }

  const payload = {
    id: baseId,
    customerId: basePayload.customerId,
    productId: basePayload.productId,
    demandType: 'estimated',
    demandDate: basePayload.demandDate,
    demandStartDate: basePayload.demandStartDate,
    demandEndDate: basePayload.demandEndDate,
    totalQuantityTon: toFixedTon(basePayload.quantityTon),
    source: customerTotalEstimateSplitSource,
    rows,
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
  const customerId = String(input.customerId)
  const productId = String(input.productId)
  const nextDemandType = demandType(input.demandType)
  const nextQuantityTon = requiredDemandQuantity(input.quantityTon)
  const period = demandPeriodFromInput(input)
  const dcId = dcIdOrEmpty(input.dcId)
  if (!dcId) {
    if (nextDemandType !== 'estimated') {
      badRequest('精确需求必须选择客户 DC')
    }
    return createCustomerTotalEstimatedDemand(pool, userId, input, {
      customerId,
      productId,
      demandType: nextDemandType,
      demandDate: period.demandDate,
      demandStartDate: period.demandStartDate,
      demandEndDate: period.demandEndDate,
      quantityTon: nextQuantityTon,
    })
  }

  await assertCustomerOwnsDc(pool, customerId, dcId)
  await assertCustomerProductBinding(pool, customerId, productId)
  const id = String(input.id || createId('DEM'))
  const payload: DemandPayload = {
    id,
    customerId,
    dcId,
    productId,
    demandType: nextDemandType,
    demandDate: period.demandDate,
    demandStartDate: period.demandStartDate,
    demandEndDate: period.demandEndDate,
    quantityTon: String(input.quantityTon),
    source: String(input.source ?? 'manual'),
  }
  await insertDemand(pool, userId, payload)
  await logOperation(pool, { userId, actionType: 'create', objectType: 'demand', objectId: id, newValue: payload })
  return payload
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
    demandType: 'estimated',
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
  if (oldValue.status === 'cancelled') {
    badRequest('已删除需求不能修改')
  }
  if (input.status !== undefined && String(input.status) !== 'confirmed') {
    badRequest('需求状态不允许在编辑接口中修改')
  }

  const period = demandPeriodFromInput(input, {
    demandDate: String(oldValue.demand_date),
    start: String(oldValue.demand_start_date ?? oldValue.demand_date),
    end: String(oldValue.demand_end_date ?? oldValue.demand_date),
  })
  const payload = {
    id,
    customerId: String(input.customerId ?? oldValue.customer_id),
    dcId: String(input.dcId ?? oldValue.dc_id),
    productId: String(input.productId ?? oldValue.product_id),
    demandType: input.demandType === undefined ? String(oldValue.demand_type) : demandType(input.demandType),
    demandDate: period.demandDate,
    demandStartDate: period.demandStartDate,
    demandEndDate: period.demandEndDate,
    quantityTon: String(input.quantityTon ?? oldValue.quantity_ton),
    source: String(input.source ?? oldValue.source ?? 'manual'),
    status: 'confirmed',
  }

  if (!allowedDemandTypes.has(payload.demandType)) {
    badRequest('需求类型只支持预估或精确')
  }

  await assertCustomerOwnsDc(pool, payload.customerId, payload.dcId)
  await assertCustomerProductBinding(pool, payload.customerId, payload.productId)

  await pool.query(
    `update demand_plans
     set customer_id = $2,
         dc_id = $3,
         product_id = $4,
         demand_type = $5,
         demand_date = $6,
         demand_start_date = $7,
         demand_end_date = $8,
         quantity_ton = $9,
         source = $10,
         status = $11,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandType,
      payload.demandDate,
      payload.demandStartDate,
      payload.demandEndDate,
      payload.quantityTon,
      payload.source,
      payload.status,
    ],
  )

  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'demand',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

export async function deleteDemand(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from demand_plans where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('需求不存在')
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
