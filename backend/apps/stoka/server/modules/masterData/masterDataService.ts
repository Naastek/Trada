import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  nonNegativeNumeric12Scale3,
  nullablePositiveInt32,
  positiveNumeric12Scale3,
} from '../shared/inputValidation.js'
import { assertProductWeightConfigured, normalizeProductMeasureUnit, normalizeProductPackageUnit, productWeightFromMeasure } from '../shared/productPackaging.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'

const ownedWarehouseType = '普通仓库'
const internalUnpartitionedRegion = '未分区'

function warehouseNameFromPort(portName: unknown): string {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return '未设置仓'
  return port.endsWith('仓') ? port : `${port}仓`
}

function warehouseText(value: unknown, label: string, maxLength = 100): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    badRequest(`${label}须为 1–${maxLength} 个字符`)
  }
  return (value as string).trim()
}

function nullableNonNegativeNumeric12Scale3(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  return nonNegativeNumeric12Scale3(value, label)
}

function positiveNumeric(value: unknown, fallback: unknown, label: string): string {
  return positiveNumeric12Scale3(value === undefined || value === null || value === '' ? fallback : value, label)
}

function statusValue(value: unknown, fallback = 'active'): string {
  const status = String(value ?? fallback)
  if (!['active', 'inactive'].includes(status)) {
    badRequest('状态只能是 active 或 inactive')
  }
  return status
}

function rejectCustomerSupplyStatus(value: unknown): void {
  if (value !== undefined && String(value) !== 'active') {
    badRequest('客户供应产品只表示当前供应，不支持停用状态；请删除供应关系')
  }
}

function rejectRetiredSubstitutionFields(input: unknown): void {
  const record = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  if (
    record.isSubstitutable !== undefined ||
    record.is_substitutable !== undefined ||
    record.substitutionPriority !== undefined ||
    record.substitution_priority !== undefined
  ) {
    badRequest('替代 SKU 请使用 substituteProductIds；旧替代字段已退役')
  }
}

function conversionRateFromWeight(boxWeightKg: number): string {
  return positiveNumeric12Scale3((1000 / boxWeightKg).toFixed(3), '箱规换算率')
}

function productSpecFromWeight(boxWeightKg: number, packageUnit: string): string {
  return `${boxWeightKg.toFixed(3).replace(/\.?0+$/, '')}kg/${packageUnit}`
}

function productMeasurement(input: Record<string, unknown>, old?: Record<string, unknown>) {
  const packageUnit = normalizeProductPackageUnit(input.packageUnit, String(old?.package_unit ?? '箱'))
  const structured = input.packageQuantity !== undefined || input.measureUnit !== undefined || old?.package_quantity != null
  if (structured) {
    const measureUnit = normalizeProductMeasureUnit(input.measureUnit ?? old?.measure_unit ?? 'kg')
    const packageQuantity = positiveNumeric12Scale3(input.packageQuantity ?? old?.package_quantity ?? old?.box_weight_kg, '每包装数值')
    const boxWeightKg = productWeightFromMeasure(packageQuantity, measureUnit)
    // The reciprocal is a legacy presentation field only, never a quantity authority.
    return {
      packageUnit, packageQuantity, measureUnit, boxWeightKg,
      boxConversionRate: boxWeightKg === null ? null : conversionRateFromWeight(Number(boxWeightKg)),
      specification: `${packageQuantity.replace(/\.?0+$/, '')} ${measureUnit}/${packageUnit}`,
      specificationNotes: String(input.specificationNotes ?? old?.specification_notes ?? '') || String(old?.package_quantity == null ? old?.specification ?? '' : ''),
    }
  }
  const fallbackRate = Number(positiveNumeric(input.boxConversionRate, 100, '箱规换算率'))
  const boxWeightKg = positiveNumeric(input.boxWeightKg, old?.box_weight_kg ?? (1000 / fallbackRate).toFixed(3), '每包装重量')
  return {
    packageUnit, packageQuantity: null, measureUnit: 'kg', boxWeightKg,
    boxConversionRate: conversionRateFromWeight(Number(boxWeightKg)),
    specification: String(input.specification ?? old?.specification ?? productSpecFromWeight(Number(boxWeightKg), packageUnit)),
    specificationNotes: String(input.specificationNotes ?? old?.specification_notes ?? ''),
  }
}

// All catalog mutations take this lock before reading either identity namespace.
// It serializes cross-table create/rename/promote/delete races until transaction commit.
async function lockProductCatalog(pool: Queryable) {
  try { await pool.query('select pg_advisory_xact_lock(821074031)') } catch (error) {
    if (!isExplicitUnsupportedAdvisoryLockError(error)) throw error
  }
}

async function assertProductIdentityAvailable(pool: Queryable, id: string, code: string, ownId?: string) {
  const [ready, pending] = await Promise.all([
    pool.query<{ id: string }>('select id from products where id = $1 or product_code = $2', [id, code]),
    pool.query<{ id: string }>("select id from pending_product_specifications where id = $1 or (product_code = $2 and lifecycle = 'pending')", [id, code]),
  ])
  if ([...ready.rows, ...pending.rows].some((row) => row.id !== ownId)) {
    badRequest('产品 ID 或产品编码已被现有产品或待配置规格占用')
  }
}

