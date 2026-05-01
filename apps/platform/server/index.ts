import { hashPassword } from './auth/password.js'
import { createApp } from './createApp.js'
import { createRepository } from './db/repository.js'
import { ensurePlatformRuntimeDirectories, loadPlatformConfig } from './env.js'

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
})

app.listen(config.port, config.host, () => {
  console.log(`PassAuth server listening at http://${config.host}:${config.port}`)
})
