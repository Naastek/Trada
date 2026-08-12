import { createApp } from './createApp.js'
import pg from 'pg'

import { PostgresProfileRepository } from './profileRepository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { FileDocumentStorage } from './documentStorage.js'
import { createDeepSeekContractRecognizer } from './contractRecognition.js'
import { createContractTextExtractor } from './contractTextExtraction.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const pool = new pg.Pool({ connectionString: config.databaseUrl })
const profileRepository = new PostgresProfileRepository(pool)
const businessRepository = new PostgresRicherBusinessRepository(pool)
const documentStorage = new FileDocumentStorage(config.storageDir)
const contractRecognizer = config.deepSeek ? createDeepSeekContractRecognizer(config.deepSeek) : undefined
const contractTextExtractor = createContractTextExtractor()

const server = createApp({
  internalPlatformToken: config.internalPlatformToken,
  profileRepository,
  businessRepository,
  documentStorage,
  contractRecognizer,
  contractTextExtractor,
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
