import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertProductWeightConfigured } from '../shared/productPackaging.js'
import { enrichProductsWithCoreFolio } from './coreFolioCatalog.js'
import { assertProductActive } from './masterDataShared.js'

export type PlanningProductSettingItem = {
  productId: string
  productCode: string
  productName: string
  productFamily: string
  specification: string
  enabled: boolean
  sortOrder: number | null
}

export type PlanningProductScope = {
  configured: boolean
  enabledIds: string[]
  enabledSet: Set<string>
  orderByProductId: Map<string, number>
}

export async function getPlanningProductScope(pool: Queryable): Promise<PlanningProductScope> {
  let rows: Array<{ product_id: string; sort_order: number }> = []
  try {
    const result = await pool.query<{ product_id: string; sort_order: number }>(
      `select s.product_id, s.sort_order
       from planning_product_settings s
       join products p on p.id = s.product_id
       where p.status = 'active' and p.box_weight_kg is not null
       order by s.sort_order asc, p.product_code asc, s.product_id asc`,
    )
    rows = result.rows
  } catch (error) {
    const code = (error as { code?: string })?.code
    const message = error instanceof Error ? error.message : String(error)
    if (code === '42P01' || message.includes('planning_product_settings')) {
      return {
        configured: false,
        enabledIds: [],
        enabledSet: new Set<string>(),
        orderByProductId: new Map<string, number>(),
      }
    }
    throw error
  }
  if (rows.length === 0) {
    return {
      configured: false,
      enabledIds: [],
      enabledSet: new Set<string>(),
      orderByProductId: new Map<string, number>(),
    }
  }
  const enabledIds = rows.map((row) => row.product_id)
  const orderByProductId = new Map<string, number>()
  rows.forEach((row, index) => {
    orderByProductId.set(row.product_id, index)
  })
  return {
    configured: true,
    enabledIds,
    enabledSet: new Set(enabledIds),
    orderByProductId,
  }
}

export function sortAndFilterPlanningProducts<T extends { id: string; product_code?: string }>(
  products: T[],
  scope: PlanningProductScope,
): T[] {
  if (!scope.configured) return products
  return products
    .filter((product) => scope.enabledSet.has(product.id))
    .sort((left, right) => {
      const orderLeft = scope.orderByProductId.get(left.id) ?? Number.MAX_SAFE_INTEGER
      const orderRight = scope.orderByProductId.get(right.id) ?? Number.MAX_SAFE_INTEGER
      if (orderLeft !== orderRight) return orderLeft - orderRight
      return (left.product_code ?? left.id).localeCompare(right.product_code ?? right.id, 'en')
    })
}

export async function listPlanningProducts(pool: Queryable): Promise<{
  configured: boolean
  items: PlanningProductSettingItem[]
}> {
  const [rawProducts, scope] = await Promise.all([
    pool.query<{
      id: string
      product_code: string
      product_name: string
      product_family: string
      specification: string
    }>(
      `select id, product_code, product_name, product_family, specification
       from products
       where status = 'active' and box_weight_kg is not null
       order by product_code asc, id asc`,
    ),
    getPlanningProductScope(pool),
  ])
  const enriched = await enrichProductsWithCoreFolio(
    pool,
    rawProducts.rows as unknown as Record<string, unknown>[],
  ) as unknown as typeof rawProducts.rows

  const items: PlanningProductSettingItem[] = enriched.map((product) => {
    const enabled = scope.configured ? scope.enabledSet.has(product.id) : true
    const sortOrder = scope.configured ? (scope.orderByProductId.get(product.id) ?? null) : null
    return {
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      productFamily: product.product_family,
      specification: product.specification,
      enabled,
      sortOrder,
    }
  })

  items.sort((left, right) => {
    if (left.enabled !== right.enabled) return left.enabled ? -1 : 1
    if (left.enabled && right.enabled) {
      const orderLeft = left.sortOrder ?? Number.MAX_SAFE_INTEGER
      const orderRight = right.sortOrder ?? Number.MAX_SAFE_INTEGER
      if (orderLeft !== orderRight) return orderLeft - orderRight
    }
    return left.productCode.localeCompare(right.productCode, 'en')
  })

  return { configured: scope.configured, items }
}

export async function savePlanningProducts(
  client: Queryable,
  actorId: string | undefined,
  input: unknown,
): Promise<{ configured: boolean; items: PlanningProductSettingItem[] }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    badRequest('参与计划产品配置格式不正确')
  }
  const rawIds = (input as { productIds?: unknown }).productIds
  if (!Array.isArray(rawIds)) {
    badRequest('请提供参与计划的产品列表')
  }
  const productIds = rawIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
  if (productIds.length !== rawIds.length || new Set(productIds).size !== productIds.length) {
    badRequest('产品列表中存在空项或重复产品')
  }
  if (productIds.length === 0) {
    badRequest('请至少勾选一个参与计划的产品')
  }

  for (const productId of [...productIds].sort()) {
    const res = await client.query<{ id: string; box_weight_kg: unknown; status: string }>(
      "select id, box_weight_kg, status from products where id = $1 and status = 'active' for share",
      [productId],
    )
    const row = res.rows[0]
    if (!row) badRequest('所选产品不存在或已停用')
    assertProductWeightConfigured(row)
    await assertProductActive(client, productId)
  }

  await client.query('delete from planning_product_settings')
  for (let index = 0; index < productIds.length; index += 1) {
    await client.query(
      `insert into planning_product_settings (product_id, sort_order, updated_by, updated_at)
       values ($1, $2, $3, now())`,
      [productIds[index], index, actorId ?? null],
    )
  }

  await logOperation(client, {
    userId: actorId,
    actionType: 'planning_products_update',
    objectType: 'product',
    objectId: 'planning_products',
    newValue: { productIds },
  })

  return listPlanningProducts(client)
}

export async function enrichProductsWithPlanningMeta(
  pool: Queryable,
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const scope = await getPlanningProductScope(pool)
  return rows.map((row) => {
    const id = String(row.id ?? '')
    const ready = row.storage_state !== 'pending' && row.status === 'active'
    const enabled = ready ? (scope.configured ? scope.enabledSet.has(id) : true) : false
    const sortOrder = ready && scope.configured ? (scope.orderByProductId.get(id) ?? null) : null
    return {
      ...row,
      planning_enabled: enabled,
      planning_sort_order: sortOrder,
    }
  })
}
