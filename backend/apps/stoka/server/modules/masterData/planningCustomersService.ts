import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { enrichCustomersWithCoreFolio } from './coreFolioCatalog.js'

export type PlanningCustomerSettingItem = {
  customerId: string
  customerCode: string
  customerName: string
  enabled: boolean
  sortOrder: number | null
}

export type PlanningCustomerScope = {
  configured: boolean
  enabledIds: string[]
  enabledSet: Set<string>
  orderByCustomerId: Map<string, number>
}

export async function getPlanningCustomerScope(pool: Queryable): Promise<PlanningCustomerScope> {
  let rows: Array<{ customer_id: string; sort_order: number }> = []
  try {
    const result = await pool.query<{ customer_id: string; sort_order: number }>(
      `select s.customer_id, s.sort_order
       from planning_customer_settings s
       join customers c on c.id = s.customer_id
       order by s.sort_order asc, c.customer_code asc, s.customer_id asc`,
    )
    rows = result.rows
  } catch (error) {
    const code = (error as { code?: string })?.code
    const message = error instanceof Error ? error.message : String(error)
    if (code === '42P01' || message.includes('planning_customer_settings')) {
      return {
        configured: false,
        enabledIds: [],
        enabledSet: new Set<string>(),
        orderByCustomerId: new Map<string, number>(),
      }
    }
    throw error
  }
  if (rows.length === 0) {
    return {
      configured: false,
      enabledIds: [],
      enabledSet: new Set<string>(),
      orderByCustomerId: new Map<string, number>(),
    }
  }
  const enabledIds = rows.map((row) => row.customer_id)
  const orderByCustomerId = new Map<string, number>()
  rows.forEach((row, index) => {
    orderByCustomerId.set(row.customer_id, index)
  })
  return {
    configured: true,
    enabledIds,
    enabledSet: new Set(enabledIds),
    orderByCustomerId,
  }
}

export function sortAndFilterPlanningCustomers<T extends { id: string; customer_code?: string }>(
  customers: T[],
  scope: PlanningCustomerScope,
): T[] {
  if (!scope.configured) return customers
  return customers
    .filter((customer) => scope.enabledSet.has(customer.id))
    .sort((left, right) => {
      const orderLeft = scope.orderByCustomerId.get(left.id) ?? Number.MAX_SAFE_INTEGER
      const orderRight = scope.orderByCustomerId.get(right.id) ?? Number.MAX_SAFE_INTEGER
      if (orderLeft !== orderRight) return orderLeft - orderRight
      return (left.customer_code ?? left.id).localeCompare(right.customer_code ?? right.id, 'en')
    })
}

export async function listPlanningCustomers(pool: Queryable): Promise<{
  configured: boolean
  items: PlanningCustomerSettingItem[]
}> {
  const [rawCustomers, scope] = await Promise.all([
    pool.query<{
      id: string
      customer_code: string
      customer_name: string
    }>(
      `select id, customer_code, customer_name
       from customers
       order by customer_code asc, id asc`,
    ),
    getPlanningCustomerScope(pool),
  ])
  const enriched = await enrichCustomersWithCoreFolio(
    pool,
    rawCustomers.rows as unknown as Record<string, unknown>[],
  ) as unknown as typeof rawCustomers.rows

  const items: PlanningCustomerSettingItem[] = enriched.map((customer) => {
    const enabled = scope.configured ? scope.enabledSet.has(customer.id) : true
    const sortOrder = scope.configured ? (scope.orderByCustomerId.get(customer.id) ?? null) : null
    return {
      customerId: customer.id,
      customerCode: customer.customer_code,
      customerName: customer.customer_name,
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
    return left.customerCode.localeCompare(right.customerCode, 'en')
  })

  return { configured: scope.configured, items }
}

export async function savePlanningCustomers(
  client: Queryable,
  actorId: string | undefined,
  input: unknown,
): Promise<{ configured: boolean; items: PlanningCustomerSettingItem[] }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    badRequest('参与计划客户配置格式不正确')
  }
  const rawIds = (input as { customerIds?: unknown }).customerIds
  if (!Array.isArray(rawIds)) {
    badRequest('请提供参与计划的客户列表')
  }
  const customerIds = rawIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
  if (customerIds.length !== rawIds.length || new Set(customerIds).size !== customerIds.length) {
    badRequest('客户列表中存在空项或重复客户')
  }
  if (customerIds.length === 0) {
    badRequest('请至少勾选一个参与计划的客户')
  }

  for (const customerId of [...customerIds].sort()) {
    const res = await client.query<{ id: string }>(
      'select id from customers where id = $1 for share',
      [customerId],
    )
    if (!res.rows[0]) badRequest('所选客户不存在')
  }

  await client.query('delete from planning_customer_settings')
  for (let index = 0; index < customerIds.length; index += 1) {
    await client.query(
      `insert into planning_customer_settings (customer_id, sort_order, updated_by, updated_at)
       values ($1, $2, $3, now())`,
      [customerIds[index], index, actorId ?? null],
    )
  }

  await logOperation(client, {
    userId: actorId,
    actionType: 'planning_customers_update',
    objectType: 'customer',
    objectId: 'planning_customers',
    newValue: { customerIds },
  })

  return listPlanningCustomers(client)
}

export async function enrichCustomersWithPlanningMeta(
  pool: Queryable,
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const scope = await getPlanningCustomerScope(pool)
  return rows.map((row) => {
    const id = String(row.id ?? '')
    const enabled = scope.configured ? scope.enabledSet.has(id) : true
    const sortOrder = scope.configured ? (scope.orderByCustomerId.get(id) ?? null) : null
    return {
      ...row,
      planning_enabled: enabled,
      planning_sort_order: sortOrder,
    }
  })
}
