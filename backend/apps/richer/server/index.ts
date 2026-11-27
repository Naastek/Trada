import { createApp } from './createApp.js'
import pg from 'pg'
import { ensureCoreSchema } from '@trada/core-db'

import { PostgresProfileRepository } from './profileRepository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { FileDocumentStorage } from './documentStorage.js'
import { createContractVisionPreparer } from './contractVision.js'
import { EncryptedFileApiSettingsStore, SettingsBackedContractRecognizer } from './apiSettings.js'
import { runPendingDocumentCleanup } from './documentCleanup.js'
import { syncFolioMasterDataToRicher } from './folioMasterDataSync.js'
import { PostgresInputDraftRepository } from './inputDraftRepository.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const pool = new pg.Pool({ connectionString: config.databaseUrl })
await ensureCoreSchema(pool)
await syncFolioMasterDataToRicher(pool).catch((error) => {
  console.warn('[richer-folio-master-sync]', error instanceof Error ? error.message : String(error))
})
const profileRepository = new PostgresProfileRepository(pool)
const businessRepository = new PostgresRicherBusinessRepository(pool)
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
  server.close(() => { void pool.end().finally(() => process.exit(0)) })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
