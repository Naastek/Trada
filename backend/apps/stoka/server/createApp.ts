import path from 'path'
import { fileURLToPath } from 'url'
import cookieParser from 'cookie-parser'
import express, { type NextFunction, type Request, type Response } from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import {
  createPlatformModuleAccessVerifier,
  parsePlatformAuthMode,
  permissionDebugCookieName,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'
import { tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import { env } from './env.js'
import { createPool } from './db/client.js'
import type { Queryable } from './shared/types.js'
import { HttpError } from './shared/errors.js'
import { loadCurrentUser } from './modules/auth/permissions.js'
import { createAuthRoutes } from './modules/auth/authRoutes.js'
import { findActiveUserByAuthUserId, findActiveUserByUsername } from './modules/auth/authService.js'
import { createUserPreferencesRoutes } from './modules/userPreferences/userPreferencesRoutes.js'
import { createMasterDataRoutes } from './modules/masterData/masterDataRoutes.js'
import { createParameterRoutes } from './modules/parameters/parameterRoutes.js'
import { createCustomerPlanRoutes } from './modules/customerPlan/customerPlanRoutes.js'
import { createInventoryRoutes } from './modules/inventory/inventoryRoutes.js'
import { createShipmentRoutes } from './modules/shipment/shipmentRoutes.js'
import { createBusinessCalendarRoutes } from './modules/businessCalendar/businessCalendarRoutes.js'
import { createCalculationRoutes } from './modules/calculation/calculationRoutes.js'
import { createCoverageRoutes } from './modules/coverage/coverageRoutes.js'
import { createActualPickupRoutes } from './modules/actualPickup/actualPickupRoutes.js'
import { createPlanOrderComparisonRoutes } from './modules/planOrderComparison/planOrderComparisonRoutes.js'
import { createInspectionRoutes } from './modules/inspection/inspectionRoutes.js'
import { createWarehouseInventoryRoutes } from './modules/warehouseInventory/warehouseInventoryRoutes.js'
import { createBackupRoutes, rejectMutatingRoutesDuringRestore } from './modules/backup/backupRoutes.js'
import { createOperationLogRoutes } from './modules/operationLog/operationLogRoutes.js'
import { createPlatformAdminRoutes } from './modules/platformAdminRoutes.js'

type CreateAppOptions = {
  authBridgeSecret?: string
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalPlatformToken?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  pool?: Queryable
  useMemorySession?: boolean
}

function statusFromError(error: unknown): number {
  if (error instanceof HttpError) {
    return error.status
  }

  if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
    return [400, 401, 403, 404, 503].includes(error.status) ? error.status : 500
  }

  return 401
}

function bridgeAuthErrorStatus(error: unknown): number | null {
  const status =
    error instanceof HttpError
      ? error.status
      : typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : null

  return status === 401 || status === 403 ? status : null
}

function shouldRecoverBrowserAuthNavigation(request: Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

function isLocalAuthCompatibilityPath(path: string): boolean {
  return path === '/auth/login' || path === '/auth/bridge-login'
}

function isRetiredApiPath(path: string): boolean {
  return path === '/users' ||
    path.startsWith('/users/') ||
    path === '/coverage/board' ||
    path === '/coverage/matrix' ||
    path === '/coverage/cell' ||
    path === '/snapshots' ||
    path.startsWith('/snapshots/') ||
    path === '/calculation/result' ||
    path === '/quotas' ||
    path.startsWith('/quotas/')
}

export function resolveClientDistPath(moduleUrl = import.meta.url, configuredDistPath = env.FRONTEND_DIST_PATH) {
  const trimmedConfiguredDistPath = configuredDistPath?.trim()
  if (trimmedConfiguredDistPath) {
    return path.resolve(trimmedConfiguredDistPath)
  }

  const dirname = path.dirname(fileURLToPath(moduleUrl))
  const relativeDistPath = dirname.endsWith(`${path.sep}dist-server${path.sep}server`)
    ? '../../../../../frontend/apps/stoka/dist'
    : '../../../../frontend/apps/stoka/dist'
  return path.resolve(dirname, relativeDistPath)
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  const pool = options.pool ?? createPool()
  const PgSession = connectPgSimple(session)
  const authBridgeSecret = options.authBridgeSecret ?? env.AUTH_BRIDGE_SECRET
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode ?? env.PLATFORM_AUTH_MODE)
  const platformAuthVerifyUrl = options.platformAuthVerifyUrl ?? env.PLATFORM_AUTH_VERIFY_URL
  const platformSessionCookieName = options.platformSessionCookieName ?? env.PLATFORM_SESSION_COOKIE_NAME
  const internalPlatformToken = options.internalPlatformToken ?? env.TRADA_INTERNAL_TOKEN
  const verifyPlatformAccess = options.verifyPlatformAccess ?? (
    platformAuthVerifyUrl
      ? createPlatformModuleAccessVerifier({
          endpointBaseUrl: platformAuthVerifyUrl,
          sessionCookieName: platformSessionCookieName,
        })
      : undefined
  )

  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1)
  }

  app.use(express.json())
  app.use(cookieParser())
  app.use((request, _response, next) => {
    request.pool = pool
    next()
  })
  app.use(rejectMutatingRoutesDuringRestore())
  app.use(
    session({
      name: env.SESSION_COOKIE_NAME,
      store: options.useMemorySession
        ? undefined
        : new PgSession({
            conString: env.DATABASE_URL,
            createTableIfMissing: true,
          }),
      secret: env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        path: env.SESSION_COOKIE_PATH,
        sameSite: 'lax',
        secure: env.SESSION_COOKIE_SECURE,
      },
    }),
  )
  app.use(loadCurrentUser)
  app.use('/internal', createPlatformAdminRoutes(internalPlatformToken))
  app.use('/api', (request, response, next) => {
    if (isRetiredApiPath(request.path)) {
      response.status(404).json({ message: '接口不存在' })
      return
    }
    next()
  })
  app.use('/api', async (request, _response, next) => {
    try {
      if (platformAuthMode === 'off' || request.path === '/health') {
        next()
        return
      }

      if (request.path === '/auth/permission-debug') {
        next()
        return
      }

      const platformSessionToken = String(request.cookies?.[platformSessionCookieName] ?? '')

      if (!platformSessionToken) {
        if (platformAuthMode === 'required') {
          throw new HttpError(401, '请先登录 PassAuth')
        }
        next()
        return
      }

      if (!verifyPlatformAccess) {
        if (platformAuthMode === 'required') {
          throw new HttpError(503, 'PassAuth 模块访问校验未配置')
        }
        next()
        return
      }

      const access = await verifyPlatformAccess({
        moduleKey: 'stoka',
        sessionToken: platformSessionToken,
        debugToken: String(request.cookies?.[permissionDebugCookieName('stoka')] ?? '') || undefined,
      })
      const user = platformAuthMode === 'required'
        ? await findActiveUserByAuthUserId(request.pool, access.accountId)
        : await findActiveUserByUsername(request.pool, access.username)

      if (!user) {
        throw new HttpError(403, 'Stoka 本地账号不存在或已停用')
      }

      request.currentUser = {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        ...(access.roleLabel ? { roleLabel: access.roleLabel } : {}),
        ...(access.permissionDebug ? { permissionDebug: access.permissionDebug } : {}),
      }
      next()
    } catch (error) {
      const bridgeStatus =
        platformAuthMode === 'bridge' && !isLocalAuthCompatibilityPath(request.path)
          ? bridgeAuthErrorStatus(error)
          : null
      if (bridgeStatus) {
        next(new HttpError(bridgeStatus, error instanceof Error ? error.message : 'PassAuth 校验失败'))
        return
      }

      if (platformAuthMode !== 'required') {
        next()
        return
      }
      next(new HttpError(statusFromError(error), error instanceof Error ? error.message : 'PassAuth 校验失败'))
    }
  })

  app.get('/api/health', (_request, response) => {
    response.json({ ok: true })
  })
  app.use('/api', createAuthRoutes(authBridgeSecret, platformAuthMode))
  app.use('/api', createUserPreferencesRoutes())
  app.use('/api', createMasterDataRoutes())
  app.use('/api', createParameterRoutes())
  app.use('/api', createCustomerPlanRoutes())
  app.use('/api', createInventoryRoutes())
  app.use('/api', createShipmentRoutes())
  app.use('/api', createBusinessCalendarRoutes())
  app.use('/api', createCalculationRoutes())
  app.use('/api', createCoverageRoutes())
  app.use('/api', createWarehouseInventoryRoutes())
  app.use('/api', createActualPickupRoutes())
  app.use('/api', createPlanOrderComparisonRoutes())
  app.use('/api', createInspectionRoutes())
  app.use('/api', createBackupRoutes())
  app.use('/api', createOperationLogRoutes())
  app.use('/api', (_request, response) => {
    response.status(404).json({ message: '接口不存在' })
  })

  const distPath = resolveClientDistPath()
  app.use(express.static(distPath))
  app.get(/.*/, (_request, response, next) => {
    if (env.NODE_ENV !== 'production') {
      next()
      return
    }
    response.sendFile(path.join(distPath, 'index.html'))
  })

  app.use((error: unknown, request: Request, response: Response, next: NextFunction) => {
    void next
    if (error instanceof HttpError) {
      if (shouldRecoverBrowserAuthNavigation(request, error.status)) {
        response.redirect(tradaAuthRecoveryPath('stoka', error.status))
        return
      }
      response.status(error.status).json({ message: error.message, ...(error.details ?? {}) })
      return
    }
    if (error instanceof Error && error.name === 'ZodError') {
      response.status(400).json({ message: error.message })
      return
    }
    console.error(error)
    response.status(500).json({ message: '服务器错误' })
  })

  return app
}
