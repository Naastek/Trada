import { createApp } from './createApp.js'
import { ensureDefaultSealAssets } from './defaultAssets.js'
import { createPdfConverter } from './documentConverter.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath, storageDir: config.storageDir })
await ensureDefaultSealAssets(repository, config.seedDemoAssets)
const app = createApp(repository, {
  internalPlatformToken: config.internalPlatformToken,
  pdfConverter: createPdfConverter(config.libreOfficeBin),
  platformAuthMode: config.platformAuthMode,
  platformAuthVerifyUrl: config.platformAuthVerifyUrl,
  platformSessionCookieName: config.platformSessionCookieName,
})

const server = app.listen(config.port, config.host, () => {
  console.log(`Seal 用印 API listening on http://${config.host}:${config.port}`)
})

let isShuttingDown = false

function shutdown() {
  if (isShuttingDown) {
    return
  }

  isShuttingDown = true
  server.close(() => {
    repository.close()
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
