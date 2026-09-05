import { badRequest, forbidden, notFound, unauthorized } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { assertCanAccessCustomer, getEffectivePermissionKeys } from '../auth/permissions.js'
import { PLAN_MODELS, parsePlanModel, type PlanModel } from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'

type PreferenceCustomerRow = {
  id: string
  customer_name: string
}

type UserPreferenceRow = {
  default_customer_id: string | null
  default_all_customers: boolean
  default_customer_selection_configured: boolean
  default_plan_model: PlanModel
  updated_at: unknown
}

type DefaultManagedCustomerRow = PreferenceCustomerRow

type OrderedPreferenceCustomerRow = PreferenceCustomerRow & {
  user_id: string
  updated_at: unknown
}

type DirectoryPreferenceRow = UserPreferenceRow & {
  user_id: string
}

type CustomerWorkspaceInput = {
  responsibleCustomerIds: string[]
  defaultCustomerIds: string[]
  defaultAllCustomers: boolean
}

const MAX_CUSTOMER_PREFERENCE_IDS = 500
const MAX_CUSTOMER_ID_LENGTH = 128

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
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

function parseOrderedCustomerIds(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) badRequest(`${fieldName} 必须是数组`)
  if (value.length > MAX_CUSTOMER_PREFERENCE_IDS) {
    badRequest(`${fieldName} 最多包含 ${MAX_CUSTOMER_PREFERENCE_IDS} 个客户`)
  }
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (typeof item !== 'string') badRequest(`${fieldName}[${index}] 必须是客户 ID`)
    const id = item.trim()
    if (!id || id.length > MAX_CUSTOMER_ID_LENGTH) {
      badRequest(`${fieldName}[${index}] 不是有效的客户 ID`)
    }
    if (seen.has(id)) badRequest(`${fieldName} 不能包含重复客户`)
    seen.add(id)
    return id
  })
}

function parseCustomerWorkspaceInput(value: unknown): CustomerWorkspaceInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    badRequest('客户工作台设置格式不正确')
  }
  const input = value as Record<string, unknown>
  const allowedKeys = new Set(['responsibleCustomerIds', 'defaultCustomerIds', 'defaultAllCustomers'])
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    badRequest('客户工作台设置包含不支持的字段')
  }
  if (typeof input.defaultAllCustomers !== 'boolean') {
    badRequest('defaultAllCustomers 必须是布尔值')
  }
  const responsibleCustomerIds = parseOrderedCustomerIds(input.responsibleCustomerIds, 'responsibleCustomerIds')
  const defaultCustomerIds = parseOrderedCustomerIds(input.defaultCustomerIds, 'defaultCustomerIds')
  if (input.defaultAllCustomers && defaultCustomerIds.length > 0) {
    badRequest('选择全部客户时 defaultCustomerIds 必须为空')
  }
  if (!input.defaultAllCustomers && defaultCustomerIds.length === 0) {
    badRequest('未选择全部客户时至少需要一个默认客户')
  }
  return {
    responsibleCustomerIds,
    defaultCustomerIds,
    defaultAllCustomers: input.defaultAllCustomers,
  }
}

function parseDefaultCustomerInput(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.prototype.hasOwnProperty.call(value, 'customerId')) {
    badRequest('customerId 必须是客户 ID 或 null')
  }
  const customerIdInput = (value as { customerId?: unknown }).customerId
  if (customerIdInput === null) return null
  if (typeof customerIdInput !== 'string') badRequest('customerId 必须是客户 ID 或 null')
  const customerId = customerIdInput.trim()
  if (!customerId) badRequest('请选择默认客户')
  return customerId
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

async function assertCustomersAccessible(pool: Queryable, actor: CurrentUser, customerIds: string[]) {
  await assertCustomersExist(pool, customerIds)
  for (const customerId of customerIds) {
    await assertCanAccessCustomer(pool, actor, customerId)
  }
}

