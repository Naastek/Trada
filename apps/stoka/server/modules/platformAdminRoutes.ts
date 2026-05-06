import { randomUUID, timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'

import { forbidden, HttpError, notFound } from '../shared/errors'
import { logOperation } from './operationLog/operationLogService'
import { hashPassword } from './auth/password'
import type { Queryable, Role, TransactionCapable } from '../shared/types'

const INTERNAL_TOKEN_HEADER = 'x-trada-internal-token'
const roleSchema = z.enum(['admin', 'planner', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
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
      { label: '库存和未来供应', access: '读写' },
      { label: '客户、产品、仓库、参数', access: '维护' },
      { label: '操作日志', access: '查看' },
    ],
  },
  {
    role: 'upstream_china',
    label: '上游中国库存账号',
    permissions: [
      { label: '当前库存', access: '读写' },
      { label: '总览看板', access: '查看' },
      { label: '其他业务配置', access: '无权限' },
    ],
  },
  {
    role: 'upstream_singapore',
    label: '上游新加坡船期账号',
    permissions: [
      { label: '总览看板', access: '查看' },
      { label: '未来供应写入', access: '暂未开放' },
      { label: '其他业务配置', access: '无权限' },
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
    modulePermissions: {
      mode: 'role-only',
      role: user.role,
      permissions: permissionsForRole(user.role),
    },
    updatedAt: user.updated_at,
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
        profile: toProfile(await findUserByAuthUserId(request.pool, request.params.authUserId)),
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

      response.json({ profile: toProfile(updatedUser), rolePermissions })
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

      response.json({ profile: toProfile(updatedUser), rolePermissions })
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/module-permissions', async (request, response, next) => {
    try {
      const input = roleUpdateSchema.parse(request.body)
      const updatedUser = await updateRoleOwnedFields(
        request.pool,
        request.params.authUserId,
        input,
        'platform_module_permissions_update',
        'user_module_permissions',
      )

      response.json({ profile: toProfile(updatedUser), rolePermissions })
    } catch (error) {
      next(error)
    }
  })

  return router
}
