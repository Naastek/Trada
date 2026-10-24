import type { Request } from 'express'
import { z } from 'zod'
import { permissionDebugCookieName, type PlatformAuthMode } from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS, withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import { unauthorized } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { getUserCustomerPreferences } from '../userPreferences/userPreferencesService.js'
import { authenticateUser, findActiveUserByUsername } from './authService.js'
import { createAuthBridgeToken, verifyAuthBridgeToken } from './authBridge.js'
import {
  defaultPermissionKeysForRole,
  getUserPermissionOverrides,
  resolveEffectivePermissionKeys,
} from './permissions.js'

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
})

const bridgeLoginSchema = z.object({
  token: z.string().min(1),
})

async function modulePermissionsForCurrentUser(
  request: Pick<Request, 'pool' | 'currentUser'> & { currentUser: NonNullable<Request['currentUser']> },
) {
  const user = request.currentUser
  const overrides = await getUserPermissionOverrides(request.pool, user.id)
  const locked = user.isPlatformAdmin === true

  return {
    mode: 'role-overrides',
    role: user.role,
    locked,
    defaultPermissionKeys: defaultPermissionKeysForRole(user.role),
    overrides,
    effectivePermissionKeys: resolveEffectivePermissionKeys(user.role, overrides, { locked }),
  }
}

export function createAuthRoutes(
  authBridgeSecret: string,
  platformAuthMode: PlatformAuthMode = 'bridge',
  {
    sessionCookieName = 'stoka_session',
    sessionCookiePath = '/',
  }: {
    sessionCookieName?: string
    sessionCookiePath?: string
  } = {},
) {
  const router = createMutationAwareRouter()

  router.post('/auth/login', async (request, response, next) => {
    try {
      if (platformAuthMode === 'required') {
        response.status(403).json({ message: 'Stoka 已启用 PassAuth 登录' })
        return
      }

      const input = loginSchema.parse(request.body)
      const user = await authenticateUser(request.pool, input.username, input.password)
      request.session.userId = user.id
      response.json({ user })
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/bridge-login', async (request, response, next) => {
    try {
      if (platformAuthMode === 'required') {
        response.status(403).json({ message: 'Stoka 已启用 PassAuth 登录' })
        return
      }

      const input = bridgeLoginSchema.parse(request.body)
      let username = ''

      try {
        username = verifyAuthBridgeToken(input.token, authBridgeSecret, 'stoka').username
      } catch {
        unauthorized('登录桥接已失效，请重新登录')
      }

      const user = await findActiveUserByUsername(request.pool, username)

      if (!user) {
        unauthorized('账号不存在')
      }

      request.session.userId = user.id
      response.json({
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          role: user.role,
        },
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/auth/switch-token', (request, response, next) => {
    try {
      if (!request.currentUser) {
        unauthorized()
      }
      const target = request.query.target

      if (target !== 'formdesk') {
        response.status(400).json({ message: '无效目标系统' })
        return
      }

      response.json({
        token: createAuthBridgeToken(
          { target, username: request.currentUser.username },
          authBridgeSecret,
        ),
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/logout', async (request, response, next) => {
    try {
      await new Promise<void>((resolve, reject) => {
        request.session.destroy((error) => {
          if (error) {
            reject(error)
            return
          }
          resolve()
        })
      })
      response.clearCookie(sessionCookieName, { path: sessionCookiePath })
      response.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  router.delete('/auth/permission-debug', (_request, response) => {
    response.clearCookie(permissionDebugCookieName('stoka'), { path: withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.stoka) })
    response.json({ ok: true })
  })

  router.get('/me', async (request, response, next) => {
    try {
      if (!request.currentUser) {
        response.json({ user: null })
        return
      }
      const preferences = await getUserCustomerPreferences(request.pool, request.currentUser.id)
      const modulePermissions = await modulePermissionsForCurrentUser({
        pool: request.pool,
        currentUser: request.currentUser,
      })
      response.json({
        user: {
          ...request.currentUser,
          authUserId: request.platformAuth?.accountId ?? null,
          modulePermissions,
          customerScope: preferences.customerScope,
          defaultCustomerId: preferences.defaultCustomerId,
          defaultAllCustomers: preferences.defaultAllCustomers,
          responsibleCustomerIds: preferences.responsibleCustomerIds,
          defaultCustomerIds: preferences.defaultCustomerIds,
          defaultPlanModel: preferences.defaultPlanModel,
          defaultManagedCustomerIds: preferences.defaultManagedCustomerIds,
          defaultManagedCustomers: preferences.defaultManagedCustomers,
        },
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
