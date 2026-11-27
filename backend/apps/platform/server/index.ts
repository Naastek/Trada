import { createCapabilityAdminClient } from './capabilityAdminClient.js'
import { hashPassword } from './auth/password.js'
import { createFeishuIdentityStore } from '@trada/feishu-identity/store'
import { loadFeishuIngressFromEnvironment } from '@trada/feishu-ingress'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'
import { createHttpModuleAdminClient, createModuleConnectionDiagnostics } from './moduleAdminClient.js'

const config = loadPlatformConfig()
// A missing path keeps ingress absent. An explicitly configured invalid path
// must fail startup before PassAuth can accept requests.
const feishuIngress = loadFeishuIngressFromEnvironment()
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
  feishuIngress: feishuIngress?.router,
  internalToken: config.internalToken,
  sessionCookieName: config.sessionCookieName,
  sessionCookiePath: config.sessionCookiePath,
  secureSessionCookie: config.secureSessionCookie,
  trustProxy: config.trustProxy,
  capabilityAdminClient: createCapabilityAdminClient({ internalToken: config.internalToken }),
  moduleAdminClient: createHttpModuleAdminClient({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    richerBaseUrl: config.richerInternalBaseUrl,
    pactaBaseUrl: config.pactaInternalBaseUrl,
    internalToken: config.internalToken,
  }),
  moduleConnectionDiagnostics: createModuleConnectionDiagnostics({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    richerBaseUrl: config.richerInternalBaseUrl,
    pactaBaseUrl: config.pactaInternalBaseUrl,
    internalToken: config.internalToken,
  }),
})

const server = app.listen(config.port, config.host, () => {
  console.log(`PassAuth server listening at http://${config.host}:${config.port}`)
})

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await feishuIngress?.stopAccepting()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  } catch (error) {
    console.error('PassAuth shutdown failed', error)
    process.exitCode = 1
  } finally {
    try {
      feishuIdentity?.close()
    } catch (error) {
      console.error('PassAuth feishu identity close failed', error)
      process.exitCode = 1
    }
    try {
      repository.close()
    } catch (error) {
      console.error('PassAuth repository close failed', error)
      process.exitCode = 1
    }
  }
}
process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })
