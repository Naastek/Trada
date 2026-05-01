import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })
const app = createApp(repository, {
  authBridgeSecret: config.authBridgeSecret,
  sessionCookieName: config.sessionCookieName,
  sessionCookiePath: config.sessionCookiePath,
  secureSessionCookie: config.secureSessionCookie,
})

const server = app.listen(config.port, config.host, () => {
  console.log(`FormDesk 制单台 API listening on http://${config.host}:${config.port}`)
})

function shutdown() {
  server.close(() => {
    repository.close()
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
