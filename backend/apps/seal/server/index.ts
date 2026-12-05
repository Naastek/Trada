import { createIdentityBridge } from '@trada/feishu-identity/client'
import pg from 'pg'
import { ensureCoreSchema } from '@trada/core-db/signing-assets'
import { createApp } from './createApp.js'
import { ensureDefaultSealAssets } from './defaultAssets.js'
import { createPdfConverter } from './documentConverter.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { createFeishuApiClient, FeishuApprovalImporter } from './feishuIntegration.js'
import { createFeishuStore } from './feishuStore.js'
import { createRasterPreviewPdfRenderer } from './previewPdf.js'
import { fetchPassAuthSealUsers, verifyLegacySealRecipient } from './passauthUsers.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)

const repository = createRepository({ sqlitePath: config.sqlitePath, storageDir: config.storageDir })
const corePool = config.coreDatabaseUrl ? new pg.Pool({ connectionString: config.coreDatabaseUrl }) : undefined
if (corePool) {
  await ensureCoreSchema(corePool)
}
const listEligibleSealUsers = config.platformAuthVerifyUrl
  ? () => fetchPassAuthSealUsers({
      internalToken: config.internalPlatformToken,
      platformAuthVerifyUrl: config.platformAuthVerifyUrl!,
    })
  : undefined
const feishuStore = createFeishuStore(
  repository.sqliteDb ?? config.sqlitePath,
  repository,
  config.feishuConfigEncryptionKey,
)
await ensureDefaultSealAssets(repository, config.seedDemoAssets)
const pdfConverter = createPdfConverter(config.libreOfficeBin)
const previewPdfRenderer = createRasterPreviewPdfRenderer(config.pdftoppmBin)
const identityBridge=process.env.TRADA_FEISHU_IDENTITY_ENABLED==='1'?createIdentityBridge({module:'seal',baseUrl:config.platformAuthVerifyUrl??'',internalToken:config.internalPlatformToken}):undefined
const feishuImporter = new FeishuApprovalImporter(
  repository,
  feishuStore,
  config.feishuConnections,
  createFeishuApiClient(),
  pdfConverter,
  previewPdfRenderer,
  identityBridge,
  identityBridge && config.platformAuthVerifyUrl ? input => verifyLegacySealRecipient({...input,internalToken:config.internalPlatformToken,platformAuthVerifyUrl:config.platformAuthVerifyUrl!}) : undefined,
)
// Existing Feishu subscriptions are retained; startup must not change the provider configuration.
setImmediate(() => {
  void feishuImporter.resumeQueuedEvents().catch((error: unknown) => {
    console.error('Seal 飞书待处理事件恢复失败', { message: error instanceof Error ? error.message : '未知错误' })
  })
  void feishuImporter.resumePendingVerifiedEvents().catch((error:unknown)=>{
    console.error('Seal 已验证飞书收件恢复失败',{message:error instanceof Error?error.message:'未知错误'})
  })
})
const feishuRetryTimer = setInterval(() => {
  void feishuImporter.resumeQueuedEvents()
  void feishuImporter.resumePendingVerifiedEvents()
}, 60_000)
feishuRetryTimer.unref()
const app = createApp(repository, {
  corePool,
  internalPlatformToken: config.internalPlatformToken,
  pdfConverter,
  previewPdfRenderer,
  feishuImporter,
  allowManualCases: false,
  platformAuthMode: config.platformAuthMode,
  platformAuthVerifyUrl: config.platformAuthVerifyUrl,
  platformSessionCookieName: config.platformSessionCookieName,
  listTransferUsers: listEligibleSealUsers,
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
  clearInterval(feishuRetryTimer)
  server.close(() => {
    void Promise.resolve(corePool?.end()).catch(() => {}).finally(() => {
      feishuStore.close()
      repository.close()
      process.exit(0)
    })
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
