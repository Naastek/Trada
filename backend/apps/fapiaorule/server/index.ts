import { createApp, recognizeInvoiceAmount } from './createApp.js'
import { terminatePdfOcrWorker } from './pdfTextExtractor.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const repository = createRepository({ sqlitePath: config.sqlitePath })
repository.reclassifyOpenInvoiceExceptions({ authUserId: 'fapiaorule-system', displayName: 'Fapiao System' }, 'startup')
repository.recalculateOpenBatchAmounts(recognizeInvoiceAmount, { authUserId: 'fapiaorule-system', displayName: 'Fapiao System' })
const app = createApp(repository, { internalPlatformToken: config.internalPlatformToken, platformAuthMode: config.platformAuthMode, platformAuthVerifyUrl: config.platformAuthVerifyUrl, platformSessionCookieName: config.platformSessionCookieName, storageDir: config.storageDir })
const server = app.listen(config.port, config.host, () => console.log(`Fapiao API listening on http://${config.host}:${config.port}`))
let shuttingDown = false
function shutdown() { if (shuttingDown) return; shuttingDown = true; server.close(() => { void terminatePdfOcrWorker().catch(() => undefined).finally(() => { repository.close(); process.exit(0) }) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
