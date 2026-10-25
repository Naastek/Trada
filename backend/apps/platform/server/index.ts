import { hashPassword } from './auth/password.js'
import { createFeishuIdentityStore } from '@trada/feishu-identity/store'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'
import { createHttpModuleAdminClient, createModuleConnectionDiagnostics } from './moduleAdminClient.js'

const config = loadPlatformConfig()
ensurePlatformRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })
// Explicit activation and a separate database are required; no auth database migration.
const identityPath = process.env.TRADA_FEISHU_IDENTITY_ENABLED === '1' ? process.env.FEISHU_IDENTITY_SQLITE_PATH?.trim() : undefined
if (process.env.TRADA_FEISHU_IDENTITY_ENABLED === '1' && !identityPath) throw new Error('Shared identity requires FEISHU_IDENTITY_SQLITE_PATH')
if (identityPath && resolve(identityPath) === resolve(config.sqlitePath)) throw new Error('Shared identity must use an independent database')
if (identityPath) mkdirSync(dirname(resolve(identityPath)),{recursive:true})
const feishuIdentity=identityPath?createFeishuIdentityStore(resolve(identityPath), { requireExisting: process.env.NODE_ENV === 'production' }):undefined

if (config.initialAdminPassword) {
  const bootstrap = repository.bootstrapInitialAdmin({
    username: config.initialAdminUsername,
    passwordHash: hashPassword(config.initialAdminPassword),
  })

  if (bootstrap.outcome === 'skipped_nonempty') {
    console.warn('PassAuth initial-admin bootstrap skipped because the account database is not empty')
  }
}

const app = createApp(repository, {
  feishuIdentity,
  internalToken: config.internalToken,
  sessionCookieName: config.sessionCookieName,
  sessionCookiePath: config.sessionCookiePath,
  secureSessionCookie: config.secureSessionCookie,
  trustProxy: config.trustProxy,
  moduleAdminClient: createHttpModuleAdminClient({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    richerBaseUrl: config.richerInternalBaseUrl,
    internalToken: config.internalToken,
  }),
  moduleConnectionDiagnostics: createModuleConnectionDiagnostics({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    richerBaseUrl: config.richerInternalBaseUrl,
    internalToken: config.internalToken,
  }),
})

app.listen(config.port, config.host, () => {
  console.log(`PassAuth server listening at http://${config.host}:${config.port}`)
})
