import path from 'path'
import { fileURLToPath } from 'url'
import cookieParser from 'cookie-parser'
import express, { type NextFunction, type Request, type Response } from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import { env } from './env'
import { createPool } from './db/client'
import type { Queryable } from './shared/types'
import { HttpError } from './shared/errors'
import { loadCurrentUser } from './modules/auth/permissions'
import { createAuthRoutes } from './modules/auth/authRoutes'
import { createMasterDataRoutes } from './modules/masterData/masterDataRoutes'
import { createParameterRoutes } from './modules/parameters/parameterRoutes'
import { createDemandRoutes } from './modules/demand/demandRoutes'
import { createInventoryRoutes } from './modules/inventory/inventoryRoutes'
import { createShipmentRoutes } from './modules/shipment/shipmentRoutes'
import { createCalculationRoutes } from './modules/calculation/calculationRoutes'
import { createBackupRoutes } from './modules/backup/backupRoutes'
import { createUserRoutes } from './modules/users/userRoutes'
import { createOperationLogRoutes } from './modules/operationLog/operationLogRoutes'

type CreateAppOptions = {
  authBridgeSecret?: string
  pool?: Queryable
  useMemorySession?: boolean
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  const pool = options.pool ?? createPool()
  const PgSession = connectPgSimple(session)
  const authBridgeSecret = options.authBridgeSecret ?? env.AUTH_BRIDGE_SECRET

  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1)
  }

  app.use(express.json())
  app.use(cookieParser())
  app.use((request, _response, next) => {
    request.pool = pool
    next()
  })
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

  app.get('/api/health', (_request, response) => {
    response.json({ ok: true })
  })
  app.use('/api', createAuthRoutes(authBridgeSecret))
  app.use('/api', createMasterDataRoutes())
  app.use('/api', createParameterRoutes())
  app.use('/api', createDemandRoutes())
  app.use('/api', createInventoryRoutes())
  app.use('/api', createShipmentRoutes())
  app.use('/api', createCalculationRoutes())
  app.use('/api', createBackupRoutes())
  app.use('/api', createUserRoutes())
  app.use('/api', createOperationLogRoutes())
  app.use('/api', (_request, response) => {
    response.status(404).json({ message: '接口不存在' })
  })

  const dirname = path.dirname(fileURLToPath(import.meta.url))
  const distPath = path.resolve(dirname, '../dist')
  app.use(express.static(distPath))
  app.get(/.*/, (_request, response, next) => {
    if (env.NODE_ENV !== 'production') {
      next()
      return
    }
    response.sendFile(path.join(distPath, 'index.html'))
  })

  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    void next
    if (error instanceof HttpError) {
      response.status(error.status).json({ message: error.message })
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
