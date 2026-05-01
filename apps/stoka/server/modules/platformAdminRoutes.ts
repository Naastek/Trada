import { timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'

import { forbidden, HttpError, notFound } from '../shared/errors'
import { logOperation } from './operationLog/operationLogService'
import type { Queryable, Role, TransactionCapable } from '../shared/types'

const INTERNAL_TOKEN_HEADER = 'x-trada-internal-token'
const roleSchema = z.enum(['admin', 'planner', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
const statusSchema = z.enum(['active', 'inactive'])

const roleUpdateSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: statusSchema.optional(),
  role: roleSchema,
  actorAuthUserId: z.string().min(1),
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

async function actorUserIdForAuthUserId(pool: Queryable, actorAuthUserId: string | undefined) {
  const normalized = actorAuthUserId?.trim()

  if (!normalized) {
    forbidden('PassAuth 操作人未关联 Stoka 本地账号')
  }

  const result = await pool.query<{ id: string }>('select id from users where auth_user_id = $1', [normalized])

  const actorUserId = result.rows[0]?.id

  if (!actorUserId) {
    forbidden('PassAuth 操作人未关联 Stoka 本地账号')
  }

  return actorUserId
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
    const actorUserId = await actorUserIdForAuthUserId(client, input.actorAuthUserId)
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
      userId: actorUserId,
      actionType,
      objectType,
      objectId: updatedUser.id,
      oldValue: toProfile(oldValue),
      newValue: objectType === 'user_module_permissions'
        ? { mode: 'role-only', role: updatedUser.role }
        : toProfile(updatedUser),
      reason: `PassAuth adapter role update by ${input.actorAuthUserId}`,
    })

    return updatedUser
  })
}

export function createPlatformAdminRoutes(internalPlatformToken: string) {
  const router = Router()

  router.use(requireInternalToken(internalPlatformToken))

  router.get('/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      response.json({ profile: toProfile(await findUserByAuthUserId(request.pool, request.params.authUserId)) })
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

      response.json({ profile: toProfile(updatedUser) })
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

      response.json({ profile: toProfile(updatedUser) })
    } catch (error) {
      next(error)
    }
  })

  return router
}
