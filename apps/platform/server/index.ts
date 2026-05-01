import { hashPassword } from './auth/password.js'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'
import { createFormDeskAdapter } from './modules/formdeskAdapter.js'
import { createStokaAdapter } from './modules/stokaAdapter.js'
import type { ModuleAdapters } from './modules/moduleAdapter.js'

const config = loadPlatformConfig()
ensurePlatformRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })
const moduleAdapters: ModuleAdapters = {}

if (config.formdeskInternalBaseUrl && config.internalToken) {
  moduleAdapters.formdesk = createFormDeskAdapter({
    baseUrl: config.formdeskInternalBaseUrl,
    internalToken: config.internalToken,
  })
}

if (config.stokaInternalBaseUrl && config.internalToken) {
  moduleAdapters.stoka = createStokaAdapter({
    baseUrl: config.stokaInternalBaseUrl,
    internalToken: config.internalToken,
  })
}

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
  moduleAdapters,
})

app.listen(config.port, config.host, () => {
  console.log(`PassAuth server listening at http://${config.host}:${config.port}`)
})
