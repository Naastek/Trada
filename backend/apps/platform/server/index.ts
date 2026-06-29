import { hashPassword } from './auth/password.js'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'
import { createHttpModuleAdminClient, createModuleConnectionDiagnostics } from './moduleAdminClient.js'

const config = loadPlatformConfig()
ensurePlatformRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })

const existingInitialAdmin = repository.getAccountByUsername(config.initialAdminUsername)

if (!existingInitialAdmin && config.initialAdminPassword) {
  repository.createAccount({
    username: config.initialAdminUsername,
    passwordHash: hashPassword(config.initialAdminPassword),
    status: 'active',
    isPlatformAdmin: true,
  })
}

const app = createApp(repository, {
  sessionCookieName: config.sessionCookieName,
  sessionCookiePath: config.sessionCookiePath,
  secureSessionCookie: config.secureSessionCookie,
  trustProxy: config.trustProxy,
  moduleAdminClient: createHttpModuleAdminClient({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    internalToken: config.internalToken,
  }),
  moduleConnectionDiagnostics: createModuleConnectionDiagnostics({
    formdeskBaseUrl: config.formdeskInternalBaseUrl,
    stokaBaseUrl: config.stokaInternalBaseUrl,
    sealBaseUrl: config.sealInternalBaseUrl,
    internalToken: config.internalToken,
  }),
})

app.listen(config.port, config.host, () => {
  console.log(`PassAuth server listening at http://${config.host}:${config.port}`)
})
