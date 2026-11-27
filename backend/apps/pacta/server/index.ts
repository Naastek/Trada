import { mkdirSync } from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import {
  assertStrongProductionSecret,
  isProductionLikeEnvironment,
  parsePlatformAuthMode,
  parsePlatformAuthVerifyUrl,
} from '@trada/shared/moduleAccess'
import { defaultModuleInternalBaseUrl, localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'
import { createRicherContractRecognitionClient } from '@trada/core-db'
import { closePdfRenderer } from '@trada/logistics-pdf-renderer'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const isProduction = isProductionLikeEnvironment(process.env.NODE_ENV)
const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
if (isProduction) {
  assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)
}

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? TRADA_LOCAL_PORTS.pacta)
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be a valid TCP port')
}

const databaseUrl = process.env.DATABASE_URL?.trim()
if (!databaseUrl) {
  throw new Error('Pacta 需要配置 DATABASE_URL 连接核心 PostgreSQL 数据库')
}

const storageDir = path.resolve(process.env.PACTA_STORAGE_DIR?.trim() || './data/pacta-files')
mkdirSync(storageDir, { recursive: true })

const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (isProduction && platformAuthMode !== 'required') {
  throw new Error('生产环境 Pacta 仅支持 PassAuth required 模式')
}

const platformAuthVerifyUrl =
  platformAuthMode === 'required'
    ? parsePlatformAuthVerifyUrl(
        process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(TRADA_LOCAL_PORTS.passauth),
        platformAuthMode,
      )
    : undefined

const devActorOverride =
  !isProduction && platformAuthMode === 'off'
    ? {
        authUserId: process.env.PACTA_DEV_AUTH_USER_ID?.trim() || 'dev-pacta-admin',
        username: process.env.PACTA_DEV_USERNAME?.trim() || 'pacta-demo',
        displayName: process.env.PACTA_DEV_DISPLAY_NAME?.trim() || '演示管理员',
        isPlatformAdmin: true,
        role: 'admin' as const,
      }
    : undefined

const pool = new pg.Pool({ connectionString: databaseUrl })
const store = new PactaStore(pool)
await store.init()

const folioStorageDir = process.env.FOLIO_STORAGE_DIR?.trim() ? path.resolve(process.env.FOLIO_STORAGE_DIR.trim()) : undefined
const contractRecognitionClient = createRicherContractRecognitionClient({
  internalBaseUrl: process.env.RICHER_INTERNAL_API_BASE_URL?.trim() || defaultModuleInternalBaseUrl('richer'),
  internalToken,
})

const app = createPactaApp(store, {
  storageDir,
  ...(folioStorageDir ? { folioStorageDir } : {}),
  contractRecognitionClient,
  internalToken,
  platformAuthMode,
  platformAuthVerifyUrl,
  platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
  ...(devActorOverride ? { authOverride: devActorOverride } : {}),
})

const server = app.listen(port, host, () => {
  console.log(`Pacta API listening on http://${host}:${port}`)
})

let closing = false
function shutdown() {
  if (closing) return
  closing = true
  server.close(() => {
    void Promise.allSettled([closePdfRenderer(), store.close()]).finally(() => process.exit(0))
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