async function insertReadyProduct(pool: Queryable, payload: Record<string, unknown>) {
  await pool.query(
    `insert into products
      (id, product_code, product_name, product_family, specification, package_unit, box_weight_kg,
       box_conversion_rate, shelf_life_days, min_production_qty, status, package_quantity, measure_unit, specification_notes)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [payload.id, payload.productCode, payload.productName, payload.productFamily, payload.specification,
      payload.packageUnit, payload.boxWeightKg, payload.boxConversionRate, payload.shelfLifeDays,
      payload.minProductionQty, payload.status, payload.packageQuantity, payload.measureUnit, payload.specificationNotes],
  )
}

async function writePendingProduct(pool: Queryable, payload: Record<string, unknown>, update: boolean) {
  const params = [payload.id, payload.productCode, payload.productName, payload.productFamily, payload.specification,
    payload.packageUnit, payload.packageQuantity, payload.measureUnit, payload.specificationNotes,
    payload.shelfLifeDays, payload.minProductionQty, payload.status]
  if (update) {
    await pool.query(
      `update pending_product_specifications set product_code = $2, product_name = $3, product_family = $4,
        specification = $5, package_unit = $6, package_quantity = $7, measure_unit = $8,
        specification_notes = $9, shelf_life_days = $10, min_production_qty = $11, status = $12, updated_at = now()
       where id = $1 and lifecycle = 'pending'`, params,
    )
  } else {
    await pool.query(
      `insert into pending_product_specifications
        (id, product_code, product_name, product_family, specification, package_unit, package_quantity,
         measure_unit, specification_notes, shelf_life_days, min_production_qty, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, params,
    )
  }
}

function withProductStorageState<T extends Record<string, unknown>>(payload: T) {
  const state = payload.boxWeightKg == null ? 'pending' : 'ready'
  return { ...payload, storageState: state, storage_state: state }
}

export async function listProductUnits(pool: Queryable) {
  const result = await pool.query<{ kind: string; name: string }>(
    `select kind, name from product_units
     union select 'package' as kind, package_unit as name from products
     union select 'measure' as kind, measure_unit as name from products
     union select 'package' as kind, package_unit as name from pending_product_specifications
     union select 'measure' as kind, measure_unit as name from pending_product_specifications`,
  )
  const rows = [
    ...['kg', 'g', '吨'].map((name) => ({ kind: 'measure', name })),
    ...['箱', '桶', '瓶', '袋', '罐', '托盘', '车'].map((name) => ({ kind: 'package', name })),
    ...result.rows,
  ]
  const unique = new Map<string, { kind: string; name: string }>()
  for (const row of rows) {
    const name = row.kind === 'measure' ? normalizeProductMeasureUnit(row.name) : normalizeProductPackageUnit(row.name)
    unique.set(`${row.kind}:${name}`, { kind: row.kind, name })
  }
  return [...unique.values()]
}

export async function createProductUnit(pool: Queryable, userId: string | undefined, input: Record<string, unknown>): Promise<{ kind: string; name: string }> {
  if (isTransactionCapablePool(pool)) return withTransaction(pool, (client) => createProductUnit(client, userId, input))
  if (input.kind !== 'measure' && input.kind !== 'package') badRequest('单位类型必须为 measure 或 package')
  if (typeof input.name !== 'string' || !input.name.trim()) badRequest('单位名称不能为空')
  const row = { kind: input.kind, name: input.kind === 'measure' ? normalizeProductMeasureUnit(input.name) : normalizeProductPackageUnit(input.name) }
  const result = await pool.query(
    'insert into product_units (id, kind, name) values ($1, $2, $3) on conflict (kind, name) do nothing returning id',
    [createId('UNIT'), row.kind, row.name],
  )
  if (result.rows[0]) await logOperation(pool, { userId, actionType: 'create', objectType: 'product_unit', objectId: String(result.rows[0].id), newValue: row })
  return row
}

type AcceptedProductConfig = {
  productId: string
  substituteProductIds: string[]
}

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const text = String(item ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function rejectRetiredAcceptedProductShape(input: unknown): void {
  if (Array.isArray(input)) {
    badRequest('客户供应 SKU 请使用 acceptedProducts 对象数组；旧数组格式已退役')
  }
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  if (record.productIds !== undefined || record.acceptedProductIds !== undefined) {
    badRequest('客户供应 SKU 请使用 acceptedProducts；旧 productIds/acceptedProductIds 已退役')
  }
}

function rejectRetiredCustomerPlanningFields(input: unknown): void {
  const record = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  if (record.demandMode !== undefined || record.defaultForecastMethod !== undefined) {
    badRequest('客户计划口径已统一由客户计划和分仓模板管理；旧需求模式字段已退役')
  }
}

function acceptedProductConfigs(input: unknown): AcceptedProductConfig[] {
  rejectRetiredAcceptedProductShape(input)
  const source = Array.isArray((input as { acceptedProducts?: unknown })?.acceptedProducts)
    ? (input as { acceptedProducts: unknown[] }).acceptedProducts
    : []
  const seen = new Set<string>()
  const result: AcceptedProductConfig[] = []
  source.forEach((item) => {
    const record = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null
    rejectRetiredSubstitutionFields(record)
    const productId = String(record?.productId ?? '').trim()
    if (!productId || seen.has(productId)) return
    seen.add(productId)
    result.push({
      productId,
      substituteProductIds: cleanStringList(record?.substituteProductIds ?? record?.substitute_product_ids),
    })
  })
  return result
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
  } catch (beginError) {
    client.release(beginError instanceof Error ? beginError : new Error('Failed to begin transaction'))
    throw beginError
  }
  let result: T
  try {
    result = await work(client)
  } catch (error) {
    try { await client.query('rollback') } catch (rollbackError) {
      const failed = new AggregateError([error, rollbackError], 'Product transaction rollback failed')
      client.release(failed)
      throw failed
    }
    client.release()
    throw error
  }
  try { await client.query('commit') } catch (commitError) {
    client.release(commitError instanceof Error ? commitError : new Error('Transaction commit outcome unknown'))
    throw new HttpError(500, '提交结果状态不确定，请勿重复提交，请刷新页面确认', { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false })
  }
  client.release()
  return result
}

