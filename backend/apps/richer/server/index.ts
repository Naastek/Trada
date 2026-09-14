import { createApp } from './createApp.js'
import pg from 'pg'

import { PostgresProfileRepository } from './profileRepository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { FileDocumentStorage } from './documentStorage.js'
import { createContractVisionPreparer } from './contractVision.js'
import { EncryptedFileApiSettingsStore, SettingsBackedContractRecognizer } from './apiSettings.js'
import { runPendingDocumentCleanup } from './documentCleanup.js'
import { PostgresInputDraftRepository } from './inputDraftRepository.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const pool = new pg.Pool({ connectionString: config.databaseUrl })
const profileRepository = new PostgresProfileRepository(pool)
const businessRepository = new PostgresRicherBusinessRepository(pool)
const inputDraftRepository = new PostgresInputDraftRepository(pool)
const documentStorage = new FileDocumentStorage(config.storageDir)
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
  folioServiceToken: config.folioServiceToken,
  folioApiBaseUrl: config.folioApiBaseUrl,
  folioManagedSourcesPath: config.folioManagedSourcesPath,
  folioProjectionPool: pool,
  profileRepository,
  businessRepository,
  documentStorage,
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
