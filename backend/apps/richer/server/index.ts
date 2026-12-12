import { createApp } from './createApp.js'
import pg from 'pg'
import { consumeAppFileCleanupJobs } from '@trada/core-db/folio-master'
import { ensureCoreSchema } from '@trada/core-db/folio-read'

import { PostgresProfileRepository } from './profileRepository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { FileDocumentStorage } from './documentStorage.js'
import { createContractVisionPreparer } from './contractVision.js'
import { EncryptedFileApiSettingsStore, SettingsBackedContractRecognizer } from './apiSettings.js'
import { runPendingDocumentCleanup } from './documentCleanup.js'
import { syncFolioMasterDataToRicher } from './folioMasterDataSync.js'
import { PostgresInputDraftRepository } from './inputDraftRepository.js'
import { ensureArApSchema } from './arApSchemaBootstrap.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const pool = new pg.Pool({ connectionString: config.databaseUrl })
await ensureCoreSchema(pool)
await ensureArApSchema(pool).catch((error) => {
  console.warn('[richer-ar-ap-schema]', error instanceof Error ? error.message : String(error))
})
await syncFolioMasterDataToRicher(pool).catch((error) => {
  console.warn('[richer-folio-master-sync]', error instanceof Error ? error.message : String(error))
})
const profileRepository = new PostgresProfileRepository(pool)
const businessRepository = new PostgresRicherBusinessRepository(pool)
await businessRepository.ensureReminderSettlementTable().catch((error) => {
  console.warn('[richer-reminder-schema]', error instanceof Error ? error.message : String(error))
})
await businessRepository.ensureExternalDataSynced().catch((error) => {
  console.warn('[richer-startup-external-sync]', error instanceof Error ? error.message : String(error))
})
const inputDraftRepository = new PostgresInputDraftRepository(pool)
const documentStorage = new FileDocumentStorage(config.storageDir, config.folioStorageDir)
const apiSettingsStore = new EncryptedFileApiSettingsStore(
  config.apiSettingsFile,
  config.apiSettingsEncryptionKey,
  config.qwen ? { ...config.qwen, enabled: true } : null,
)
const contractRecognizer = new SettingsBackedContractRecognizer(apiSettingsStore)
const contractVisionPreparer = createContractVisionPreparer()

await runPendingDocumentCleanup(businessRepository, documentStorage)
await consumeAppFileCleanupJobs(pool, { app: 'richer', storageDir: config.storageDir }).catch((error) => {
  console.warn('[richer-file-cleanup]', error instanceof Error ? error.message : String(error))
})

const FILE_CLEANUP_INTERVAL_MS = 3_600_000
let richerFileCleanupRunning = false
const richerFileCleanupTimer = setInterval(() => {
  if (richerFileCleanupRunning) return
  richerFileCleanupRunning = true
  void consumeAppFileCleanupJobs(pool, { app: 'richer', storageDir: config.storageDir })
    .catch((error) => {
      console.warn('[richer-file-cleanup]', error instanceof Error ? error.message : String(error))
    })
    .finally(() => {
      richerFileCleanupRunning = false
    })
}, FILE_CLEANUP_INTERVAL_MS)
richerFileCleanupTimer.unref()

const server = createApp({
  internalPlatformToken: config.internalPlatformToken,
  coreDbPool: pool,
  profileRepository,
  businessRepository,
  documentStorage,
  storageDir: config.storageDir,
  folioStorageDir: config.folioStorageDir,
  contractRecognizer,
  contractVisionPreparer,
  apiSettingsStore,
  inputDraftRepository,
  createBusinessRepositoryForTransaction: client => new PostgresRicherBusinessRepository(client),
  auth: {
    platformAuthMode: config.platformAuthMode,
    platformAuthVerifyUrl: config.platformAuthVerifyUrl,
    platformSessionCookieName: config.platformSessionCookieName,
  },
}).listen(config.port, config.host, () => {
  console.log("管理会计 API listening on " + `http://${config.host}:${config.port}`)
})

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  clearInterval(richerFileCleanupTimer)
  server.close(() => { void pool.end().finally(() => process.exit(0)) })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
