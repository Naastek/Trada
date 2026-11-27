import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'
import { createInternalPlatformTokenGuard } from '@trada/backend-kit/internalToken'
import { z } from 'zod'

import { forbidden, HttpError, notFound } from '../shared/errors.js'
import { createMutationAwareRouter } from '../shared/mutationHandlerCompletion.js'
import { isTransactionCapablePool } from '../shared/transactions.js'
import { logOperation } from './operationLog/operationLogService.js'
import { hashPassword } from './auth/password.js'
import {
  allStokaPermissionKeys,
  computeStokaOverridesForEffectiveKeys,
  defaultPermissionKeysForRole,
  getUserPermissionOverrides,
  isPermissionKey,
  isProtectedPermissionOverrideKey,
  permissionCatalog,
  resolveEffectivePermissionKeys,
  stokaRoleCatalog,
  type PermissionKey,
  type PermissionOverrides,
} from './auth/permissions.js'
import type { Queryable, Role } from '../shared/types.js'
import { createId } from '../shared/ids.js'
import { enrichCustomersWithCoreFolio } from './masterData/coreFolioCatalog.js'
import { reconcileCustomerPreferencesAfterScopeChange } from './userPreferences/userPreferencesService.js'

const roleSchema = z.enum(['admin', 'planner', 'sales_assistant', 'key_account', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
const statusSchema = z.enum(['active', 'inactive'])

const roleUpdateSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: statusSchema.optional(),
  role: roleSchema,
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const profileProvisionSchema = z.object({
  username: z.string().trim().min(1),
  displayName: z.string().trim().min(1).optional(),
  defaultRole: roleSchema.default('dashboard_viewer'),
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const defaultManagedCustomersUpdateSchema = z.object({
  customerIds: z.array(z.string()).default([]),
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const permissionOverridesUpdateSchema = z.object({
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const effectivePermissionsUpdateSchema = z.object({
  permissionKeys: z.array(z.string()),
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const customerScopeUpdateSchema = z.object({
  customerIds: z.array(z.string()).default([]),
  targetIsPlatformAdmin: z.boolean().optional(),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

type StokaUserProfile = {
  id: string
  auth_user_id: string
  username: string
  display_name: string
  role: Role
  status: string
  updated_at: unknown
}

type NullableStokaUserProfile = Omit<StokaUserProfile, 'auth_user_id'> & { auth_user_id: string | null }

type RolePermissionItem = {
  label: string
  access: string
}

type RolePermissionSet = {
  role: Role
  label: string
  permissions: RolePermissionItem[]
}

type StokaCustomerPermissionOption = {
  id: string
  name: string
  status: string
}

type PlatformActorSnapshot = {
  source: 'passauth'
  actorAuthUserId: string
  actorUsername: string | null
  actorDisplayName: string | null
  stokaUserId: string | null
}

type PlatformActorInput = {
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
}

function permissionPresentation(permission: (typeof permissionCatalog)[number]): RolePermissionItem {
  const [label, access] = permission.label.split('：', 2)
  if (!label || !access) {
    throw new Error(`Stoka permission label must describe its access: ${permission.key}`)
  }
  return { label, access }
}

const permissionCatalogByKey = new Map(permissionCatalog.map((permission) => [permission.key, permission]))

const rolePermissions: RolePermissionSet[] = stokaRoleCatalog.map(({ role, label }) => ({
  role,
  label,
  permissions: defaultPermissionKeysForRole(role).map((key) => {
    const permission = permissionCatalogByKey.get(key)
    if (!permission) {
      throw new Error(`Stoka permission catalog is missing ${key}`)
    }
    return permissionPresentation(permission)
  }),
}))

const rolePermissionDefaults = rolePermissions.map((permissionSet) => ({
  role: permissionSet.role,
  label: permissionSet.label,
  defaultPermissionKeys: defaultPermissionKeysForRole(permissionSet.role),
}))

const platformPermissionCatalog = permissionCatalog.map((item) => ({
  ...item,
  ...(isProtectedPermissionOverrideKey(item.key)
    ? { overrideable: false, overrideReason: '仅随角色控制' }
    : {}),
}))

function permissionsForRole(role: Role): RolePermissionItem[] {
  return rolePermissions.find((permissionSet) => permissionSet.role === role)?.permissions ?? []
}

function roleLabelForRole(role: Role): string {
  return rolePermissions.find((permissionSet) => permissionSet.role === role)?.label ?? role
}

function targetIsPlatformAdminFromQuery(value: unknown) {
  return value === 'true'
}

function assertTargetUnlocked(targetIsPlatformAdmin: boolean) {
  if (targetIsPlatformAdmin) {
    throw new HttpError(409, '平台管理员在 Stoka 中始终是管理员')
  }
}

function normalizePermissionKeys(value: string[], fieldName: string): PermissionKey[] {
  const seen = new Set<PermissionKey>()
  const keys: PermissionKey[] = []
  for (const item of value) {
    const key = item.trim()
    if (!key) continue
    if (!isPermissionKey(key)) {
      throw new HttpError(400, `${fieldName} 包含未知权限：${key}`)
    }
    if (seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys.sort((left, right) => allStokaPermissionKeys().indexOf(left) - allStokaPermissionKeys().indexOf(right))
}

function normalizePermissionOverrides(input: z.infer<typeof permissionOverridesUpdateSchema>): PermissionOverrides {
  const allow = normalizePermissionKeys(input.allow, 'allow')
  const deny = normalizePermissionKeys(input.deny, 'deny')
  const protectedKeys = [...allow, ...deny].filter(isProtectedPermissionOverrideKey)
  if (protectedKeys.length > 0) {
    const ordered = [...new Set(protectedKeys)].sort(
      (left, right) => allStokaPermissionKeys().indexOf(left) - allStokaPermissionKeys().indexOf(right),
    )
    throw new HttpError(400, `以下权限不支持用户 override：${ordered.join(', ')}`)
  }
  const allowSet = new Set(allow)
  const overlap = deny.filter((key) => allowSet.has(key))
  if (overlap.length > 0) {
    throw new HttpError(400, `权限不能同时允许和拒绝：${overlap.join(', ')}`)
  }
  return { allow, deny }
}

function requireInternalToken(expectedToken: string): RequestHandler {
  return createInternalPlatformTokenGuard({
    expectedToken,
    createUnauthorizedError: () => new HttpError(401, '内部接口令牌无效'),
  })
}

async function findUserByAuthUserId(pool: Queryable, authUserId: string): Promise<StokaUserProfile> {
  const result = await pool.query<StokaUserProfile>(
    `select id, auth_user_id, username, display_name, role, status, updated_at
     from users
     where auth_user_id = $1`,
    [authUserId.trim()],
  )
  const user = result.rows[0]

  if (!user) {
    notFound('Stoka 本地账号不存在')
  }

  return user
}

async function maybeFindUserByAuthUserId(pool: Queryable, authUserId: string): Promise<StokaUserProfile | null> {
  const result = await pool.query<StokaUserProfile>(
    `select id, auth_user_id, username, display_name, role, status, updated_at
     from users
     where auth_user_id = $1`,
    [authUserId.trim()],
  )

  return result.rows[0] ?? null
}

function optionalTrimmed(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed || null
}

async function platformActorForInput(
  pool: Queryable,
  input: PlatformActorInput,
): Promise<{ userId: string | null; snapshot: PlatformActorSnapshot }> {
  const normalized = input.actorAuthUserId.trim()

  if (!normalized) {
    forbidden('PassAuth 操作人未关联 Stoka 本地账号')
  }

  const result = await pool.query<{ id: string }>('select id from users where auth_user_id = $1', [normalized])

  const stokaUserId = result.rows[0]?.id ?? null

  return {
    userId: stokaUserId,
    snapshot: {
      source: 'passauth',
      actorAuthUserId: normalized,
      actorUsername: optionalTrimmed(input.actorUsername),
      actorDisplayName: optionalTrimmed(input.actorDisplayName),
      stokaUserId,
    },
  }
}

function baseProfile(user: StokaUserProfile) {
  return {
    authUserId: user.auth_user_id,
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
    updatedAt: user.updated_at,
  }
}

function toProfileSnapshot(user: NullableStokaUserProfile) {
  return {
    authUserId: user.auth_user_id,
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
    updatedAt: user.updated_at,
  }
}

async function customerScopeForUser(
  pool: Queryable,
  user: StokaUserProfile,
): Promise<{ restricted: boolean; customerIds: string[] }> {
  if (user.role === 'admin') {
    return { restricted: false, customerIds: [] }
  }
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id
     from user_customer_scopes
     where user_id = $1
     order by customer_id`,
    [user.id],
  )
  const customerIds = result.rows.map((row) => row.customer_id)
  return { restricted: customerIds.length > 0, customerIds }
}

async function modulePermissionsForUser(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  const overrides = await getUserPermissionOverrides(pool, user.id)
  const locked = options.targetIsPlatformAdmin === true
  const effectiveRole: Role = locked ? 'admin' : user.role
  return {
    mode: 'role-overrides',
    role: effectiveRole,
    locked,
    permissions: permissionsForRole(effectiveRole),
    defaultPermissionKeys: defaultPermissionKeysForRole(effectiveRole),
    overrides,
    effectivePermissionKeys: resolveEffectivePermissionKeys(effectiveRole, overrides, { locked }),
  }
}

async function toProfile(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  const locked = options.targetIsPlatformAdmin === true
  return {
    ...baseProfile(user),
    ...(locked ? { role: 'admin' as const } : {}),
    defaultManagedCustomerIds: await defaultManagedCustomerIdsForUser(pool, user.id),
    customerScope: locked ? { restricted: false, customerIds: [] } : await customerScopeForUser(pool, user),
    modulePermissions: await modulePermissionsForUser(pool, user, options),
  }
}

async function defaultManagedCustomerIdsForUser(pool: Queryable, userId: string): Promise<string[]> {
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id
     from user_default_managed_customers
     where user_id = $1
     order by sort_order, customer_id`,
    [userId],
  )

  return result.rows.map((row) => row.customer_id)
}

async function toProfileWithDefaults(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  return toProfile(pool, user, options)
}

async function platformProfileResponse(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  return {
    ...(await permissionsResponse(pool, user, options)),
    rolePermissions,
  }
}

type ProfileResponse = Awaited<ReturnType<typeof toProfileWithDefaults>>

function pagePermissionsFromProfile(profile: ProfileResponse) {
  const modulePermissions = profile.modulePermissions
  return {
    catalog: platformPermissionCatalog,
    role: modulePermissions.role,
    roleLabel: roleLabelForRole(modulePermissions.role),
    roleDefaultPermissionKeys: modulePermissions.defaultPermissionKeys,
    overrides: modulePermissions.overrides,
    effectivePermissionKeys: modulePermissions.effectivePermissionKeys,
    locked: modulePermissions.locked,
  }
}

function customerScopeStateFromProfile(profile: ProfileResponse) {
  return {
    customerIds: profile.customerScope.customerIds,
    locked: profile.modulePermissions.locked,
  }
}

async function permissionsResponse(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  const profile = await toProfileWithDefaults(pool, user, options)
  return {
    permissionCatalog: platformPermissionCatalog,
    rolePermissionDefaults,
    profile,
    pagePermissions: pagePermissionsFromProfile(profile),
  }
}

async function businessPermissionsResponse(
  pool: Queryable,
  user: StokaUserProfile,
  options: { targetIsPlatformAdmin?: boolean } = {},
) {
  const permissions = await permissionsResponse(pool, user, options)
  return {
    ...permissions,
    rolePermissions,
    customers: await listCustomers(pool),
    customerScope: customerScopeStateFromProfile(permissions.profile),
  }
}

async function listCustomers(pool: Queryable): Promise<StokaCustomerPermissionOption[]> {
  const result = await pool.query<{ id: string; customer_name: string }>(
    `select id, customer_name
     from customers
     order by customer_code`,
  )
  const enriched = await enrichCustomersWithCoreFolio(pool, result.rows)

  return enriched.map((row) => ({
    id: row.id,
    name: row.customer_name,
    status: 'active',
  }))
}

function normalizeCustomerIds(value: string[]): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of value) {
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

async function assertCustomersExist(pool: Queryable, customerIds: string[]) {
  if (customerIds.length === 0) return
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  const result = await pool.query<{ id: string }>(
    `select id
     from customers
     where id in (${placeholders})`,
    customerIds,
  )
  const found = new Set(result.rows.map((row) => row.id))
  const missing = customerIds.filter((id) => !found.has(id))
  if (missing.length > 0) {
    throw new HttpError(400, `客户不存在：${missing.join(', ')}`)
  }
}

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

async function updateRoleOwnedFields(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof roleUpdateSchema>,
  actionType: string,
) {
  return withTransaction(pool, async (client) => {
    assertTargetUnlocked(input.targetIsPlatformAdmin === true)
    const platformActor = await platformActorForInput(client, input)
    const oldValue = await findUserByAuthUserId(client, authUserId)
    const nextDisplayName = input.displayName?.trim() || oldValue.display_name
    const nextStatus = input.status ?? oldValue.status

    await client.query(
      `update users
       set display_name = $2,
           role = $3,
           status = $4,
           updated_at = now()
       where id = $1`,
      [oldValue.id, nextDisplayName, input.role, nextStatus],
    )

    const updatedUser = await findUserByAuthUserId(client, authUserId)

    await logOperation(client, {
      userId: platformActor.userId,
      actionType,
      objectType: 'user',
      objectId: updatedUser.id,
      oldValue: await toProfile(client, oldValue),
      newValue: { ...(await toProfile(client, updatedUser)), platformActor: platformActor.snapshot },
      reason: `PassAuth adapter role update by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return updatedUser
  })
}

async function updateDefaultManagedCustomers(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof defaultManagedCustomersUpdateSchema>,
) {
  return withTransaction(pool, async (client) => {
    assertTargetUnlocked(input.targetIsPlatformAdmin === true)
    const platformActor = await platformActorForInput(client, input)
    const user = await findUserByAuthUserId(client, authUserId)
    const customerIds = normalizeCustomerIds(input.customerIds)

    await assertCustomersExist(client, customerIds)
    const oldValue = await toProfileWithDefaults(client, user)

    await client.query('delete from user_default_managed_customers where user_id = $1', [user.id])
    for (const [sortOrder, customerId] of customerIds.entries()) {
      await client.query(
        `insert into user_default_managed_customers (id, user_id, customer_id, sort_order)
         values ($1, $2, $3, $4)
         on conflict (user_id, customer_id) do nothing`,
        [createId('UDMC'), user.id, customerId, sortOrder],
      )
    }
    const preference = await client.query<{ default_customer_selection_configured: boolean }>(
      `select default_customer_selection_configured
       from user_preferences
       where user_id = $1`,
      [user.id],
    )
    if (preference.rows[0]?.default_customer_selection_configured) {
      await client.query(
        `update user_preferences
         set default_customer_id = $2,
             default_all_customers = $3,
             updated_at = now()
         where user_id = $1`,
        [user.id, customerIds[0] ?? null, customerIds.length === 0],
      )
    }

    const updatedUser = await findUserByAuthUserId(client, authUserId)
    const newValue = {
      ...(await toProfileWithDefaults(client, updatedUser)),
      platformActor: platformActor.snapshot,
    }

    await logOperation(client, {
      userId: platformActor.userId,
      actionType: 'platform_default_managed_customers_update',
      objectType: 'user_default_managed_customers',
      objectId: updatedUser.id,
      oldValue,
      newValue,
      reason: `PassAuth adapter default managed customers update by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return updatedUser
  })
}

async function updatePermissionOverrides(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof permissionOverridesUpdateSchema>,
) {
  return withTransaction(pool, async (client) => {
    assertTargetUnlocked(input.targetIsPlatformAdmin === true)
    const platformActor = await platformActorForInput(client, input)
    const user = await findUserByAuthUserId(client, authUserId)
    const overrides = normalizePermissionOverrides(input)
    const oldValue = await toProfile(client, user)

    await client.query('delete from user_permission_overrides where user_id = $1', [user.id])
    for (const key of overrides.allow) {
      await client.query(
        `insert into user_permission_overrides (id, user_id, permission_key, effect)
         values ($1, $2, $3, 'allow')
         on conflict (user_id, permission_key) do update
         set effect = excluded.effect,
             updated_at = now()`,
        [createId('UPO'), user.id, key],
      )
    }
    for (const key of overrides.deny) {
      await client.query(
        `insert into user_permission_overrides (id, user_id, permission_key, effect)
         values ($1, $2, $3, 'deny')
         on conflict (user_id, permission_key) do update
         set effect = excluded.effect,
             updated_at = now()`,
        [createId('UPO'), user.id, key],
      )
    }

    const updatedUser = await findUserByAuthUserId(client, authUserId)
    const newValue = {
      ...(await toProfile(client, updatedUser)),
      platformActor: platformActor.snapshot,
    }

    await logOperation(client, {
      userId: platformActor.userId,
      actionType: 'platform_permission_overrides_update',
      objectType: 'user_permission_overrides',
      objectId: updatedUser.id,
      oldValue,
      newValue,
      reason: `PassAuth adapter permission override update by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return updatedUser
  })
}

async function updateCustomerScope(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof customerScopeUpdateSchema>,
) {
  return withTransaction(pool, async (client) => {
    assertTargetUnlocked(input.targetIsPlatformAdmin === true)
    const platformActor = await platformActorForInput(client, input)
    const user = await findUserByAuthUserId(client, authUserId)
    const customerIds = normalizeCustomerIds(input.customerIds)
    await assertCustomersExist(client, customerIds)
    const oldValue = await toProfile(client, user)

    await client.query('delete from user_customer_scopes where user_id = $1', [user.id])
    for (const customerId of customerIds) {
      await client.query(
        `insert into user_customer_scopes (id, user_id, customer_id)
         values ($1, $2, $3)
         on conflict (user_id, customer_id) do nothing`,
        [createId('UCS'), user.id, customerId],
      )
    }
    await reconcileCustomerPreferencesAfterScopeChange(client, user.id, customerIds)

    const updatedUser = await findUserByAuthUserId(client, authUserId)
    const newValue = {
      ...(await toProfile(client, updatedUser)),
      platformActor: platformActor.snapshot,
    }

    await logOperation(client, {
      userId: platformActor.userId,
      actionType: 'platform_customer_scope_update',
      objectType: 'user_customer_scopes',
      objectId: updatedUser.id,
      oldValue,
      newValue,
      reason: `PassAuth adapter customer scope update by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return updatedUser
  })
}

async function provisionPlatformProfile(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof profileProvisionSchema>,
) {
  return withTransaction(pool, async (client) => {
    const normalizedAuthUserId = authUserId.trim()
    const username = input.username.trim()
    const displayName = input.displayName?.trim() || username

    if (!normalizedAuthUserId) {
      throw new HttpError(400, 'authUserId 必须是非空字符串')
    }

    const platformActor = await platformActorForInput(client, input)
    const existingByAuthUserId = await maybeFindUserByAuthUserId(client, normalizedAuthUserId)

    if (existingByAuthUserId) {
      await client.query(
        `update users
         set username = $2,
             display_name = $3,
             updated_at = now()
         where id = $1`,
        [existingByAuthUserId.id, username, displayName],
      )

      const updatedUser = await findUserByAuthUserId(client, normalizedAuthUserId)

      await logOperation(client, {
        userId: platformActor.userId,
        actionType: 'platform_profile_provision',
        objectType: 'user',
        objectId: updatedUser.id,
        oldValue: await toProfile(client, existingByAuthUserId),
        newValue: { ...(await toProfile(client, updatedUser, { targetIsPlatformAdmin: input.targetIsPlatformAdmin })), platformActor: platformActor.snapshot },
        reason: `PassAuth adapter profile provision by ${platformActor.snapshot.actorAuthUserId}`,
      })

      return updatedUser
    }

    const existingUsername = await client.query<NullableStokaUserProfile>(
      `select id, auth_user_id, username, display_name, role, status, updated_at
       from users
       where username = $1`,
      [username],
    )
    const legacyUser = existingUsername.rows[0] ?? null

    if (legacyUser) {
      if (legacyUser.auth_user_id && legacyUser.auth_user_id !== normalizedAuthUserId) {
        throw new HttpError(409, '用户名已关联其他共享账号')
      }

      await client.query(
        `update users
         set auth_user_id = $2,
             display_name = $3,
             updated_at = now()
         where id = $1`,
        [legacyUser.id, normalizedAuthUserId, displayName],
      )

      const updatedUser = await findUserByAuthUserId(client, normalizedAuthUserId)

      await logOperation(client, {
        userId: platformActor.userId,
        actionType: 'platform_profile_provision',
        objectType: 'user',
        objectId: updatedUser.id,
        oldValue: toProfileSnapshot(legacyUser),
        newValue: { ...(await toProfile(client, updatedUser, { targetIsPlatformAdmin: input.targetIsPlatformAdmin })), platformActor: platformActor.snapshot },
        reason: `PassAuth adapter profile provision by ${platformActor.snapshot.actorAuthUserId}`,
      })

      return updatedUser
    }

    const passwordHash = await hashPassword(randomUUID())
    await client.query(
      `insert into users (id, username, auth_user_id, display_name, role, password_hash, status)
       values ($1, $2, $3, $4, $5, $6, 'active')`,
      [
        `USER-${randomUUID()}`,
        username,
        normalizedAuthUserId,
        displayName,
        input.defaultRole,
        passwordHash,
      ],
    )

    const createdUser = await findUserByAuthUserId(client, normalizedAuthUserId)

    await logOperation(client, {
      userId: platformActor.userId,
      actionType: 'platform_profile_provision',
      objectType: 'user',
      objectId: createdUser.id,
      oldValue: null,
      newValue: { ...(await toProfile(client, createdUser, { targetIsPlatformAdmin: input.targetIsPlatformAdmin })), platformActor: platformActor.snapshot },
      reason: `PassAuth adapter profile provision by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return createdUser
  })
}

export function createPlatformAdminRoutes(internalPlatformToken: string) {
  const router = createMutationAwareRouter()

  router.use(requireInternalToken(internalPlatformToken))

  router.get('/platform/health', async (request, response, next) => {
    try {
      await request.pool.query('select 1')
      response.json({ ok: true, moduleKey: 'stoka' })
    } catch (error) {
      next(error)
    }
  })

  router.get('/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      response.json(await platformProfileResponse(
        request.pool,
        await findUserByAuthUserId(request.pool, request.params.authUserId),
        { targetIsPlatformAdmin: targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin) },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/platform/permission-catalog', (_request, response) => {
    response.json({
      moduleKey: 'stoka',
      catalog: platformPermissionCatalog,
      defaultPermissionKeys: defaultPermissionKeysForRole('dashboard_viewer'),
    })
  })

  router.get('/platform/users/:authUserId/permissions', async (request, response, next) => {
    try {
      response.json(await permissionsResponse(
        request.pool,
        await findUserByAuthUserId(request.pool, request.params.authUserId),
        { targetIsPlatformAdmin: targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin) },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/platform/users/:authUserId/business-permissions', async (request, response, next) => {
    try {
      response.json(await businessPermissionsResponse(
        request.pool,
        await findUserByAuthUserId(request.pool, request.params.authUserId),
        { targetIsPlatformAdmin: targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin) },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      const input = profileProvisionSchema.parse(request.body)
      const updatedUser = await provisionPlatformProfile(request.pool, request.params.authUserId, input)

      response.json(await platformProfileResponse(request.pool, updatedUser, {
        targetIsPlatformAdmin: input.targetIsPlatformAdmin,
      }))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/role', async (request, response, next) => {
    try {
      const input = roleUpdateSchema.parse(request.body)
      const updatedUser = await updateRoleOwnedFields(
        request.pool,
        request.params.authUserId,
        input,
        'platform_role_update',
      )

      response.json(await platformProfileResponse(request.pool, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/permission-overrides', async (request, response, next) => {
    try {
      const input = permissionOverridesUpdateSchema.parse(request.body)
      const updatedUser = await updatePermissionOverrides(request.pool, request.params.authUserId, input)

      response.json(await platformProfileResponse(request.pool, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/permissions', async (request, response, next) => {
    try {
      const input = effectivePermissionsUpdateSchema.parse(request.body)
      const user = await findUserByAuthUserId(request.pool, request.params.authUserId)
      const desiredKeys = normalizePermissionKeys(input.permissionKeys, 'permissionKeys')
      const overrides = computeStokaOverridesForEffectiveKeys(user.role, desiredKeys)
      const updatedUser = await updatePermissionOverrides(request.pool, request.params.authUserId, {
        ...input,
        allow: overrides.allow,
        deny: overrides.deny,
      })

      response.json(await platformProfileResponse(request.pool, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  router.get('/platform/customers', async (request, response, next) => {
    try {
      response.json({ customers: await listCustomers(request.pool) })
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/default-managed-customers', async (request, response, next) => {
    try {
      const input = defaultManagedCustomersUpdateSchema.parse(request.body)
      const updatedUser = await updateDefaultManagedCustomers(request.pool, request.params.authUserId, input)

      response.json(await platformProfileResponse(request.pool, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/customer-scope', async (request, response, next) => {
    try {
      const input = customerScopeUpdateSchema.parse(request.body)
      const updatedUser = await updateCustomerScope(request.pool, request.params.authUserId, input)

      response.json(await platformProfileResponse(request.pool, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  return router
}