async function purgeLegacySoftDeletedOperationalRows(pool: Queryable): Promise<void> {
  await pool.query(
    `delete from customer_plan_splits
     where plan_id in (
       select id from customer_plans where status in ('cancelled', 'deleted')
     )`,
  )
  await pool.query("delete from customer_plans where status in ('cancelled', 'deleted')")
  await pool.query("delete from actual_pickups where status in ('cancelled', 'deleted')")
  await pool.query(
    `delete from allocations
     where source_type = 'shipment'
       and source_id in (
         select id from shipments where status in ('cancelled', 'deleted')
       )`,
  )
  await pool.query("delete from shipments where status in ('cancelled', 'deleted')")
}

export async function assertProductActive(pool: Queryable, productId: string): Promise<void> {
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['products', productId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该产品已在 Folio 归档，不能用于新业务')
  const binding = await pool.query<{ status: string }>('select status from folio_source_bindings where source_table=$1 and source_id=$2', ['products', productId])
  if (binding.rows[0]?.status === 'pending') badRequest('该产品正在登记 Folio 资料，完成前不能用于业务')
  const result = await pool.query<{box_weight_kg: unknown}>("select box_weight_kg from products where id = $1 and status = 'active' for share", [productId])
  if (result.rowCount === 0) {
    const pending = await pool.query("select id from pending_product_specifications where id = $1 and lifecycle = 'pending'", [productId])
    if (pending.rows[0]) badRequest('产品重量换算待配置，暂不能参与库存、计划或订单计算')
    badRequest('产品已停用')
  }
  assertProductWeightConfigured(result.rows[0])
}

/** Called after backup restoration before any calculation or commit. */
export async function assertProductCatalogIntegrity(pool: Queryable): Promise<void> {
  const collision = await pool.query(
    `select pending.id from pending_product_specifications pending
     join products ready on ready.id = pending.id or ready.product_code = pending.product_code
     where pending.lifecycle = 'pending' limit 1`,
  )
  if (collision.rows[0]) badRequest('备份中的正式产品与待配置规格 ID 或编码冲突，无法安全恢复')
}

export async function assertWarehouseActive(pool: Queryable, warehouseId: string): Promise<void> {
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['warehouses', warehouseId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该仓库已在 Folio 归档，不能用于新业务')
  const binding = await pool.query<{ status: string }>('select status from folio_source_bindings where source_table=$1 and source_id=$2', ['warehouses', warehouseId])
  if (binding.rows[0]?.status === 'pending') badRequest('该仓库正在登记 Folio 资料，完成前不能用于业务')
  const result = await pool.query("select 1 from warehouses where id = $1 and status = 'active'", [warehouseId])
  if (result.rowCount === 0) {
    badRequest('仓库已停用')
  }
}

export async function assertCustomerProductBinding(
  pool: Queryable,
  customerId: string,
  productId: string,
): Promise<void> {
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['customers', customerId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该客户已在 Folio 归档，不能用于新业务')
  const binding = await pool.query<{ status: string }>('select status from folio_source_bindings where source_table=$1 and source_id=$2', ['customers', customerId])
  if (binding.rows[0]?.status === 'pending') badRequest('该客户正在登记 Folio 资料，完成前不能用于业务')
  const result = await pool.query(
    `select 1
	     from product_customer_bindings pcb
	     join customers c on c.id = pcb.customer_id
	     join products p on p.id = pcb.product_id and p.status = 'active'
	     where pcb.customer_id = $1 and pcb.product_id = $2`,
    [customerId, productId],
  )
  if (result.rowCount === 0) {
    badRequest('该客户未供应该产品')
  }
}

export async function createProduct(pool: Queryable, userId: string | undefined, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (isTransactionCapablePool(pool)) return withTransaction(pool, (client) => createProduct(client, userId, input))
  await lockProductCatalog(pool)
  rejectRetiredSubstitutionFields(input)
  const id = String(input.id || createId('SKU'))
  const payload = {
    id,
    productCode: String(input.productCode || id),
    productName: String(input.productName),
    productFamily: String(input.productFamily ?? '默认系列'),
    ...productMeasurement(input),
    shelfLifeDays: nullablePositiveInt32(input.shelfLifeDays, '保质期天数'),
    minProductionQty: nullableNonNegativeNumeric12Scale3(input.minProductionQty, '最小生产量'),
    status: statusValue(input.status),
  }
  await assertProductIdentityAvailable(pool, id, payload.productCode)
  await createProductUnit(pool, userId, { kind: 'package', name: payload.packageUnit })
  await createProductUnit(pool, userId, { kind: 'measure', name: payload.measureUnit })
  if (payload.boxWeightKg === null) await writePendingProduct(pool, payload, false)
  else await insertReadyProduct(pool, payload)
  const result = withProductStorageState(payload)
  await logOperation(pool, { userId, actionType: 'create', objectType: 'product', objectId: id, newValue: result })
  return result
}

export async function updateProduct(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
  folioAudit?: { service: 'folio'; sourceId: string; fieldRecords: Record<string, string> },
): Promise<Record<string, unknown>> {
  // Routes already provide the calculation transaction.  Service callers that
  // do not get the same row lock and reference check as one atomic operation.
  if (isTransactionCapablePool(pool)) {
    return withTransaction(pool, (client) => updateProduct(client, userId, id, input, folioAudit))
  }
  await lockProductCatalog(pool)
  rejectRetiredSubstitutionFields(input)
  const current = await pool.query<Record<string, string | number | boolean | null>>('select * from products where id = $1 for update', [id])
  const pending = current.rows[0] ? null : await pool.query<Record<string, string | number | boolean | null>>(
    "select * from pending_product_specifications where id = $1 and lifecycle = 'pending' for update", [id],
  )
  const oldValue = current.rows[0] ?? pending?.rows[0]
  if (!oldValue) notFound('产品不存在')

  const payload = {
    id,
    productCode: String(input.productCode ?? oldValue.product_code),
    productName: String(input.productName ?? oldValue.product_name),
    productFamily: String(input.productFamily ?? oldValue.product_family),
    ...productMeasurement(input, oldValue),
    shelfLifeDays:
      input.shelfLifeDays === undefined
        ? oldValue.shelf_life_days
        : nullablePositiveInt32(input.shelfLifeDays, '保质期天数'),
    minProductionQty:
      input.minProductionQty === undefined
        ? oldValue.min_production_qty
        : nullableNonNegativeNumeric12Scale3(input.minProductionQty, '最小生产量'),
    status: statusValue(input.status, String(oldValue.status)),
  }
  await assertProductIdentityAvailable(pool, id, payload.productCode, id)
  if (current.rows[0] && payload.boxWeightKg === null) {
    badRequest('正式产品不能改为未知重量单位；请新增待配置产品，保留现有产品及历史数据')
  }
  if (pending?.rows[0]) {
    await createProductUnit(pool, userId, { kind: 'package', name: payload.packageUnit })
    await createProductUnit(pool, userId, { kind: 'measure', name: payload.measureUnit })
    if (payload.boxWeightKg === null) await writePendingProduct(pool, payload, true)
    else {
      await insertReadyProduct(pool, payload)
      await pool.query("update pending_product_specifications set lifecycle = 'promoted', promoted_at = now(), updated_at = now() where id = $1 and lifecycle = 'pending'", [id])
    }
    const result = withProductStorageState(payload)
    await logOperation(pool, folioAudit
      ? { userId, actionType: 'folio_projection', objectType: 'product', objectId: id, newValue: folioAudit, reason: 'Folio 共同资料投影' }
      : { userId, actionType: payload.boxWeightKg === null ? 'update' : 'promote', objectType: 'product', objectId: id, oldValue, newValue: result })
    return result
  }
  const packagingChanged = payload.packageUnit !== normalizeProductPackageUnit(oldValue.package_unit, '箱')
    || payload.boxWeightKg !== (oldValue.box_weight_kg == null ? null : positiveNumeric12Scale3(oldValue.box_weight_kg, '产品每包装重量'))
  if (packagingChanged) {
    const references = await pool.query<{
      customer_plan_count: number
      order_count: number
      inventory_count: number
      shipment_count: number
    }>(
      `select
         (select count(*)::int from customer_plans where product_id = $1) as customer_plan_count,
         (select count(*)::int from actual_pickups where product_id = $1) as order_count,
         ((select count(*)::int from inventories where product_id = $1) + (select count(*)::int from inventory_snapshots where product_id = $1)) as inventory_count,
         ((select count(*)::int from shipments where product_id = $1) + (select count(*)::int from shipment_schedule_lines where product_id = $1)) as shipment_count`,
      [id],
    )
    const usage = references.rows[0]
    const blockers = [
      ['客户计划', usage?.customer_plan_count],
      ['客户订单', usage?.order_count],
      ['库存', usage?.inventory_count],
      ['船期安排', usage?.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`产品已有业务记录，不能修改包装单位或每包装重量：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }
  }
  await createProductUnit(pool, userId, { kind: 'package', name: payload.packageUnit })
  await createProductUnit(pool, userId, { kind: 'measure', name: payload.measureUnit })
  await pool.query(
    `update products
     set product_code = $2,
         product_name = $3,
         product_family = $4,
         specification = $5,
         package_unit = $6,
         box_weight_kg = $7,
         box_conversion_rate = $8,
         shelf_life_days = $9,
         min_production_qty = $10,
         status = $11,
         package_quantity = $12,
         measure_unit = $13,
         specification_notes = $14,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.productCode,
      payload.productName,
      payload.productFamily,
      payload.specification,
      payload.packageUnit,
      payload.boxWeightKg,
      payload.boxConversionRate,
      payload.shelfLifeDays,
      payload.minProductionQty,
      payload.status,
      payload.packageQuantity,
      payload.measureUnit,
      payload.specificationNotes,
    ],
  )
  await logOperation(pool, folioAudit ? {
    userId, actionType: 'folio_projection', objectType: 'product', objectId: id,
    newValue: folioAudit, reason: 'Folio 共同资料投影',
  } : {
    userId,
    actionType: 'update',
    objectType: 'product',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return withProductStorageState(payload)
}

/** Updates Stoka-only settings without reading and writing Folio-owned columns. */
export async function updateProductBusinessSettings(pool: Queryable, userId: string | undefined, id: string, input: Record<string, unknown>) {
  const current = await pool.query<Record<string, unknown>>('select product_family,specification_notes,shelf_life_days,min_production_qty from products where id=$1 for update', [id])
  const row = current.rows[0]
  if (!row) notFound('产品不存在')
  const productFamily = input.productFamily === undefined ? warehouseText(row.product_family, '产品系列', 120) : warehouseText(input.productFamily, '产品系列', 120)
  const specificationNotes = input.specificationNotes === undefined ? String(row.specification_notes ?? '') : (() => {
    if (typeof input.specificationNotes !== 'string' || input.specificationNotes.length > 2_000) badRequest('规格备注须为不超过 2000 个字符的文本')
    return input.specificationNotes
  })()
  const shelfLifeDays = input.shelfLifeDays === undefined ? row.shelf_life_days : nullablePositiveInt32(input.shelfLifeDays, '保质期天数')
  const minProductionQty = input.minProductionQty === undefined ? row.min_production_qty : nullableNonNegativeNumeric12Scale3(input.minProductionQty, '最小生产量')
  await pool.query('update products set product_family=$2,specification_notes=$3,shelf_life_days=$4,min_production_qty=$5,updated_at=now() where id=$1', [id, productFamily, specificationNotes, shelfLifeDays, minProductionQty])
  const result = { id, productFamily, specificationNotes, shelfLifeDays, minProductionQty }
  await logOperation(pool, { userId, actionType: 'update_business_settings', objectType: 'product', objectId: id, oldValue: row, newValue: result })
  return result
}

export async function deleteProduct(pool: Queryable, userId: string | undefined, id: string) {
  return deleteProductPermanently(pool, userId, id, 'delete')
}

export async function hardDeleteProduct(pool: Queryable, userId: string | undefined, id: string) {
  return deleteProductPermanently(pool, userId, id, 'hard_delete')
}

async function deleteProductPermanently(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  actionType: 'delete' | 'hard_delete',
) {
  return withTransaction(pool, async (client) => {
    await lockProductCatalog(client)
    const pending = await client.query<Record<string, unknown>>("select * from pending_product_specifications where id = $1 and lifecycle = 'pending' for update", [id])
    if (pending.rows[0]) {
      await client.query("update pending_product_specifications set lifecycle = 'deleted', updated_at = now() where id = $1 and lifecycle = 'pending'", [id])
      await logOperation(client, { userId, actionType, objectType: 'product', objectId: id, newValue: { id, deleted: true, storageState: 'pending' } })
      return { id, deleted: true, removed: { pendingSpecifications: 1 } }
    }
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from products where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('产品不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
      inventory_count: number
      shipment_count: number
    }>(
      `select
         (select count(*)::int from customer_plans where product_id = $1 and status not in ('cancelled', 'deleted')) as customer_plan_count,
         (select count(*)::int from actual_pickups where product_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from inventories where product_id = $1) as inventory_count,
         ((select count(*)::int from shipments where product_id = $1 and status not in ('cancelled', 'deleted')) + (select count(*)::int from shipment_schedule_lines where product_id = $1)) as shipment_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['客户订单', counts.actual_pickup_count],
      ['库存', counts.inventory_count],
      ['船期安排', counts.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`产品已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    // Preserve previously offered legacy unit labels even after the last product is deleted.
    await createProductUnit(client, userId, { kind: 'package', name: normalizeProductPackageUnit(oldValue.package_unit) })
    await createProductUnit(client, userId, { kind: 'measure', name: normalizeProductMeasureUnit(oldValue.measure_unit ?? 'kg') })

    const removed = {
      coverageCells: (await client.query('delete from coverage_period_cells where product_id = $1', [id])).rowCount ?? 0,
      warehouseReplenishmentRequirements: (await client.query(
        'delete from warehouse_replenishment_requirements where product_id = $1',
        [id],
      )).rowCount ?? 0,
      inventorySnapshots: (await client.query('delete from inventory_snapshots where product_id = $1', [id])).rowCount ?? 0,
      alerts: (await client.query('delete from alerts where product_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where product_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where product_id = $1', [id])).rowCount ?? 0,
      bindings: (await client.query('delete from product_customer_bindings where product_id = $1', [id])).rowCount ?? 0,
      products: (await client.query('delete from products where id = $1', [id])).rowCount ?? 0,
    }

    await logOperation(client, {
      userId,
      actionType,
      objectType: 'product',
      objectId: id,
      newValue: { id, deleted: true, removed },
    })
    return { id, deleted: true, removed }
  })
}

export async function createCustomer(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  rejectRetiredCustomerPlanningFields(input)
  const id = String(input.id || createId('CUST'))
  const payload = {
    id,
    customerCode: String(input.customerCode || id),
    customerName: String(input.customerName),
  }
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ($1, $2, $3)`,
    [
      payload.id,
      payload.customerCode,
      payload.customerName,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'customer', objectId: id, newValue: payload })
  return payload
}

async function assertActiveProducts(pool: Queryable, productIds: string[]): Promise<void> {
  if (productIds.length === 0) return
  const placeholders = productIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ id: string }>(
    `select id from products where id in (${placeholders}) and status = 'active'`,
    productIds,
  )
  const activeIds = new Set(result.rows.map((row) => row.id))
  const missing = productIds.filter((productId) => !activeIds.has(productId))
  if (missing.length > 0) {
    badRequest(`产品不存在或已停用：${missing.join('、')}`)
  }
}

function substitutionId(customerId: string, productId: string, substituteProductId: string) {
  return `PCS-${customerId}-${productId}-${substituteProductId}`
}

async function productFamilyMap(pool: Queryable, productIds: string[]): Promise<Map<string, string>> {
  if (productIds.length === 0) return new Map()
  const placeholders = productIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ id: string; product_family: string }>(
    `select id, product_family
     from products
     where id in (${placeholders}) and status = 'active'`,
    productIds,
  )
  return new Map(result.rows.map((row) => [row.id, row.product_family]))
}

async function assertCustomerBoundProducts(pool: Queryable, customerId: string, productIds: string[]): Promise<void> {
  if (productIds.length === 0) return
  const placeholders = productIds.map((_, index) => `$${index + 2}`).join(', ')
  const result = await pool.query<{ product_id: string }>(
    `select product_id
     from product_customer_bindings
     where customer_id = $1 and product_id in (${placeholders})
     for update`,
    [customerId, ...productIds],
  )
  const boundIds = new Set(result.rows.map((row) => row.product_id))
  const missing = productIds.filter((productId) => !boundIds.has(productId))
  if (missing.length > 0) {
    badRequest(`主要产品必须先加入该客户供应 SKU：${missing.join('、')}`)
  }
}

async function assertSubstitutesShareProductFamily(
  pool: Queryable,
  productId: string,
  substituteProductIds: string[],
) {
  if (substituteProductIds.includes(productId)) {
    badRequest('备选产品不能选择主要产品自身')
  }
  // A product family constrains substitution only. A product without a
  // classification remains a valid primary SKU, including when first selected
  // from Folio; it cannot have substitutes until the local classification is
  // supplied.
  if (substituteProductIds.length === 0) return
  const families = await productFamilyMap(pool, [productId, ...substituteProductIds])
  const baseFamily = families.get(productId)
  if (!baseFamily?.trim()) {
    badRequest('请先在 Stoka 产品业务资料中设置产品系列，再配置备选产品')
  }
  const crossFamily = substituteProductIds.filter(
    (substituteProductId) => families.get(substituteProductId) !== baseFamily,
  )
  if (crossFamily.length > 0) {
    badRequest(`备选产品必须是同一产品系列：${crossFamily.join('、')}`)
  }
}

async function replaceProductSubstitutes(
  pool: Queryable,
  customerId: string,
  productId: string,
  substituteProductIds: string[],
) {
  const cleaned = cleanStringList(substituteProductIds)
  await assertCustomerBoundProducts(pool, customerId, [productId])
  await assertSubstitutesShareProductFamily(pool, productId, cleaned)

  await pool.query(
    `delete from product_customer_substitutions
     where customer_id = $1 and product_id = $2`,
    [customerId, productId],
  )
  for (const [index, substituteProductId] of cleaned.entries()) {
    await pool.query(
      `insert into product_customer_substitutions
        (id, customer_id, product_id, substitute_product_id, substitution_priority)
       values ($1, $2, $3, $4, $5)
       on conflict (customer_id, product_id, substitute_product_id)
       do update set substitution_priority = excluded.substitution_priority, updated_at = now()`,
      [substitutionId(customerId, productId, substituteProductId), customerId, productId, substituteProductId, index + 1],
    )
  }
  return cleaned
}

async function listSubstituteProductIds(pool: Queryable, customerId: string, productId: string): Promise<string[]> {
  const result = await pool.query<{ substitute_product_id: string }>(
    `select substitute_product_id
     from product_customer_substitutions
     where customer_id = $1 and product_id = $2
     order by substitution_priority, substitute_product_id`,
    [customerId, productId],
  )
  return result.rows.map((row) => row.substitute_product_id)
}

export async function createGuidedCustomer(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const acceptedProducts = acceptedProductConfigs(input)
    if (acceptedProducts.length === 0) {
      badRequest('请至少选择一个正在供应产品')
    }
    const acceptedProductIds = acceptedProducts.map((item) => item.productId)
    await assertActiveProducts(client, acceptedProductIds)
    const customer = await createCustomer(client, userId, input)
    for (const acceptedProduct of acceptedProducts) {
      await bindProductToCustomer(client, userId, acceptedProduct.productId, customer.id, acceptedProduct)
    }
    for (const acceptedProduct of acceptedProducts) {
      await replaceProductSubstitutes(
        client,
        customer.id,
        acceptedProduct.productId,
        acceptedProduct.substituteProductIds,
      )
    }
    const result = { ...customer, acceptedProducts }
    await logOperation(client, {
      userId,
      actionType: 'configure_accepted_products',
      objectType: 'customer',
      objectId: customer.id,
      newValue: result,
    })
    return result
  })
}

export async function updateCustomer(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
  folioAudit?: { service: 'folio'; sourceId: string; fieldRecords: Record<string, string> },
) {
  rejectRetiredCustomerPlanningFields(input)
  const current = await pool.query<Record<string, string | null>>('select * from customers where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('客户不存在')
  const payload = {
    id,
    customerCode: String(input.customerCode ?? oldValue.customer_code),
    customerName: String(input.customerName ?? oldValue.customer_name),
  }
  await pool.query(
    `update customers
     set customer_code = $2,
         customer_name = $3,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerCode,
      payload.customerName,
    ],
  )
  await logOperation(pool, folioAudit ? {
    userId, actionType: 'folio_projection', objectType: 'customer', objectId: id,
    newValue: folioAudit, reason: 'Folio 共同资料投影',
  } : {
    userId,
    actionType: 'update',
    objectType: 'customer',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

export async function deleteCustomer(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from customers where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('客户不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
    }>(
      `select
         (select count(*)::int from customer_plans where customer_id = $1 and status not in ('cancelled', 'deleted')) as customer_plan_count,
         (select count(*)::int from actual_pickups where customer_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['客户订单', counts.actual_pickup_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`客户已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      coverageCells: (await client.query('delete from coverage_period_cells where customer_id = $1', [id])).rowCount ?? 0,
      warehouseReplenishmentRequirements: (await client.query(
        'delete from warehouse_replenishment_requirements where customer_id = $1',
        [id],
      )).rowCount ?? 0,
      alerts: (await client.query('delete from alerts where customer_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where customer_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where customer_id = $1', [id])).rowCount ?? 0,
      splitTemplateLines: (await client.query(
        `delete from customer_plan_split_template_lines
         where template_id in (select id from customer_plan_split_templates where customer_id = $1)`,
        [id],
      )).rowCount ?? 0,
      splitTemplates: (await client.query('delete from customer_plan_split_templates where customer_id = $1', [id])).rowCount ?? 0,
      bindings: (await client.query('delete from product_customer_bindings where customer_id = $1', [id])).rowCount ?? 0,
      defaultCustomerPreferences: (await client.query(
        `update user_preferences
         set default_customer_id = null,
             updated_at = now()
         where default_customer_id = $1`,
        [id],
      )).rowCount ?? 0,
      customers: (await client.query('delete from customers where id = $1', [id])).rowCount ?? 0,
    }

    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'customer',
      objectId: id,
      newValue: { id, deleted: true, removed },
    })
    return { id, deleted: true, removed }
  })
}

export async function createWarehouse(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('WH'))
  const portName = input.portName == null ? '' : String(input.portName)
  const warehouseName = warehouseText(input.warehouseName ?? (portName.trim() ? warehouseNameFromPort(portName) : ''), '仓库名称')
  const payload = {
    id,
    warehouseCode: warehouseText(input.warehouseCode || id, '仓库编号'),
    warehouseName,
    portName,
    region: String(input.region ?? internalUnpartitionedRegion),
    // Folio selection may establish a stable warehouse identity before a
    // Stoka-only warehouse type has been decided. An explicit empty value is
    // preserved; old callers that omit it retain the historical default.
    warehouseType: input.warehouseType === '' ? '' : warehouseText(input.warehouseType ?? ownedWarehouseType, '仓库类型', 50),
    status: statusValue(input.status),
  }
  await pool.query(
    `insert into warehouses
      (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      payload.id,
      payload.warehouseCode,
      payload.warehouseName,
      payload.portName,
      payload.region,
      payload.warehouseType,
      payload.status,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'warehouse', objectId: id, newValue: payload })
  return payload
}

export async function updateWarehouse(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
  folioAudit?: { service: 'folio'; sourceId: string; fieldRecords: Record<string, string> },
) {
  const current = await pool.query<Record<string, string>>('select * from warehouses where id = $1 for update', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('仓库不存在')
  const portName = String(input.portName ?? oldValue.port_name)
  const payload = {
    id,
    warehouseCode: warehouseText(input.warehouseCode ?? oldValue.warehouse_code, '仓库编号'),
    warehouseName: warehouseText(input.warehouseName ?? oldValue.warehouse_name, '仓库名称'),
    portName,
    region: String(input.region ?? oldValue.region ?? internalUnpartitionedRegion),
    warehouseType: warehouseText(input.warehouseType ?? oldValue.warehouse_type, '仓库类型', 50),
    status: statusValue(input.status, String(oldValue.status)),
  }
  await pool.query(
    `update warehouses
     set warehouse_code = $2,
         warehouse_name = $3,
         port_name = $4,
         region = $5,
         warehouse_type = $6,
         status = $7,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.warehouseCode,
      payload.warehouseName,
      payload.portName,
      payload.region,
      payload.warehouseType,
      payload.status,
    ],
  )
  await logOperation(pool, folioAudit ? {
    userId, actionType: 'folio_projection', objectType: 'warehouse', objectId: id,
    newValue: folioAudit, reason: 'Folio 共同资料投影',
  } : {
    userId,
    actionType: 'update',
    objectType: 'warehouse',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

/** Updates Stoka-only warehouse configuration without replaying Folio fields. */
export async function updateWarehouseBusinessSettings(pool: Queryable, userId: string | undefined, id: string, input: Record<string, unknown>) {
  const current = await pool.query<Record<string, unknown>>('select port_name,warehouse_type from warehouses where id=$1 for update', [id])
  const row = current.rows[0]
  if (!row) notFound('仓库不存在')
  const portName = input.portName === undefined ? warehouseText(row.port_name, '港口', 120) : warehouseText(input.portName, '港口', 120)
  const warehouseType = input.warehouseType === undefined ? String(row.warehouse_type) : warehouseText(input.warehouseType, '仓库类型', 50)
  await pool.query('update warehouses set port_name=$2,warehouse_type=$3,updated_at=now() where id=$1', [id, portName, warehouseType])
  const result = { id, portName, warehouseType }
  await logOperation(pool, { userId, actionType: 'update_business_settings', objectType: 'warehouse', objectId: id, oldValue: row, newValue: result })
  return result
}

export async function deleteWarehouse(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from warehouses where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('仓库不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
      inventory_count: number
      shipment_count: number
    }>(
      `select
         (select count(*)::int from customer_plan_splits where warehouse_id = $1) as customer_plan_count,
         (select count(*)::int from actual_pickups where warehouse_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from inventories where warehouse_id = $1) as inventory_count,
         ((select count(*)::int from shipments where target_warehouse_id = $1 and status not in ('cancelled', 'deleted')) + (select count(*)::int from shipment_schedule_lines where target_warehouse_id = $1)) as shipment_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['客户订单', counts.actual_pickup_count],
      ['库存', counts.inventory_count],
      ['船期安排', counts.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`仓库已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      coverageCells: (await client.query('delete from coverage_period_cells where warehouse_id = $1', [id])).rowCount ?? 0,
      warehouseReplenishmentRequirements: (await client.query(
        'delete from warehouse_replenishment_requirements where warehouse_id = $1',
        [id],
      )).rowCount ?? 0,
      inventorySnapshots: (await client.query('delete from inventory_snapshots where warehouse_id = $1', [id])).rowCount ?? 0,
      alerts: (await client.query('delete from alerts where warehouse_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where source_warehouse_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where affected_warehouse_id = $1 or warehouse_id = $1', [id])).rowCount ?? 0,
      splitTemplateLines: (await client.query('delete from customer_plan_split_template_lines where warehouse_id = $1', [id])).rowCount ?? 0,
      warehouses: (await client.query('delete from warehouses where id = $1', [id])).rowCount ?? 0,
    }

    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'warehouse',
      objectId: id,
      newValue: { id, deleted: true, removed },
    })
    return { id, deleted: true, removed }
  })
}

export async function bindProductToCustomer(
  pool: Queryable,
  userId: string | undefined,
  productId: string,
  customerId: string,
  input: unknown = {},
) {
  return withTransaction(pool, async (client) => {
    const id = `PCB-${productId}-${customerId}`
    const record = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
    rejectCustomerSupplyStatus(record.status)
    rejectRetiredSubstitutionFields(record)
    await assertProductActive(client, productId)
    const customer = await client.query('select 1 from customers where id = $1', [customerId])
    if (customer.rowCount === 0) {
      badRequest('客户不存在')
    }
    const existing = await client.query('select 1 from product_customer_bindings where product_id = $1 and customer_id = $2', [
      productId,
      customerId,
    ])
    if (existing.rowCount && existing.rowCount > 0) {
      badRequest('该客户已在供应此产品')
    }
    const requestedSubstituteProductIds = cleanStringList(
      record.substituteProductIds ?? record.substitute_product_ids,
    )
    await assertSubstitutesShareProductFamily(client, productId, requestedSubstituteProductIds)
    await client.query(
      `insert into product_customer_bindings
         (id, product_id, customer_id)
       values ($1, $2, $3)`,
      [id, productId, customerId],
    )
    const substituteProductIds = await replaceProductSubstitutes(
      client,
      customerId,
      productId,
      requestedSubstituteProductIds,
    )
    const payload = { id, productId, customerId, substituteProductIds }
    await logOperation(client, {
      userId,
      actionType: 'bind',
      objectType: 'product_customer_binding',
      objectId: id,
      newValue: payload,
    })
    return payload
  })
}

export async function updateProductCustomerBinding(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const current = await client.query<{
      id: string
      product_id: string
      customer_id: string
    }>(
      `select id, product_id, customer_id
       from product_customer_bindings
       where id = $1
       for update`,
      [id],
    )
    const oldValue = current.rows[0]
    if (!oldValue) notFound('供应关系不存在')
    rejectRetiredSubstitutionFields(input)
    if (
      (input.productId !== undefined && String(input.productId) !== oldValue.product_id) ||
      (input.customerId !== undefined && String(input.customerId) !== oldValue.customer_id)
    ) {
      badRequest('已有供应关系不允许直接修改客户或产品，请新增供应关系并删除旧关系')
    }
    if (input.status !== undefined) {
      badRequest('客户供应产品不支持启停状态；请删除供应关系')
    }
    const oldSubstituteProductIds = await listSubstituteProductIds(client, oldValue.customer_id, oldValue.product_id)
    const hasSubstituteProductIds = input.substituteProductIds !== undefined || input.substitute_product_ids !== undefined
    const substituteProductIds = hasSubstituteProductIds
      ? cleanStringList(input.substituteProductIds ?? input.substitute_product_ids)
      : oldSubstituteProductIds
    const payload = {
      id,
      productId: String(oldValue.product_id),
      customerId: String(oldValue.customer_id),
      substituteProductIds,
    }
    const updated = await client.query(
      `update product_customer_bindings
       set updated_at = now()
       where id = $1`,
      [id],
    )
    if (updated.rowCount !== 1) {
      notFound('供应关系不存在')
    }
    if (hasSubstituteProductIds) {
      await replaceProductSubstitutes(client, payload.customerId, payload.productId, substituteProductIds)
    }
    await logOperation(client, {
      userId,
      actionType: 'update',
      objectType: 'product_customer_binding',
      objectId: id,
      oldValue: { ...oldValue, substituteProductIds: oldSubstituteProductIds },
      newValue: payload,
    })
    return payload
  })
}

