import { createId } from '../../shared/ids'
import { toFixedTon, toNumber } from '../../shared/numbers'
import type { Queryable } from '../../shared/types'
import { assertCustomerOwnsDc, assertCustomerProductBinding } from '../masterData/masterDataService'
import { logOperation } from '../operationLog/operationLogService'
import { badRequest, notFound } from '../../shared/errors'

const allowedDemandTypes = new Set(['estimated', 'precise'])
const customerTotalEstimateSplitSource = 'customer_total_estimate_split'

function dateInSourceYear(demandDate: string, sourceYear: number) {
  return `${sourceYear}${demandDate.slice(4, 10)}`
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
  quantityTon: string
  source: string
}

async function insertDemand(pool: Queryable, userId: string | undefined, payload: DemandPayload): Promise<void> {
  await pool.query(
    `insert into demand_plans
      (id, customer_id, dc_id, product_id, demand_type, demand_date, quantity_ton, source, status, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', $9)`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandType,
      payload.demandDate,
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
  const dcId = dcIdOrEmpty(input.dcId)
  if (!dcId) {
    if (nextDemandType !== 'estimated') {
      badRequest('精确需求必须选择客户 DC')
    }
    return createCustomerTotalEstimatedDemand(pool, userId, input, {
      customerId,
      productId,
      demandType: nextDemandType,
      demandDate: String(input.demandDate),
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
    demandDate: String(input.demandDate),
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
  const demandDate = String(input.demandDate)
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
    const periodDate = dateInSourceYear(demandDate, row.sourceYear)
    await pool.query(
      `insert into historical_sales
        (id, customer_id, dc_id, product_id, period_start, period_end, quantity_ton, source_year)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        createId('HIST'),
        customerId,
        dcId,
        productId,
        periodDate,
        periodDate,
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
    demandDate,
    quantityTon: toFixedTon(finalForecastQtyTon),
    source: 'historical_manual',
  })

  const payload = {
    demandId: demand.id,
    customerId,
    dcId,
    productId,
    demandDate,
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

  const payload = {
    id,
    customerId: String(input.customerId ?? oldValue.customer_id),
    dcId: String(input.dcId ?? oldValue.dc_id),
    productId: String(input.productId ?? oldValue.product_id),
    demandType: input.demandType === undefined ? String(oldValue.demand_type) : demandType(input.demandType),
    demandDate: String(input.demandDate ?? oldValue.demand_date),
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
         quantity_ton = $7,
         source = $8,
         status = $9,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.productId,
      payload.demandType,
      payload.demandDate,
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
