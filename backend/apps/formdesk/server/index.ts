import { createApp } from './createApp.js'
import { closePdfRenderer } from './documentPdfRenderer.js'
import { createHttpFolioClient, defaultFolioApiBaseUrl } from './folioClient.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { fetchPassAuthFormDeskUsers } from './passauthUsers.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath })
const app = createApp(repository, {
  authBridgeSecret: config.authBridgeSecret,
  internalPlatformToken: config.internalPlatformToken,
  platformAuthMode: config.platformAuthMode,
  platformAuthVerifyUrl: config.platformAuthVerifyUrl,
  platformSessionCookieName: config.platformSessionCookieName,
  sessionCookieName: config.sessionCookieName,
  sessionCookiePath: config.sessionCookiePath,
  secureSessionCookie: config.secureSessionCookie,
  listAssignableUsers: config.platformAuthVerifyUrl
    ? () => fetchPassAuthFormDeskUsers({
        internalToken: config.internalPlatformToken,
        platformAuthVerifyUrl: config.platformAuthVerifyUrl!,
      })
    : undefined,
  folioClient: createHttpFolioClient({ baseUrl: defaultFolioApiBaseUrl() }),
})

const server = app.listen(config.port, config.host, () => {
  console.log(`FormDesk 制单台 API listening on http://${config.host}:${config.port}`)
})

let isShuttingDown = false

function shutdown() {
  if (isShuttingDown) {
    return
  }

  isShuttingDown = true
  server.close(() => {
    void (async () => {
      try {
        await closePdfRenderer()
      } finally {
        repository.close()
        process.exit(0)
      }
    })()
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
