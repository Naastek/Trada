import { badRequest, notFound } from '../../shared/errors'
import { createId } from '../../shared/ids'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { logOperation } from '../operationLog/operationLogService'
import { getParameterNumber } from '../parameters/parameterService'

const ownedWarehouseType = '星双耀港口大仓'
const internalUnpartitionedRegion = '未分区'

function warehouseNameFromPort(portName: unknown): string {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return '未设置仓'
  return port.endsWith('仓') ? port : `${port}仓`
}

function nullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    badRequest('数字字段格式不正确')
  }
  return parsed
}

function positiveNumber(value: unknown, fallback: number): number {
  const parsed = nullableNumber(value)
  if (parsed === null) return fallback
  if (parsed <= 0) {
    badRequest('重量必须大于 0')
  }
  return parsed
}

function nonNegativeNumber(value: unknown, fallback = 0): number {
  const parsed = nullableNumber(value)
  if (parsed === null) return fallback
  if (parsed < 0) {
    badRequest('数字字段不能小于 0')
  }
  return parsed
}

function integerNumber(value: unknown, fallback: number, label: string, min: number): number {
  const parsed = Number(value ?? fallback)
  if (!Number.isInteger(parsed) || parsed < min) {
    badRequest(`${label}必须是${min > 0 ? '正整数' : '非负整数'}`)
  }
  return parsed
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

function routeRoleValue(value: unknown): 'default' {
  const routeRole = String(value ?? 'default')
  if (routeRole !== 'default') {
    badRequest('每个客户 DC 只能绑定一个服务大仓')
  }
  return routeRole
}

function conversionRateFromWeight(boxWeightKg: number): string {
  return (1000 / boxWeightKg).toFixed(3)
}

function productSpecFromWeight(boxWeightKg: number): string {
  return `${boxWeightKg.toFixed(3).replace(/\.?0+$/, '')}kg/箱`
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

async function purgeLegacySoftDeletedOperationalRows(pool: Queryable): Promise<void> {
  await pool.query(
    `delete from allocations
     where demand_id in (
       select id from demand_plans where status in ('cancelled', 'deleted')
     )`,
  )
  await pool.query(
    `delete from shortages
     where demand_id in (
       select id from demand_plans where status in ('cancelled', 'deleted')
     )`,
  )
  await pool.query(
    `delete from allocations
     where source_type = 'shipment'
       and source_id in (
         select id from shipments where status in ('cancelled', 'deleted')
       )`,
  )
  await pool.query("delete from demand_plans where status in ('cancelled', 'deleted')")
  await pool.query("delete from shipments where status in ('cancelled', 'deleted')")
}

export async function assertCustomerOwnsDc(pool: Queryable, customerId: string, dcId: string): Promise<void> {
  const result = await pool.query(
    `select 1
     from customer_dcs dc
     join customers c on c.id = dc.customer_id
     where dc.id = $1 and dc.customer_id = $2 and dc.status = 'active'`,
    [dcId, customerId],
  )
  if (result.rowCount === 0) {
    badRequest('客户 DC 归属不匹配')
  }
}

export async function assertProductActive(pool: Queryable, productId: string): Promise<void> {
  const result = await pool.query("select 1 from products where id = $1 and status = 'active'", [productId])
  if (result.rowCount === 0) {
    badRequest('产品已停用')
  }
}

export async function assertWarehouseActive(pool: Queryable, warehouseId: string): Promise<void> {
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

export async function createProduct(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('SKU'))
  const fallbackRate = Number(input.boxConversionRate ?? 100)
  const boxWeightKg = positiveNumber(input.boxWeightKg, fallbackRate > 0 ? 1000 / fallbackRate : 10)
  const payload = {
    id,
    productCode: String(input.productCode || id),
    productName: String(input.productName),
    productFamily: String(input.productFamily ?? '默认系列'),
    specification: String(input.specification ?? productSpecFromWeight(boxWeightKg)),
    boxWeightKg: boxWeightKg.toFixed(3),
    boxConversionRate: conversionRateFromWeight(boxWeightKg),
    shelfLifeDays: nullableNumber(input.shelfLifeDays),
    minProductionQty: nullableNumber(input.minProductionQty),
    status: statusValue(input.status),
  }
  await pool.query(
    `insert into products
      (id, product_code, product_name, product_family, specification, box_weight_kg,
       box_conversion_rate, shelf_life_days, min_production_qty, is_substitutable, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $10)`,
    [
      payload.id,
      payload.productCode,
      payload.productName,
      payload.productFamily,
      payload.specification,
      payload.boxWeightKg,
      payload.boxConversionRate,
      payload.shelfLifeDays,
      payload.minProductionQty,
      payload.status,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'product', objectId: id, newValue: payload })
  return payload
}

export async function updateProduct(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | number | null>>('select * from products where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('产品不存在')

  const fallbackWeight = Number(oldValue.box_weight_kg ?? 10)
  const boxWeightKg = positiveNumber(input.boxWeightKg, fallbackWeight)
  const payload = {
    id,
    productCode: String(input.productCode ?? oldValue.product_code),
    productName: String(input.productName ?? oldValue.product_name),
    productFamily: String(input.productFamily ?? oldValue.product_family),
    specification: String(input.specification ?? oldValue.specification ?? productSpecFromWeight(boxWeightKg)),
    boxWeightKg: boxWeightKg.toFixed(3),
    boxConversionRate: conversionRateFromWeight(boxWeightKg),
    shelfLifeDays:
      input.shelfLifeDays === undefined ? oldValue.shelf_life_days : nullableNumber(input.shelfLifeDays),
    minProductionQty:
      input.minProductionQty === undefined ? oldValue.min_production_qty : nullableNumber(input.minProductionQty),
    status: statusValue(input.status, String(oldValue.status)),
  }
  await pool.query(
    `update products
     set product_code = $2,
         product_name = $3,
         product_family = $4,
         specification = $5,
         box_weight_kg = $6,
         box_conversion_rate = $7,
         shelf_life_days = $8,
         min_production_qty = $9,
         status = $10,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.productCode,
      payload.productName,
      payload.productFamily,
      payload.specification,
      payload.boxWeightKg,
      payload.boxConversionRate,
      payload.shelfLifeDays,
      payload.minProductionQty,
      payload.status,
    ],
  )
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'product',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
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
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from products where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('产品不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
      historical_sales_count: number
      inventory_count: number
      shipment_count: number
    }>(
      `select
         (select count(*)::int from customer_plans where product_id = $1 and status not in ('cancelled', 'deleted')) as customer_plan_count,
         (select count(*)::int from actual_pickups where product_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from historical_sales where product_id = $1) as historical_sales_count,
         (select count(*)::int from inventories where product_id = $1) as inventory_count,
         (select count(*)::int from shipments where product_id = $1 and status not in ('cancelled', 'deleted')) as shipment_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['实际提货', counts.actual_pickup_count],
      ['历史销量', counts.historical_sales_count],
      ['库存', counts.inventory_count],
      ['未来供应', counts.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`产品已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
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
  const id = String(input.id || createId('CUST'))
  const payload = {
    id,
    customerCode: String(input.customerCode || id),
    customerName: String(input.customerName),
    demandMode: String(input.demandMode ?? 'estimated_precise'),
    defaultForecastMethod: input.defaultForecastMethod ? String(input.defaultForecastMethod) : null,
  }
  await pool.query(
    `insert into customers (id, customer_code, customer_name, demand_mode, default_forecast_method)
     values ($1, $2, $3, $4, $5)`,
    [
      payload.id,
      payload.customerCode,
      payload.customerName,
      payload.demandMode,
      payload.defaultForecastMethod,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'customer', objectId: id, newValue: payload })
  return payload
}

export async function updateCustomer(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | null>>('select * from customers where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('客户不存在')
  const payload = {
    id,
    customerCode: String(input.customerCode ?? oldValue.customer_code),
    customerName: String(input.customerName ?? oldValue.customer_name),
    demandMode: String(input.demandMode ?? oldValue.demand_mode),
    defaultForecastMethod:
      input.defaultForecastMethod === undefined
        ? oldValue.default_forecast_method
        : input.defaultForecastMethod
          ? String(input.defaultForecastMethod)
          : null,
  }
  await pool.query(
    `update customers
     set customer_code = $2,
         customer_name = $3,
         demand_mode = $4,
         default_forecast_method = $5,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerCode,
      payload.customerName,
      payload.demandMode,
      payload.defaultForecastMethod,
    ],
  )
  await logOperation(pool, {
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
      historical_sales_count: number
    }>(
      `select
         (select count(*)::int from customer_plans where customer_id = $1 and status not in ('cancelled', 'deleted')) as customer_plan_count,
         (select count(*)::int from actual_pickups where customer_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from historical_sales where customer_id = $1) as historical_sales_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['实际提货', counts.actual_pickup_count],
      ['历史销量', counts.historical_sales_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`客户已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      alerts: (await client.query('delete from alerts where customer_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where customer_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where customer_id = $1', [id])).rowCount ?? 0,
      routes: (await client.query('delete from customer_dc_warehouse_routes where customer_id = $1', [id])).rowCount ?? 0,
      dcs: (await client.query('delete from customer_dcs where customer_id = $1', [id])).rowCount ?? 0,
      bindings: (await client.query('delete from product_customer_bindings where customer_id = $1', [id])).rowCount ?? 0,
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
  const portName = String(input.portName ?? input.warehouseName ?? '未设置')
  const payload = {
    id,
    warehouseCode: String(input.warehouseCode || id),
    warehouseName: warehouseNameFromPort(portName),
    portName,
    region: String(input.region ?? internalUnpartitionedRegion),
    warehouseType: ownedWarehouseType,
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
) {
  const current = await pool.query<Record<string, string>>('select * from warehouses where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('仓库不存在')
  const portName = String(input.portName ?? oldValue.port_name)
  const payload = {
    id,
    warehouseCode: String(input.warehouseCode ?? oldValue.warehouse_code),
    warehouseName: warehouseNameFromPort(portName),
    portName,
    region: String(input.region ?? oldValue.region ?? internalUnpartitionedRegion),
    warehouseType: ownedWarehouseType,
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
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'warehouse',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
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
         (select count(*)::int from shipments where target_warehouse_id = $1 and status not in ('cancelled', 'deleted')) as shipment_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['实际提货', counts.actual_pickup_count],
      ['库存', counts.inventory_count],
      ['未来供应', counts.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`仓库已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      allocations: (await client.query('delete from allocations where source_warehouse_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where affected_warehouse_id = $1', [id])).rowCount ?? 0,
      routes: (await client.query('delete from customer_dc_warehouse_routes where warehouse_id = $1', [id])).rowCount ?? 0,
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
  statusInput: unknown = 'active',
) {
  const id = `PCB-${productId}-${customerId}`
  rejectCustomerSupplyStatus(statusInput)
  await assertProductActive(pool, productId)
  const customer = await pool.query('select 1 from customers where id = $1', [customerId])
  if (customer.rowCount === 0) {
    badRequest('客户不存在')
  }
  const existing = await pool.query('select 1 from product_customer_bindings where product_id = $1 and customer_id = $2', [
    productId,
    customerId,
  ])
  if (existing.rowCount && existing.rowCount > 0) {
    badRequest('该客户已在供应此产品')
  }
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ($1, $2, $3)`,
    [id, productId, customerId],
  )
  await logOperation(pool, {
    userId,
    actionType: 'bind',
    objectType: 'product_customer_binding',
    objectId: id,
    newValue: { productId, customerId },
  })
  return { id, productId, customerId }
}

export async function updateProductCustomerBinding(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string>>('select * from product_customer_bindings where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('供应关系不存在')
  if (
    (input.productId !== undefined && String(input.productId) !== oldValue.product_id) ||
    (input.customerId !== undefined && String(input.customerId) !== oldValue.customer_id)
  ) {
    badRequest('已有供应关系不允许直接修改客户或产品，请新增供应关系并删除旧关系')
  }
  if (input.status !== undefined) {
    badRequest('客户供应产品不支持启停状态；请删除供应关系')
  }
  const payload = {
    id,
    productId: String(oldValue.product_id),
    customerId: String(oldValue.customer_id),
  }
  void userId
  return payload
}

export async function deleteProductCustomerBinding(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from product_customer_bindings where id = $1', [
    id,
  ])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('供应关系不存在')
  await pool.query('delete from product_customer_bindings where id = $1', [id])
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'product_customer_binding',
    objectId: id,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}

export async function createCustomerDc(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('DC'))
  const defaultSafetyStockRatio = await getParameterNumber(pool, 'safety_stock_ratio', 0)
  const safetyStockRatio = nonNegativeNumber(input.safetyStockRatio, defaultSafetyStockRatio)
  const demandSplitRatio = nonNegativeNumber(input.demandSplitRatio, 0)
  const payload = {
    id,
    customerId: String(input.customerId),
    dcCode: String(input.dcCode || id),
    dcName: String(input.dcName),
    region: String(input.region ?? internalUnpartitionedRegion),
    safetyStockRatio: safetyStockRatio.toFixed(2),
    demandSplitRatio: demandSplitRatio.toFixed(2),
    status: statusValue(input.status),
  }
  await pool.query(
    `insert into customer_dcs (id, customer_id, dc_code, dc_name, region, safety_stock_ratio, demand_split_ratio, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      payload.id,
      payload.customerId,
      payload.dcCode,
      payload.dcName,
      payload.region,
      payload.safetyStockRatio,
      payload.demandSplitRatio,
      payload.status,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'customer_dc', objectId: id, newValue: payload })
  return payload
}

export async function updateCustomerDc(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string>>('select * from customer_dcs where id = $1', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('客户 DC 不存在')
  const fallbackRatio = Number(oldValue.safety_stock_ratio ?? 0)
  const safetyStockRatio = nonNegativeNumber(input.safetyStockRatio, fallbackRatio)
  const fallbackDemandSplitRatio = Number(oldValue.demand_split_ratio ?? 0)
  const demandSplitRatio = nonNegativeNumber(input.demandSplitRatio, fallbackDemandSplitRatio)
  const payload = {
    id,
    customerId: String(input.customerId ?? oldValue.customer_id),
    dcCode: String(input.dcCode ?? oldValue.dc_code),
    dcName: String(input.dcName ?? oldValue.dc_name),
    region: String(input.region ?? oldValue.region ?? internalUnpartitionedRegion),
    safetyStockRatio: safetyStockRatio.toFixed(2),
    demandSplitRatio: demandSplitRatio.toFixed(2),
    status: statusValue(input.status, String(oldValue.status)),
  }
  await pool.query(
    `update customer_dcs
     set customer_id = $2,
         dc_code = $3,
         dc_name = $4,
         region = $5,
         safety_stock_ratio = $6,
         demand_split_ratio = $7,
         status = $8,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerId,
      payload.dcCode,
      payload.dcName,
      payload.region,
      payload.safetyStockRatio,
      payload.demandSplitRatio,
      payload.status,
    ],
  )
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'customer_dc',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}

export async function deleteCustomerDc(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from customer_dcs where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('客户 DC 不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
      historical_sales_count: number
    }>(
      `select
         (select count(*)::int from customer_plan_splits where dc_id = $1) as customer_plan_count,
         (select count(*)::int from actual_pickups where dc_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from historical_sales where dc_id = $1) as historical_sales_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['实际提货', counts.actual_pickup_count],
      ['历史销量', counts.historical_sales_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`客户 DC 已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      alerts: (await client.query('delete from alerts where dc_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where dc_id = $1 or target_dc_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where dc_id = $1', [id])).rowCount ?? 0,
      routes: (await client.query('delete from customer_dc_warehouse_routes where dc_id = $1', [id])).rowCount ?? 0,
      dcs: (await client.query('delete from customer_dcs where id = $1', [id])).rowCount ?? 0,
    }

    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'customer_dc',
      objectId: id,
      newValue: { id, deleted: true, removed },
    })
    return { id, deleted: true, removed }
  })
}

async function deactivateOtherActiveDefaultRoutes(pool: Queryable, route: {
  id: string
  customerId: string
  dcId: string
  routeRole: string
  status: string
}) {
  if (route.status !== 'active') return
  await pool.query(
    `update customer_dc_warehouse_routes
     set status = 'inactive',
         updated_at = now()
     where customer_id = $1
       and dc_id = $2
       and status = 'active'
       and id <> $3`,
    [route.customerId, route.dcId, route.id],
  )
}

export async function resolveActiveWarehouseRoute(pool: Queryable, customerId: string, dcId: string) {
  const result = await pool.query<{ id: string; warehouse_id: string; transport_days: number }>(
    `select id, warehouse_id, transport_days
     from customer_dc_warehouse_routes
     where customer_id = $1
       and dc_id = $2
       and status = 'active'
     order by updated_at desc, id
     limit 2`,
    [customerId, dcId],
  )
  if (result.rows.length === 0) {
    badRequest('该客户 DC 未绑定服务大仓')
  }
  if (result.rows.length > 1) {
    badRequest('该客户 DC 存在多个服务大仓，请先保留一个有效映射')
  }
  const row = result.rows[0]
  return {
    routeId: row.id,
    warehouseId: row.warehouse_id,
    transportDays: Number(row.transport_days ?? 0),
  }
}

export async function createCustomerDcWarehouseRoute(
  pool: Queryable,
  userId: string | undefined,
  input: Record<string, unknown>,
) {
  return withTransaction(pool, async (client) => {
    const customerId = String(input.customerId)
    const dcId = String(input.dcId)
    const routeRole = routeRoleValue(input.routeRole)
    await assertCustomerOwnsDc(client, customerId, dcId)
    await assertWarehouseActive(client, String(input.warehouseId))
    const id = String(input.id || createId('ROUTE'))
    const payload = {
      id,
      customerId,
      dcId,
      warehouseId: String(input.warehouseId),
      routeRole,
      priority: 1,
      transportDays: integerNumber(input.transportDays, 0, '运输天数', 0),
      status: statusValue(input.status),
    }
    await client.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (customer_id, dc_id, warehouse_id) do update
       set route_role = 'default',
           priority = 1,
           transport_days = excluded.transport_days,
           status = excluded.status,
           updated_at = now()`,
      [
        payload.id,
        payload.customerId,
        payload.dcId,
        payload.warehouseId,
        payload.routeRole,
        payload.priority,
        payload.transportDays,
        payload.status,
      ],
    )
    const saved = await client.query<{ id: string }>(
      `select id from customer_dc_warehouse_routes
       where customer_id = $1 and dc_id = $2 and warehouse_id = $3
       limit 1`,
      [payload.customerId, payload.dcId, payload.warehouseId],
    )
    payload.id = saved.rows[0]?.id ?? payload.id
    await deactivateOtherActiveDefaultRoutes(client, payload)
    await logOperation(client, {
      userId,
      actionType: 'create',
      objectType: 'customer_dc_warehouse_route',
      objectId: payload.id,
      newValue: payload,
    })
    return payload
  })
}

export async function deleteCustomerDcWarehouseRoute(pool: Queryable, userId: string | undefined, id: string) {
  const current = await pool.query<Record<string, unknown>>('select * from customer_dc_warehouse_routes where id = $1', [
    id,
  ])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('客户 DC 仓库映射不存在')
  await pool.query('delete from customer_dc_warehouse_routes where id = $1', [id])
  await logOperation(pool, {
    userId,
    actionType: 'delete',
    objectType: 'customer_dc_warehouse_route',
    objectId: id,
    newValue: { id, deleted: true },
  })
  return { id, deleted: true }
}

export async function updateCustomerDcWarehouseRoute(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
) {
  const current = await pool.query<Record<string, string | number>>(
    'select * from customer_dc_warehouse_routes where id = $1',
    [id],
  )
  const oldValue = current.rows[0]
  if (!oldValue) notFound('客户 DC 仓库映射不存在')
  const customerId = String(input.customerId ?? oldValue.customer_id)
  const dcId = String(input.dcId ?? oldValue.dc_id)
  const routeRole = routeRoleValue(input.routeRole ?? oldValue.route_role)
  await assertCustomerOwnsDc(pool, customerId, dcId)
  await assertWarehouseActive(pool, String(input.warehouseId ?? oldValue.warehouse_id))
  const payload = {
    id,
    customerId,
    dcId,
    warehouseId: String(input.warehouseId ?? oldValue.warehouse_id),
    routeRole,
    priority: 1,
    transportDays: integerNumber(input.transportDays ?? oldValue.transport_days, 0, '运输天数', 0),
    status: statusValue(input.status, String(oldValue.status)),
  }
  const duplicate = await pool.query<Record<string, string>>(
    `select id
     from customer_dc_warehouse_routes
     where customer_id = $1
       and dc_id = $2
       and warehouse_id = $3
       and id <> $4
     limit 1`,
    [payload.customerId, payload.dcId, payload.warehouseId, payload.id],
  )
  if (duplicate.rows[0]) {
    await pool.query(
      `update customer_dc_warehouse_routes
       set customer_id = $2,
           dc_id = $3,
           warehouse_id = $4,
           route_role = $5,
           priority = $6,
           transport_days = $7,
           status = $8,
           updated_at = now()
       where id = $1`,
      [
        duplicate.rows[0].id,
        payload.customerId,
        payload.dcId,
        payload.warehouseId,
        payload.routeRole,
        payload.priority,
        payload.transportDays,
        payload.status,
      ],
    )
    await pool.query("update customer_dc_warehouse_routes set status = 'inactive', updated_at = now() where id = $1", [
      payload.id,
    ])
    payload.id = duplicate.rows[0].id
  } else {
    await pool.query(
    `update customer_dc_warehouse_routes
     set customer_id = $2,
         dc_id = $3,
         warehouse_id = $4,
         route_role = $5,
         priority = $6,
         transport_days = $7,
         status = $8,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.customerId,
      payload.dcId,
      payload.warehouseId,
      payload.routeRole,
      payload.priority,
      payload.transportDays,
      payload.status,
    ],
    )
  }
  await deactivateOtherActiveDefaultRoutes(pool, payload)
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'customer_dc_warehouse_route',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}
