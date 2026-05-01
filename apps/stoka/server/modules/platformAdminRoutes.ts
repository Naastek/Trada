import { timingSafeEqual } from 'node:crypto'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'

import { HttpError, notFound } from '../shared/errors'
import { logOperation } from './operationLog/operationLogService'
import type { Queryable, Role } from '../shared/types'

const INTERNAL_TOKEN_HEADER = 'x-trada-internal-token'
const roleSchema = z.enum(['admin', 'planner', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
const statusSchema = z.enum(['active', 'inactive'])

const roleUpdateSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: statusSchema.optional(),
  role: roleSchema,
  actorAuthUserId: z.string().optional(),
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
    return null
  }

  const result = await pool.query<{ id: string }>('select id from users where auth_user_id = $1', [normalized])

  return result.rows[0]?.id ?? null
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

async function updateRoleOwnedFields(
  pool: Queryable,
  authUserId: string,
  input: z.infer<typeof roleUpdateSchema>,
  actionType: string,
  objectType = 'user',
) {
  const oldValue = await findUserByAuthUserId(pool, authUserId)
  const nextDisplayName = input.displayName?.trim() || oldValue.display_name
  const nextStatus = input.status ?? oldValue.status

  await pool.query(
    `update users
     set display_name = $2,
         role = $3,
         status = $4,
         updated_at = now()
     where id = $1`,
    [oldValue.id, nextDisplayName, input.role, nextStatus],
  )

  const updatedUser = await findUserByAuthUserId(pool, authUserId)
  const actorUserId = await actorUserIdForAuthUserId(pool, input.actorAuthUserId)

  await logOperation(pool, {
    userId: actorUserId,
    actionType,
    objectType,
    objectId: updatedUser.id,
    oldValue: toProfile(oldValue),
    newValue: objectType === 'user_module_permissions'
      ? { mode: 'role-only', role: updatedUser.role }
      : toProfile(updatedUser),
    reason: input.actorAuthUserId
      ? `PassAuth adapter role update by ${input.actorAuthUserId}`
      : 'PassAuth adapter role update',
  })

  return updatedUser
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
