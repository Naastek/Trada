import { createApp } from './createApp.js'
import { ensureDefaultSealAssets } from './defaultAssets.js'
import { createPdfConverter } from './documentConverter.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { createFeishuApiClient, FeishuApprovalImporter } from './feishuIntegration.js'
import { createFeishuStore } from './feishuStore.js'
import { createRasterPreviewPdfRenderer } from './previewPdf.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath, storageDir: config.storageDir })
const feishuStore = createFeishuStore(config.sqlitePath, repository)
await ensureDefaultSealAssets(repository, config.seedDemoAssets)
const pdfConverter = createPdfConverter(config.libreOfficeBin)
const feishuImporter = config.feishuConnections.length > 0
  ? new FeishuApprovalImporter(
      repository,
      feishuStore,
      config.feishuConnections,
      createFeishuApiClient(),
      pdfConverter,
      createRasterPreviewPdfRenderer(config.pdftoppmBin),
    )
  : undefined
await feishuImporter?.subscribeAll()
setImmediate(() => {
  void feishuImporter?.resumeQueuedEvents().catch((error: unknown) => {
    console.error('Seal 飞书待处理事件恢复失败', { message: error instanceof Error ? error.message : '未知错误' })
  })
})
const feishuRetryTimer = feishuImporter
  ? setInterval(() => { void feishuImporter.resumeQueuedEvents() }, 60_000)
  : undefined
feishuRetryTimer?.unref()
const app = createApp(repository, {
  internalPlatformToken: config.internalPlatformToken,
  pdfConverter,
  feishuImporter,
  allowManualCases: false,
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
  if (feishuRetryTimer) clearInterval(feishuRetryTimer)
  server.close(() => {
    feishuStore.close()
    repository.close()
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