async function replaceOrderedCustomerRows(
  pool: Queryable,
  table: 'user_default_managed_customers' | 'user_responsible_customers',
  idPrefix: 'UDMC' | 'URC',
  userId: string,
  customerIds: string[],
) {
  await pool.query(`delete from ${table} where user_id = $1`, [userId])
  for (const [sortOrder, customerId] of customerIds.entries()) {
    await pool.query(
      `insert into ${table} (id, user_id, customer_id, sort_order)
       values ($1, $2, $3, $4)
       on conflict (user_id, customer_id) do nothing`,
      [createId(idPrefix), userId, customerId, sortOrder],
    )
  }
}

function asIsoTimestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return null
}

function latestTimestamp(values: unknown[]): string | null {
  const timestamps = values
    .map(asIsoTimestamp)
    .filter((value): value is string => value !== null)
    .map((value) => new Date(value).getTime())
  return timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null
}

export async function reconcileCustomerPreferencesAfterScopeChange(
  pool: Queryable,
  userId: string,
  customerIds: string[],
) {
  if (customerIds.length === 0) return
  const allowedCustomerIds = new Set(customerIds)
  for (const table of ['user_responsible_customers', 'user_default_managed_customers'] as const) {
    const existing = await pool.query<{ customer_id: string }>(
      `select customer_id from ${table} where user_id = $1`,
      [userId],
    )
    for (const row of existing.rows) {
      if (allowedCustomerIds.has(row.customer_id)) continue
      await pool.query(
        `delete from ${table} where user_id = $1 and customer_id = $2`,
        [userId, row.customer_id],
      )
    }
  }
  const [preference, defaults] = await Promise.all([
    pool.query<{
      default_customer_id: string | null
      default_customer_selection_configured: boolean
    }>(
      `select default_customer_id, default_customer_selection_configured
       from user_preferences
       where user_id = $1`,
      [userId],
    ),
    pool.query<{ customer_id: string }>(
      `select customer_id
       from user_default_managed_customers
       where user_id = $1
       order by sort_order, customer_id`,
      [userId],
    ),
  ])
  const currentPreference = preference.rows[0]
  if (!currentPreference) return
  if (currentPreference.default_customer_selection_configured) {
    const firstDefaultCustomerId = defaults.rows[0]?.customer_id ?? null
    await pool.query(
      `update user_preferences
       set default_customer_id = $2,
           default_all_customers = $3,
           updated_at = now()
       where user_id = $1`,
      [userId, firstDefaultCustomerId, firstDefaultCustomerId === null],
    )
    return
  }
  if (currentPreference.default_customer_id && !customerIds.includes(currentPreference.default_customer_id)) {
    await pool.query(
      `update user_preferences
       set default_customer_id = null,
           updated_at = now()
       where user_id = $1`,
      [userId],
    )
  }
}

export async function getUserCustomerPreferences(pool: Queryable, userId: string) {
  const [scope, preference, defaultManagedCustomers, responsibleCustomers] = await Promise.all([
    pool.query<PreferenceCustomerRow>(
      `select c.id, c.customer_name
       from user_customer_scopes s
       join customers c on c.id = s.customer_id
       where s.user_id = $1
       order by c.customer_code`,
      [userId],
    ),
    pool.query<UserPreferenceRow>(
      `select default_customer_id, default_all_customers, default_customer_selection_configured,
              default_plan_model, updated_at
       from user_preferences
      where user_id = $1`,
      [userId],
    ),
    pool.query<DefaultManagedCustomerRow>(
      `select c.id, c.customer_name
       from user_default_managed_customers d
       join customers c on c.id = d.customer_id
       where d.user_id = $1
       order by d.sort_order, c.customer_code, c.id`,
      [userId],
    ),
    pool.query<DefaultManagedCustomerRow>(
      `select c.id, c.customer_name
       from user_responsible_customers r
       join customers c on c.id = r.customer_id
       where r.user_id = $1
       order by r.sort_order, c.customer_code, c.id`,
      [userId],
    ),
  ])
  const configured = preference.rows[0]?.default_customer_selection_configured ?? false
  return {
    userId,
    customerScope: {
      restricted: scope.rows.length > 0,
      customerIds: scope.rows.map((row) => row.id),
      customers: scope.rows.map((row) => ({ customerId: row.id, customerName: row.customer_name })),
    },
    defaultCustomerId: preference.rows[0]?.default_customer_id ?? null,
    defaultAllCustomers: preference.rows[0]?.default_all_customers ?? false,
    responsibleCustomerIds: responsibleCustomers.rows.map((row) => row.id),
    responsibleCustomers: responsibleCustomers.rows.map((row) => ({
      customerId: row.id,
      customerName: row.customer_name,
    })),
    defaultCustomerIds: configured ? defaultManagedCustomers.rows.map((row) => row.id) : null,
    defaultPlanModel: parsePlanModel(preference.rows[0]?.default_plan_model),
    defaultManagedCustomerIds: defaultManagedCustomers.rows.map((row) => row.id),
    defaultManagedCustomers: defaultManagedCustomers.rows.map((row) => ({
      customerId: row.id,
      customerName: row.customer_name,
    })),
  }
}

