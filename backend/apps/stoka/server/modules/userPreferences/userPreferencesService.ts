import { badRequest, forbidden, notFound, unauthorized } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { CurrentUser, Queryable, TransactionCapable } from '../../shared/types.js'
import { assertCanAccessCustomer, getEffectivePermissionKeys } from '../auth/permissions.js'
import { PLAN_MODELS, parsePlanModel, type PlanModel } from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'

type PreferenceCustomerRow = {
  id: string
  customer_name: string
}

type UserPreferenceRow = {
  default_customer_id: string | null
  default_plan_model: PlanModel
}

type DefaultManagedCustomerRow = PreferenceCustomerRow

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

function normalizeCustomerIds(value: unknown) {
  if (!Array.isArray(value)) badRequest('customerIds 必须是数组')
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of value) {
    const id = String(item ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

async function assertUserExists(pool: Queryable, userId: string) {
  const result = await pool.query('select 1 from users where id = $1 and status = $2', [userId, 'active'])
  if (!result.rowCount) notFound('用户不存在或已停用')
}

async function assertCustomersExist(pool: Queryable, customerIds: string[]) {
  if (customerIds.length === 0) return
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ id: string }>(
    `select id from customers where id in (${placeholders})`,
    customerIds,
  )
  const found = new Set(result.rows.map((row) => row.id))
  const missing = customerIds.filter((id) => !found.has(id))
  if (missing.length) badRequest(`客户不存在：${missing.join(', ')}`)
}

export async function getUserCustomerPreferences(pool: Queryable, userId: string) {
  const [scope, preference, defaultManagedCustomers] = await Promise.all([
    pool.query<PreferenceCustomerRow>(
      `select c.id, c.customer_name
       from user_customer_scopes s
       join customers c on c.id = s.customer_id
       where s.user_id = $1
       order by c.customer_code`,
      [userId],
    ),
    pool.query<UserPreferenceRow>(
      `select default_customer_id, default_plan_model
       from user_preferences
      where user_id = $1`,
      [userId],
    ),
    pool.query<DefaultManagedCustomerRow>(
      `select c.id, c.customer_name
       from user_default_managed_customers d
       join customers c on c.id = d.customer_id
       where d.user_id = $1
       order by c.customer_code`,
      [userId],
    ),
  ])
  return {
    userId,
    customerScope: {
      restricted: scope.rows.length > 0,
      customerIds: scope.rows.map((row) => row.id),
      customers: scope.rows.map((row) => ({ customerId: row.id, customerName: row.customer_name })),
    },
    defaultCustomerId: preference.rows[0]?.default_customer_id ?? null,
    defaultPlanModel: parsePlanModel(preference.rows[0]?.default_plan_model),
    defaultManagedCustomerIds: defaultManagedCustomers.rows.map((row) => row.id),
    defaultManagedCustomers: defaultManagedCustomers.rows.map((row) => ({
      customerId: row.id,
      customerName: row.customer_name,
    })),
  }
}

export async function replaceUserCustomerScope(
  pool: Queryable,
  actor: CurrentUser | undefined,
  targetUserId: string,
  customerIdsInput: unknown,
) {
  if (!actor) unauthorized()
  const effective = await getEffectivePermissionKeys(pool, actor)
  if (!effective.includes('system.customer_scope.manage')) forbidden()
  const customerIds = normalizeCustomerIds(customerIdsInput)
  return withTransaction(pool, async (client) => {
    await assertUserExists(client, targetUserId)
    await assertCustomersExist(client, customerIds)
    const oldValue = await getUserCustomerPreferences(client, targetUserId)
    await client.query('delete from user_customer_scopes where user_id = $1', [targetUserId])
    for (const customerId of customerIds) {
      await client.query(
        `insert into user_customer_scopes (id, user_id, customer_id)
         values ($1, $2, $3)
         on conflict (user_id, customer_id) do nothing`,
        [createId('UCS'), targetUserId, customerId],
      )
    }
    const currentDefault = oldValue.defaultCustomerId
    if (currentDefault && customerIds.length > 0 && !customerIds.includes(currentDefault)) {
      await client.query(
        `update user_preferences
         set default_customer_id = null,
             updated_at = now()
         where user_id = $1`,
        [targetUserId],
      )
    }
    const newValue = await getUserCustomerPreferences(client, targetUserId)
    await logOperation(client, {
      userId: actor.id,
      actionType: 'replace_customer_scope',
      objectType: 'user_customer_scope',
      objectId: targetUserId,
      oldValue,
      newValue,
    })
    return newValue
  })
}

export async function setDefaultCustomer(
  pool: Queryable,
  actor: CurrentUser | undefined,
  customerIdInput: unknown,
) {
  if (!actor) unauthorized()
  const customerId = String(customerIdInput ?? '').trim()
  if (!customerId) badRequest('请选择默认客户')
  await assertCustomersExist(pool, [customerId])
  await assertCanAccessCustomer(pool, actor, customerId)
  return withTransaction(pool, async (client) => {
    const oldValue = await getUserCustomerPreferences(client, actor.id)
    await client.query(
      `insert into user_preferences (user_id, default_customer_id)
       values ($1, $2)
       on conflict (user_id) do update set
         default_customer_id = excluded.default_customer_id,
         updated_at = now()`,
      [actor.id, customerId],
    )
    const newValue = await getUserCustomerPreferences(client, actor.id)
    await logOperation(client, {
      userId: actor.id,
      actionType: 'set_default_customer',
      objectType: 'user_preferences',
      objectId: actor.id,
      oldValue,
      newValue,
    })
    return newValue
  })
}

export async function setDefaultManagedCustomers(
  pool: Queryable,
  actor: CurrentUser | undefined,
  customerIdsInput: unknown,
) {
  if (!actor) unauthorized()
  const customerIds = normalizeCustomerIds(customerIdsInput)
  return withTransaction(pool, async (client) => {
    await assertCustomersExist(client, customerIds)
    for (const customerId of customerIds) {
      await assertCanAccessCustomer(client, actor, customerId)
    }
    const oldValue = await getUserCustomerPreferences(client, actor.id)
    await client.query('delete from user_default_managed_customers where user_id = $1', [actor.id])
    for (const customerId of customerIds) {
      await client.query(
        `insert into user_default_managed_customers (id, user_id, customer_id)
         values ($1, $2, $3)
         on conflict (user_id, customer_id) do nothing`,
        [createId('UDMC'), actor.id, customerId],
      )
    }
    const newValue = await getUserCustomerPreferences(client, actor.id)
    await logOperation(client, {
      userId: actor.id,
      actionType: 'set_default_managed_customers',
      objectType: 'user_default_managed_customers',
      objectId: actor.id,
      oldValue,
      newValue,
    })
    return newValue
  })
}

export async function setDefaultPlanModel(
  pool: Queryable,
  actor: CurrentUser | undefined,
  planModelInput: unknown,
) {
  if (!actor) unauthorized()
  if (!PLAN_MODELS.includes(planModelInput as PlanModel)) badRequest('计划口径不支持')
  const planModel = planModelInput as PlanModel
  return withTransaction(pool, async (client) => {
    const oldValue = await getUserCustomerPreferences(client, actor.id)
    await client.query(
      `insert into user_preferences (user_id, default_plan_model)
       values ($1, $2)
       on conflict (user_id) do update set
         default_plan_model = excluded.default_plan_model,
         updated_at = now()`,
      [actor.id, planModel],
    )
    const newValue = await getUserCustomerPreferences(client, actor.id)
    await logOperation(client, {
      userId: actor.id,
      actionType: 'set_default_plan_model',
      objectType: 'user_preferences',
      objectId: actor.id,
      oldValue,
      newValue,
    })
    return newValue
  })
}
