import { getTradaApp } from '@trada/shared/appManifest'
import { authorizePassAuthPreviewRequest } from '@trada/backend-kit/passauthRequest'
import { READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import { createPersonalPlanRoutes } from './modules/customerPlan/personalPlanRoutes.js'
import { withPersonalPlanView } from './modules/customerPlan/personalPlanView.js'
import { createDataEventRoutes } from './modules/dataEvents/dataEvents.js'
import { existsSync } from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import cookieParser from 'cookie-parser'
import express, { type NextFunction, type Request, type Response } from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import {
  createPlatformModuleAccessVerifier,
  isProductionLikeEnvironment,
  normalizePlatformModuleAccessError,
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
import { completeMutationRequest } from './shared/mutationHandlerCompletion.js'
import { runWithPermissionDebug } from './shared/permissionDebug.js'
import { loadCurrentUser } from './modules/auth/permissions.js'
import { createAuthRoutes } from './modules/auth/authRoutes.js'
import { findActiveUserByAuthUserId, findActiveUserByUsername } from './modules/auth/authService.js'
import {
  assertPlatformSessionCanMutate,
  fingerprintPlatformSessionToken,
} from './modules/auth/platformSessionReauth.js'
import { createUserPreferencesRoutes } from './modules/userPreferences/userPreferencesRoutes.js'
import { createMasterDataRoutes } from './modules/masterData/masterDataRoutes.js'
import { createParameterRoutes } from './modules/parameters/parameterRoutes.js'
import { createCustomerPlanRoutes } from './modules/customerPlan/customerPlanRoutes.js'
import { createInventoryRoutes } from './modules/inventory/inventoryRoutes.js'
import { createInventoryMatrixRoutes } from './modules/inventory/inventoryMatrixRoutes.js'
import { createShipmentRoutes } from './modules/shipment/shipmentRoutes.js'
import { createBusinessCalendarRoutes } from './modules/businessCalendar/businessCalendarRoutes.js'
import { createCalculationRoutes } from './modules/calculation/calculationRoutes.js'
import { createCoverageRoutes } from './modules/coverage/coverageRoutes.js'
import { createActualPickupRoutes } from './modules/actualPickup/actualPickupRoutes.js'
import { createPlanOrderComparisonRoutes } from './modules/planOrderComparison/planOrderComparisonRoutes.js'
import { createPlanAnalysisRoutes } from './modules/planAnalysis/planAnalysisRoutes.js'
import { createInspectionRoutes } from './modules/inspection/inspectionRoutes.js'
import { createDynamicInventoryRoutes } from './modules/inspection/dynamicInventoryRoutes.js'
import { createWarehouseInventoryRoutes } from './modules/warehouseInventory/warehouseInventoryRoutes.js'
import { createBackupRoutes, rejectMutatingRoutesDuringRestore } from './modules/backup/backupRoutes.js'
import {
  createRestoreMaintenanceBarrier,
  type RestoreMaintenanceBarrier,
} from './modules/backup/restoreMaintenanceBarrier.js'
import {
  nodeCronBackupScheduler,
  startBackupScheduler,
  type BackupScheduler,
} from './modules/backup/backupScheduler.js'
import {
  runAutomaticBackupCycle,
  type AutomaticBackupLock,
  type BackupCreationOptions,
  type BackupFileIo,
} from './modules/backup/backupService.js'
import { createOperationLogRoutes } from './modules/operationLog/operationLogRoutes.js'
import { createPlatformAdminRoutes } from './modules/platformAdminRoutes.js'
import type { FeishuDailySyncScheduler } from './modules/feishuSync/feishuDailySyncScheduler.js'
import type {
  FeishuInventoryRuntime,
} from './modules/feishuSheets/feishuInventorySettings.js'

type CreateAppOptions = {
  authBridgeSecret?: string
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalPlatformToken?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  backupAutomaticLock?: AutomaticBackupLock
  backupDirectory?: string
  backupFileIo?: BackupFileIo
  backupNow?: () => Date
  backupRetentionDays?: number
  backupScheduler?: BackupScheduler
  feishuDailySyncScheduler?: FeishuDailySyncScheduler
  frontendDistPath?: string
  pool?: Queryable
  restoreMaintenanceBarrier?: RestoreMaintenanceBarrier
  runtimeEnvironment?: string
  useMemorySession?: boolean
  feishuInventoryRuntime?: Pick<Partial<FeishuInventoryRuntime>, 'readWorkbook' | 'credentialsRuntime'>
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

function isMutatingRequest(request: Request): boolean {
  return request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS'
}

function isAuthenticationRecoveryPath(path: string): boolean {
  return path === '/auth/logout' ||
    path === '/auth/permission-debug' ||
    path === '/auth/login' ||
    path === '/auth/bridge-login'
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
  app.disable('x-powered-by')
  const pool = options.pool ?? createPool()
  const PgSession = connectPgSimple(session)
  const authBridgeSecret = options.authBridgeSecret ?? env.AUTH_BRIDGE_SECRET
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode ?? env.PLATFORM_AUTH_MODE)
  const platformAuthVerifyUrl = options.platformAuthVerifyUrl ?? env.PLATFORM_AUTH_VERIFY_URL
  const platformSessionCookieName = options.platformSessionCookieName ?? env.PLATFORM_SESSION_COOKIE_NAME
  const internalPlatformToken = options.internalPlatformToken ?? env.TRADA_INTERNAL_TOKEN
  const runtimeEnvironment = options.runtimeEnvironment ?? env.NODE_ENV
  const verifyPlatformAccess = options.verifyPlatformAccess ?? (
    platformAuthVerifyUrl
      ? createPlatformModuleAccessVerifier({
          endpointBaseUrl: platformAuthVerifyUrl,
          sessionCookieName: platformSessionCookieName,
        })
      : undefined
  )
  const backupOptions: BackupCreationOptions = {
    ...(options.backupDirectory ? { directory: options.backupDirectory } : {}),
    ...(options.backupFileIo ? { io: options.backupFileIo } : {}),
    ...(options.backupNow ? { now: options.backupNow } : {}),
  }
  const restoreMaintenanceBarrier = options.restoreMaintenanceBarrier ?? createRestoreMaintenanceBarrier(pool)
  const scheduledTasks: Array<{ stop?: () => void | Promise<void> }> = []
  const backupScheduler = options.backupScheduler ?? (env.NODE_ENV === 'test' ? undefined : nodeCronBackupScheduler)
  if (backupScheduler) {
    scheduledTasks.push(startBackupScheduler({
      scheduler: backupScheduler,
      expression: env.BACKUP_CRON,
      run: async () => {
        await runAutomaticBackupCycle(pool, {
          ...backupOptions,
          retentionDays: options.backupRetentionDays ?? env.BACKUP_RETENTION_DAYS,
          ...(options.backupAutomaticLock ? { lock: options.backupAutomaticLock } : {}),
        })
      },
    }))
  }
  app.locals.stopBackgroundTasks = async () => {
    await Promise.allSettled(scheduledTasks.map((task) => task.stop?.()))
  }

  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1)
  }

  app.use(express.json())
  app.use(cookieParser())
  app.use((request, _response, next) => {
    request.pool = pool
    next()
  })
  app.use(rejectMutatingRoutesDuringRestore(restoreMaintenanceBarrier))
  app.use(
    session({
      name: env.SESSION_COOKIE_NAME,
      store: options.useMemorySession
        ? undefined
        : new PgSession({
            conString: env.DATABASE_URL,
            schemaName: env.STOKA_DB_SCHEMA,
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
  app.use('/api', async (request, response, next) => {
    if (isRetiredApiPath(request.path)) {
      response.status(404).json({ message: '接口不存在' })
      await completeMutationRequest(request)
      return
    }
    next()
  })
  app.use('/api', async (request, response, next) => {
    try {
      if (platformAuthMode === 'off' || request.path === '/health') {
        next()
        return
      }

      if (request.path === '/auth/permission-debug' || request.path === '/auth/logout') {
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
        ...(request.cookies?.[READ_ONLY_PREVIEW_COOKIE] ? { previewToken: String(request.cookies?.[READ_ONLY_PREVIEW_COOKIE]) } : {}),
      })
      authorizePassAuthPreviewRequest({ access, moduleKey: 'stoka', method: request.method, expectedPreviewId: request.get('x-trada-preview-id'), hasPreviewToken: Boolean(request.cookies?.[READ_ONLY_PREVIEW_COOKIE]), read: readonlyPreviewRead(request.path), createHttpError: (status, message) => new HttpError(status, message) })
      if (access.readonlyPreview && request.get('x-stoka-plan-view')) throw new HttpError(403, '只读模拟不能叠加其他用户视图')
      if (access.readonlyPreview && !await findActiveUserByAuthUserId(request.pool, access.readonlyPreview.actor.accountId)) throw new HttpError(403, '当前管理员尚未开通 Stoka，不能模拟此应用')
      const user = platformAuthMode === 'required'
        ? await findActiveUserByAuthUserId(request.pool, access.accountId)
        : await findActiveUserByUsername(request.pool, access.username)

      if (!user) {
        throw new HttpError(403, 'Stoka 本地账号不存在或已停用')
      }

      if (platformAuthMode === 'required') {
        const sessionFingerprint = fingerprintPlatformSessionToken(platformSessionToken)
        request.platformAuth = {
          accountId: access.accountId,
          sessionFingerprint,
        }
        if (!access.readonlyPreview && isMutatingRequest(request) && !isAuthenticationRecoveryPath(request.path)) {
          await assertPlatformSessionCanMutate(request.pool, sessionFingerprint)
        }
      }

      if (access.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
      request.currentUser = {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: access.isPlatformAdmin === true ? 'admin' : user.role,
        isPlatformAdmin: access.isPlatformAdmin === true,
        ...(access.roleLabel ? { roleLabel: access.roleLabel } : {}),
        ...(access.permissionDebug ? { permissionDebug: access.permissionDebug } : {}),
        ...(access.readonlyPreview ? { readonlyPreview: access.readonlyPreview } : {}),
      }
      if (access.permissionDebug) {
        runWithPermissionDebug(access.permissionDebug, next)
        return
      }
      next()
    } catch (error) {
      const authError = error instanceof HttpError ? error : normalizePlatformModuleAccessError(error)
      const bridgeStatus =
        platformAuthMode === 'bridge' && !isLocalAuthCompatibilityPath(request.path)
          ? bridgeAuthErrorStatus(authError)
          : null
      if (bridgeStatus) {
        next(new HttpError(bridgeStatus, authError.message))
        return
      }

      if (platformAuthMode !== 'required' && !request.cookies?.[READ_ONLY_PREVIEW_COOKIE]) {
        next()
        return
      }
      next(authError instanceof HttpError ? authError : new HttpError(authError.status, authError.message))
    }
  })

  const appDefinition = getTradaApp('stoka')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled, ok: true })
  })
  app.use('/api', withPersonalPlanView)
  app.use('/api', createPersonalPlanRoutes())
  app.use('/api', createDataEventRoutes())
  app.use('/api', createAuthRoutes(authBridgeSecret, platformAuthMode, {
    sessionCookieName: env.SESSION_COOKIE_NAME,
    sessionCookiePath: env.SESSION_COOKIE_PATH,
  }))
  app.use('/api', createUserPreferencesRoutes())
  app.use('/api', createMasterDataRoutes())
  app.use('/api', createParameterRoutes())
  app.use('/api', createCustomerPlanRoutes())
  app.use('/api', createInventoryRoutes())
  app.use('/api', createInventoryMatrixRoutes())
  app.use('/api', createShipmentRoutes())
  app.use('/api', createBusinessCalendarRoutes())
  app.use('/api', createCalculationRoutes())
  app.use('/api', createCoverageRoutes())
  app.use('/api', createWarehouseInventoryRoutes())
  app.use('/api', createActualPickupRoutes())
  app.use('/api', createPlanOrderComparisonRoutes())
  app.use('/api', createPlanAnalysisRoutes())
  app.use('/api', createInspectionRoutes())
  app.use('/api', createDynamicInventoryRoutes())
  app.use('/api', createBackupRoutes(backupOptions, restoreMaintenanceBarrier))
  app.use('/api', createOperationLogRoutes())
  for (const retiredPath of ['/feishu-inventory', '/feishu-inventory/{*path}', '/feishu-sync/manual', '/warehouses/:id/feishu-mappings/{*path}']) {
    app.all(`/api${retiredPath}`, async (request, response) => {
      response.status(410).json({ code: 'WEB_MATRIX_ONLY', message: '库存与船期已迁入网页矩阵录入，飞书库存同步与映射接口已停用' })
      await completeMutationRequest(request)
    })
  }
  app.use('/api', async (request, response) => {
    response.status(404).json({ message: '接口不存在' })
    await completeMutationRequest(request)
  })

  const distPath = resolveClientDistPath(import.meta.url, options.frontendDistPath ?? env.FRONTEND_DIST_PATH)
  const PRECOMPRESSED_ASSET_TYPES: Record<string, string> = {
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.cjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
  }
  app.use((request, response, next) => {
    if ((request.method !== 'GET' && request.method !== 'HEAD') || !request.path.startsWith('/assets/') || request.path.endsWith('.gz')) {
      next()
      return
    }
    const acceptEncoding = String(request.headers['accept-encoding'] ?? '')
    if (!/\bgzip\b/i.test(acceptEncoding)) {
      next()
      return
    }
    const ext = path.extname(request.path).toLowerCase()
    const contentType = PRECOMPRESSED_ASSET_TYPES[ext]
    if (!contentType) {
      next()
      return
    }
    const candidate = path.resolve(distPath, `.${request.path}.gz`)
    if (!candidate.startsWith(`${path.resolve(distPath, 'assets')}${path.sep}`) || !existsSync(candidate)) {
      next()
      return
    }
    response.setHeader('Content-Encoding', 'gzip')
    response.setHeader('Content-Type', contentType)
    response.vary('Accept-Encoding')
    request.url = `${request.path}.gz${request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : ''}`
    next()
  })
  app.use(express.static(distPath, {
    setHeaders: (response, filePath) => {
      const filename = path.basename(filePath)
      if (filename === 'release-metadata.json' || filename === 'index.html') {
        response.setHeader('Cache-Control', 'no-cache')
      }
    },
  }))
  app.get(/.*/, (_request, response, next) => {
    if (!isProductionLikeEnvironment(runtimeEnvironment)) {
      next()
      return
    }
    response.setHeader('Cache-Control', 'no-cache')
    response.sendFile(path.join(distPath, 'index.html'))
  })

  app.use(async (request, response, next) => {
    if (!isMutatingRequest(request)) {
      next()
      return
    }
    response.status(404).json({ message: '接口不存在' })
    await completeMutationRequest(request)
  })

  app.use(async (error: unknown, request: Request, response: Response, next: NextFunction) => {
    void next
    try {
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
    } finally {
      await completeMutationRequest(request)
    }
  })

  return app
}