export async function getUserCustomerDirectory(pool: Queryable, currentUserId: string) {
  const [users, preferences, responsibleCustomers, defaultCustomers, customers] = await Promise.all([
    pool.query<{ id: string; display_name: string; status: string; updated_at: unknown }>(
      `select id, display_name, status, updated_at
       from users
       order by display_name, id`,
    ),
    pool.query<DirectoryPreferenceRow>(
      `select user_id, default_customer_id, default_all_customers,
              default_customer_selection_configured, default_plan_model, updated_at
       from user_preferences`,
    ),
    pool.query<OrderedPreferenceCustomerRow>(
      `select r.user_id, c.id, c.customer_name, r.updated_at
       from user_responsible_customers r
       join customers c on c.id = r.customer_id
       order by r.user_id, r.sort_order, c.customer_code, c.id`,
    ),
    pool.query<OrderedPreferenceCustomerRow>(
      `select d.user_id, c.id, c.customer_name, d.updated_at
       from user_default_managed_customers d
       join customers c on c.id = d.customer_id
       order by d.user_id, d.sort_order, c.customer_code, c.id`,
    ),
    pool.query<PreferenceCustomerRow>('select id, customer_name from customers'),
  ])
  const preferenceByUserId = new Map(preferences.rows.map((row) => [row.user_id, row]))
  const customerNameById = new Map(customers.rows.map((row) => [row.id, row.customer_name]))
  const responsibleByUserId = new Map<string, OrderedPreferenceCustomerRow[]>()
  const defaultsByUserId = new Map<string, OrderedPreferenceCustomerRow[]>()
  for (const row of responsibleCustomers.rows) {
    responsibleByUserId.set(row.user_id, [...(responsibleByUserId.get(row.user_id) ?? []), row])
  }
  for (const row of defaultCustomers.rows) {
    defaultsByUserId.set(row.user_id, [...(defaultsByUserId.get(row.user_id) ?? []), row])
  }

  return {
    rows: users.rows.map((user) => {
      const preference = preferenceByUserId.get(user.id)
      const responsible = responsibleByUserId.get(user.id) ?? []
      const storedDefaults = defaultsByUserId.get(user.id) ?? []
      const configured = preference?.default_customer_selection_configured ?? false
      const defaultAllCustomers = preference?.default_all_customers ?? false
      const displayedDefaults = configured || defaultAllCustomers
        ? storedDefaults
        : [
            ...(preference?.default_customer_id
              ? [{
                  user_id: user.id,
                  id: preference.default_customer_id,
                  customer_name: '',
                  updated_at: preference.updated_at,
                }]
              : []),
            ...storedDefaults,
          ]
      const seenDefaultIds = new Set<string>()
      const normalizedDefaults = displayedDefaults.flatMap((row) => {
        if (seenDefaultIds.has(row.id)) return []
        seenDefaultIds.add(row.id)
        return [{ customerId: row.id, customerName: row.customer_name || customerNameById.get(row.id) || '' }]
      })
      return {
        userId: user.id,
        displayName: user.display_name,
        status: user.status,
        isCurrentUser: user.id === currentUserId,
        responsibleCustomers: responsible.map((row) => ({ customerId: row.id, customerName: row.customer_name })),
        defaultCustomers: defaultAllCustomers ? [] : normalizedDefaults,
        defaultAllCustomers,
        updatedAt: latestTimestamp([
          user.updated_at,
          preference?.updated_at,
          ...responsible.map((row) => row.updated_at),
          ...storedDefaults.map((row) => row.updated_at),
        ]),
      }
    }),
  }
}

