import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import {
  nonNegativeNumeric12Scale3,
  nullablePositiveInt32,
  positiveNumeric12Scale3,
} from '../shared/inputValidation.js'
import { normalizeProductMeasureUnit, normalizeProductPackageUnit, productWeightFromMeasure } from '../shared/productPackaging.js'
import { purgeLegacySoftDeletedOperationalRows, rejectRetiredSubstitutionFields, statusValue, warehouseText, withTransaction } from './masterDataShared.js'

export { assertCustomerProductBinding,bindProductToCustomer,createCustomer,createGuidedCustomer,deleteCustomer,deleteProductCustomerBinding,replaceCustomerAcceptedProducts,updateCustomer,updateProductCustomerBinding } from './customerMasterDataService.js'
export { assertProductActive } from './masterDataShared.js'
export { assertWarehouseActive,createWarehouse,deleteWarehouse,updateWarehouse,updateWarehouseBusinessSettings } from './warehouseMasterDataService.js'

function nullableNonNegativeNumeric12Scale3(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  return nonNegativeNumeric12Scale3(value, label)
}

function positiveNumeric(value: unknown, fallback: unknown, label: string): string {
  return positiveNumeric12Scale3(value === undefined || value === null || value === '' ? fallback : value, label)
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


/** Called after backup restoration before any calculation or commit. */
export async function assertProductCatalogIntegrity(pool: Queryable): Promise<void> {
  const collision = await pool.query(
    `select pending.id from pending_product_specifications pending
     join products ready on ready.id = pending.id or ready.product_code = pending.product_code
     where pending.lifecycle = 'pending' limit 1`,
  )
  if (collision.rows[0]) badRequest('备份中的正式产品与待配置规格 ID 或编码冲突，无法安全恢复')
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
      await client.query(`delete from folio_source_bindings where source_table = 'products' and source_id = $1`, [id]).catch(() => undefined)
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
    await client.query(`delete from folio_source_bindings where source_table = 'products' and source_id = $1`, [id]).catch(() => undefined)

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
