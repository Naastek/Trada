import { mkdirSync } from 'node:fs'
import pg from 'pg'
import { assertStrongProductionSecret, isProductionLikeEnvironment, parsePlatformAuthMode, parsePlatformAuthVerifyUrl } from '@trada/shared/moduleAccess'
import { defaultModuleInternalBaseUrl, localHttpOrigin } from '@trada/shared/runtimeTopology'
import { createRicherContractRecognitionClient } from '@trada/core-db'

import { createCoreFolioApp } from './createCoreApp.js'
import { createTaskAssigneeDirectory } from './taskAssignees.js'
import { loadLabelToken } from './labelToken.js'
import { PostgresFolioRepository } from './postgresRepository.js'
import { resolveFolioStorageDir } from './storagePath.js'

const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV)) assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? 8797)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port')

const databaseUrl = process.env.DATABASE_URL?.trim()
if (!databaseUrl) throw new Error('Folio 需要配置 DATABASE_URL 连接核心 PostgreSQL 数据库')

const storageDir = resolveFolioStorageDir(process.env, import.meta.url)
mkdirSync(storageDir, { recursive: true })

const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (platformAuthMode !== 'required') throw new Error('Folio 仅支持 PassAuth required 模式')
const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(5176), platformAuthMode)
const labelToken = loadLabelToken(process.env)

const pool = new pg.Pool({ connectionString: databaseUrl })
const repository = new PostgresFolioRepository(pool, { storageDir })
await repository.init()

const accountDirectory = platformAuthVerifyUrl
  ? createTaskAssigneeDirectory({ platformBaseUrl: platformAuthVerifyUrl, internalToken })
  : undefined

const contractRecognitionClient = createRicherContractRecognitionClient({
  internalBaseUrl: process.env.RICHER_INTERNAL_API_BASE_URL?.trim() || defaultModuleInternalBaseUrl('richer'),
  internalToken,
})

const app = createCoreFolioApp(repository, {
  internalToken,
  labelToken,
  platformAuthMode,
  platformAuthVerifyUrl,
  platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session',
  contractRecognitionClient,
  ...(accountDirectory ? { actorDirectory: accountDirectory } : {}),
})

const server = app.listen(port, host, () => {
  console.log(`Folio Core PG API listening on http://${host}:${port}`)
})

let closing = false
function shutdown() {
  if (closing) return
  closing = true
  server.close(() => {
    void repository.close().finally(() => process.exit(0))
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
