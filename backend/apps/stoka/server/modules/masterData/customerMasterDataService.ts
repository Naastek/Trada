import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { cleanStringList, type AcceptedProductConfig } from './acceptedProductSequence.js'
import { assertNoBlockingBinding } from './folioExistingBinding.js'
import { assertProductActive, purgeLegacySoftDeletedOperationalRows, rejectRetiredSubstitutionFields, withTransaction } from './masterDataShared.js'

function rejectCustomerSupplyStatus(value: unknown): void {
  if (value !== undefined && String(value) !== 'active') {
    badRequest('客户供应产品只表示当前供应，不支持停用状态；请删除供应关系')
  }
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

export async function assertCustomerProductBinding(
  pool: Queryable,
  customerId: string,
  productId: string,
): Promise<void> {
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['customers', customerId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该客户已在 Folio 归档，不能用于新业务')
  await assertNoBlockingBinding(pool, 'customers', customerId, '该客户正在登记 Folio 资料，完成前不能用于业务')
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
