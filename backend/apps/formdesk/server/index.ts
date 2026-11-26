import pg from 'pg'
import { assertCoreFolioReadable } from './coreFolioReader.js'
import { createApp } from './createApp.js'
import { closePdfRenderer } from './documentPdfRenderer.js'
import { startPactaExportSyncWorker } from './pactaExportSync.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { fetchPassAuthFormDeskUsers } from './passauthUsers.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath, evidenceDeduplicationEnabled: config.evidenceDeduplicationEnabled })
const corePool = config.coreDatabaseUrl ? new pg.Pool({ connectionString: config.coreDatabaseUrl }) : undefined
if (corePool) {
  await assertCoreFolioReadable(corePool)
}
const app = createApp(repository, {
  authBridgeSecret: config.authBridgeSecret,
  internalPlatformToken: config.internalPlatformToken,
  corePool,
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
})

const server = app.listen(config.port, config.host, () => {
  console.log(`FormDesk 制单台 API listening on http://${config.host}:${config.port}`)
})

const pactaSyncWorker = startPactaExportSyncWorker({ repository, corePool })

let isShuttingDown = false

function shutdown() {
  if (isShuttingDown) {
    return
  }

  isShuttingDown = true
  pactaSyncWorker.stop()
  server.close(() => {
    void (async () => {
      try {
        await closePdfRenderer()
      } finally {
        await corePool?.end().catch(() => {})
        repository.close()
        process.exit(0)
      }
    })()
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
