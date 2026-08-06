import { hashPassword } from './auth/password.js'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'
import { createHttpModuleAdminClient, createModuleConnectionDiagnostics } from './moduleAdminClient.js'

const config = loadPlatformConfig()
ensurePlatformRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })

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
