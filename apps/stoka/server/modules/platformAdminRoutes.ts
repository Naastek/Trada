import { randomUUID, timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'

import { forbidden, HttpError, notFound } from '../shared/errors.js'
import { logOperation } from './operationLog/operationLogService.js'
import { hashPassword } from './auth/password.js'
import type { Queryable, Role, TransactionCapable } from '../shared/types.js'
import { createId } from '../shared/ids.js'

const INTERNAL_TOKEN_HEADER = 'x-trada-internal-token'
const roleSchema = z.enum(['admin', 'planner', 'sales_assistant', 'key_account', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
const statusSchema = z.enum(['active', 'inactive'])

const roleUpdateSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: statusSchema.optional(),
  role: roleSchema,
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const profileProvisionSchema = z.object({
  username: z.string().trim().min(1),
  displayName: z.string().trim().min(1).optional(),
  defaultRole: roleSchema.default('dashboard_viewer'),
  actorAuthUserId: z.string().min(1),
  actorUsername: z.string().min(1).optional(),
  actorDisplayName: z.string().min(1).optional(),
})

const defaultManagedCustomersUpdateSchema = z.object({
  customerIds: z.array(z.string()).default([]),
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

const rolePermissions: RolePermissionSet[] = [
  {
    role: 'admin',
    label: '管理员',
    permissions: [
      { label: '全部业务模块', access: '读写' },
      { label: '账号、备份、恢复', access: '管理' },
      { label: '操作日志', access: '查看' },
    ],
  },
  {
    role: 'planner',
    label: '内部计划员',
    permissions: [
      { label: '需求、分配、缺口处理', access: '读写' },
      { label: '当前库存和船期安排', access: '只读' },
      { label: '客户、产品、仓库、参数', access: '维护' },
      { label: '操作日志', access: '查看' },
    ],
  },
  {
    role: 'sales_assistant',
    label: '销售助理',
    permissions: [
      { label: '客户计划、客户订单', access: '读写' },
      { label: '当前库存、船期安排', access: '读写' },
      { label: '工作台、缺口、预警', access: '查看' },
      { label: '系统配置、备份、日志', access: '无权限' },
    ],
  },
  {
    role: 'key_account',
    label: 'KA',
    permissions: [
      { label: '客户计划、客户订单', access: '读写' },
      { label: '工作台、缺口、预警', access: '查看' },
      { label: '当前库存、船期安排', access: '只读' },
      { label: '系统配置、备份、日志', access: '无权限' },
    ],
  },
  {
    role: 'upstream_china',
    label: '库存更新员',
    permissions: [
      { label: '当前库存', access: '读写' },
      { label: '工作台、计划、船期安排、配置', access: '无权限' },
    ],
  },
  {
    role: 'upstream_singapore',
    label: '船期计划员',
    permissions: [
      { label: '船期安排', access: '读写' },
      { label: '补货建议', access: '只读' },
      { label: '其他工作台、计划、库存、配置', access: '无权限' },
    ],
  },
  {
    role: 'dashboard_viewer',
    label: '总览看板账号',
    permissions: [
      { label: '总览、缺口、预警', access: '只读' },
      { label: '业务数据维护', access: '无权限' },
    ],
  },
]

function permissionsForRole(role: Role): RolePermissionItem[] {
  return rolePermissions.find((permissionSet) => permissionSet.role === role)?.permissions ?? []
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

function requireInternalToken(expectedToken: string): RequestHandler {
  return (request, _response, next) => {
    const token = String(request.headers[INTERNAL_TOKEN_HEADER] ?? '')

    if (!token || !expectedToken || !constantTimeEqual(token, expectedToken)) {
      next(new HttpError(401, '内部接口令牌无效'))
      return
    }

    next()
  }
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

function toProfile(user: StokaUserProfile) {
  return {
    authUserId: user.auth_user_id,
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
    defaultManagedCustomerIds: [],
    modulePermissions: {
      mode: 'role-only',
      role: user.role,
      permissions: permissionsForRole(user.role),
    },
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
    defaultManagedCustomerIds: [],
    modulePermissions: {
      mode: 'role-only',
      role: user.role,
      permissions: permissionsForRole(user.role),
    },
    updatedAt: user.updated_at,
  }
}

async function defaultManagedCustomerIdsForUser(pool: Queryable, userId: string): Promise<string[]> {
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id
     from user_default_managed_customers
     where user_id = $1
     order by customer_id`,
    [userId],
  )

  return result.rows.map((row) => row.customer_id)
}

async function toProfileWithDefaults(pool: Queryable, user: StokaUserProfile) {
  return {
    ...toProfile(user),
    defaultManagedCustomerIds: await defaultManagedCustomerIdsForUser(pool, user.id),
  }
}

async function listCustomers(pool: Queryable): Promise<StokaCustomerPermissionOption[]> {
  const result = await pool.query<{ id: string; customer_name: string }>(
    `select id, customer_name
     from customers
     order by customer_code`,
  )

  return result.rows.map((row) => ({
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

async function updateRoleOwnedFields(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof roleUpdateSchema>,
  actionType: string,
  objectType = 'user',
) {
  return withTransaction(pool, async (client) => {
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
      objectType,
      objectId: updatedUser.id,
      oldValue: toProfile(oldValue),
      newValue: objectType === 'user_module_permissions'
        ? {
            mode: 'role-only',
            role: updatedUser.role,
            permissions: permissionsForRole(updatedUser.role),
            platformActor: platformActor.snapshot,
          }
        : { ...toProfile(updatedUser), platformActor: platformActor.snapshot },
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
    const platformActor = await platformActorForInput(client, input)
    const user = await findUserByAuthUserId(client, authUserId)
    const customerIds = normalizeCustomerIds(input.customerIds)

    await assertCustomersExist(client, customerIds)
    const oldValue = await toProfileWithDefaults(client, user)

    await client.query('delete from user_default_managed_customers where user_id = $1', [user.id])
    for (const customerId of customerIds) {
      await client.query(
        `insert into user_default_managed_customers (id, user_id, customer_id)
         values ($1, $2, $3)
         on conflict (user_id, customer_id) do nothing`,
        [createId('UDMC'), user.id, customerId],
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
        oldValue: toProfile(existingByAuthUserId),
        newValue: { ...toProfile(updatedUser), platformActor: platformActor.snapshot },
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
        newValue: { ...toProfile(updatedUser), platformActor: platformActor.snapshot },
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
      newValue: { ...toProfile(createdUser), platformActor: platformActor.snapshot },
      reason: `PassAuth adapter profile provision by ${platformActor.snapshot.actorAuthUserId}`,
    })

    return createdUser
  })
}

export function createPlatformAdminRoutes(internalPlatformToken: string) {
  const router = Router()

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
      response.json({
        profile: await toProfileWithDefaults(
          request.pool,
          await findUserByAuthUserId(request.pool, request.params.authUserId),
        ),
        rolePermissions,
      })
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      const input = profileProvisionSchema.parse(request.body)
      const updatedUser = await provisionPlatformProfile(request.pool, request.params.authUserId, input)

      response.json({ profile: await toProfileWithDefaults(request.pool, updatedUser), rolePermissions })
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

      response.json({ profile: await toProfileWithDefaults(request.pool, updatedUser), rolePermissions })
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

      response.json({ profile: await toProfileWithDefaults(request.pool, updatedUser), rolePermissions })
    } catch (error) {
      next(error)
    }
  })

  return router
}