export async function deleteProductCustomerBinding(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const current = await client.query<Record<string, unknown>>(
      `select *
       from product_customer_bindings
       where id = $1
       for update`,
      [id],
    )
    const oldValue = current.rows[0]
    if (!oldValue) notFound('供应关系不存在')
    await client.query(
      `delete from product_customer_substitutions
       where customer_id = $1
         and product_id = $2`,
      [String(oldValue.customer_id), String(oldValue.product_id)],
    )
    const deleted = await client.query('delete from product_customer_bindings where id = $1', [id])
    if (deleted.rowCount !== 1) {
      notFound('供应关系不存在')
    }
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'product_customer_binding',
      objectId: id,
      newValue: { id, deleted: true },
    })
    return { id, deleted: true }
  })
}

export async function replaceCustomerAcceptedProducts(
  pool: Queryable,
  userId: string | undefined,
  customerId: string,
  input: unknown,
) {
  return withTransaction(pool, async (client) => {
    const customer = await client.query('select 1 from customers where id = $1', [customerId])
    if (customer.rowCount === 0) {
      badRequest('客户不存在')
    }

    const acceptedProducts = acceptedProductConfigs(input)
    const productIds = acceptedProducts.map((item) => item.productId)
    if (productIds.length === 0) {
      badRequest('请至少选择一个正在供应产品')
    }
    await assertActiveProducts(client, productIds)

    const current = await client.query<{
      id: string
      product_id: string
    }>(
      'select id, product_id from product_customer_bindings where customer_id = $1 order by product_id',
      [customerId],
    )
    const desired = new Map(acceptedProducts.map((item) => [item.productId, item]))
    const currentIds = new Set(current.rows.map((row) => row.product_id))
    const currentAcceptedProducts = []
    for (const row of current.rows) {
      currentAcceptedProducts.push({
        productId: row.product_id,
        substituteProductIds: await listSubstituteProductIds(client, customerId, row.product_id),
      })
    }
    const oldValue = {
      customerId,
      acceptedProducts: currentAcceptedProducts,
    }

    for (const binding of current.rows) {
      if (!desired.has(binding.product_id)) {
        await deleteProductCustomerBinding(client, userId, binding.id)
      }
    }
    for (const acceptedProduct of acceptedProducts) {
      if (!currentIds.has(acceptedProduct.productId)) {
        await bindProductToCustomer(client, userId, acceptedProduct.productId, customerId, acceptedProduct)
      }
    }
    for (const acceptedProduct of acceptedProducts) {
      await replaceProductSubstitutes(
        client,
        customerId,
        acceptedProduct.productId,
        acceptedProduct.substituteProductIds,
      )
    }

    const result = { customerId, acceptedProducts }
    await logOperation(client, {
      userId,
      actionType: 'replace_accepted_products',
      objectType: 'customer',
      objectId: customerId,
      oldValue,
      newValue: result,
    })
    return result
  })
}