export async function setCustomerWorkspace(
  pool: Queryable,
  actor: CurrentUser | undefined,
  input: unknown,
) {
  if (!actor) unauthorized()
  const parsed = parseCustomerWorkspaceInput(input)
  const selectedCustomerIds = [...new Set([
    ...parsed.responsibleCustomerIds,
    ...parsed.defaultCustomerIds,
  ])]
  return withTransaction(pool, async (client) => {
    await assertUserExists(client, actor.id)
    await assertCustomersAccessible(client, actor, selectedCustomerIds)
    const oldValue = await getUserCustomerPreferences(client, actor.id)
    await replaceOrderedCustomerRows(
      client,
      'user_responsible_customers',
      'URC',
      actor.id,
      parsed.responsibleCustomerIds,
    )
    await replaceOrderedCustomerRows(
      client,
      'user_default_managed_customers',
      'UDMC',
      actor.id,
      parsed.defaultAllCustomers ? [] : parsed.defaultCustomerIds,
    )
    await client.query(
      `insert into user_preferences
        (user_id, default_customer_id, default_all_customers, default_customer_selection_configured)
       values ($1, $2, $3, true)
       on conflict (user_id) do update set
         default_customer_id = excluded.default_customer_id,
         default_all_customers = excluded.default_all_customers,
         default_customer_selection_configured = true,
         updated_at = now()`,
      [actor.id, parsed.defaultAllCustomers ? null : parsed.defaultCustomerIds[0], parsed.defaultAllCustomers],
    )
    const newValue = await getUserCustomerPreferences(client, actor.id)
    await logOperation(client, {
      userId: actor.id,
      actionType: 'set_customer_workspace',
      objectType: 'user_customer_workspace',
      objectId: actor.id,
      oldValue,
      newValue,
    })
    return newValue
  })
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
    await reconcileCustomerPreferencesAfterScopeChange(client, targetUserId, customerIds)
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
  input: unknown,
) {
  if (!actor) unauthorized()
  const customerId = parseDefaultCustomerInput(input)
  return withTransaction(pool, async (client) => {
    if (customerId !== null) {
      await assertCustomersExist(client, [customerId])
      await assertCanAccessCustomer(client, actor, customerId)
    }
    const oldValue = await getUserCustomerPreferences(client, actor.id)
    await client.query(
      `insert into user_preferences (user_id, default_customer_id, default_all_customers)
       values ($1, $2, $3)
       on conflict (user_id) do update set
         default_customer_id = excluded.default_customer_id,
         default_all_customers = excluded.default_all_customers,
         updated_at = now()`,
      [actor.id, customerId, customerId === null],
    )
    if (oldValue.defaultCustomerIds !== null) {
      await replaceOrderedCustomerRows(
        client,
        'user_default_managed_customers',
        'UDMC',
        actor.id,
        customerId === null ? [] : [customerId],
      )
    }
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
    await replaceOrderedCustomerRows(
      client,
      'user_default_managed_customers',
      'UDMC',
      actor.id,
      customerIds,
    )
    if (oldValue.defaultCustomerIds !== null) {
      await client.query(
        `update user_preferences
         set default_customer_id = $2,
             default_all_customers = $3,
             updated_at = now()
         where user_id = $1`,
        [actor.id, customerIds[0] ?? null, customerIds.length === 0],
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
