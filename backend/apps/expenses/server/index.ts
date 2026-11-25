import { createIdentityBridge } from '@trada/feishu-identity/client'
import { createApp, recognizeInvoiceAmount } from './createApp.js'
import { terminatePdfOcrWorker } from './pdfTextExtractor.js'
import { createRepository } from './repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from './runtimeConfig.js'
import { createFeishuStateRefresher, ExpensesFeishuIntegration } from './feishuIntegration.js'

const config = loadRuntimeConfig()
ensureRuntimeDirectories(config)
const repository = createRepository({ sqlitePath: config.sqlitePath })
const feishuIntegration = new ExpensesFeishuIntegration(repository.sqliteDb ?? config.sqlitePath, repository, config.feishuConfigEncryptionKey, undefined, { storageDir: config.storageDir })
const refreshFeishuState = createFeishuStateRefresher(feishuIntegration, (error) => { console.error('expenses.feishu_refresh_failed', error instanceof Error ? error.message : '未知错误') })
setImmediate(() => void refreshFeishuState())
const feishuRetryTimer = setInterval(() => void refreshFeishuState(), 60_000)
feishuRetryTimer.unref()
repository.reclassifyRuleAffectedInvoices({ authUserId: 'expenses-system', displayName: 'Expenses System' }, 'startup')
repository.recalculateOpenBatchAmounts(recognizeInvoiceAmount, { authUserId: 'expenses-system', displayName: 'Expenses System' })
const identityBridge=process.env.TRADA_FEISHU_IDENTITY_ENABLED==='1'?createIdentityBridge({module:'expenses',baseUrl:config.platformAuthVerifyUrl??'',internalToken:config.internalPlatformToken}):undefined
const app = createApp(repository, { identityBridge, feishuIntegration, internalPlatformToken: config.internalPlatformToken, platformAuthMode: config.platformAuthMode, platformAuthVerifyUrl: config.platformAuthVerifyUrl, platformSessionCookieName: config.platformSessionCookieName, storageDir: config.storageDir })
const server = app.listen(config.port, config.host, () => console.log(`Expenses API listening on http://${config.host}:${config.port}`))
let shuttingDown = false
function shutdown() { if (shuttingDown) return; shuttingDown = true; clearInterval(feishuRetryTimer); server.close(() => { void terminatePdfOcrWorker().catch(() => undefined).finally(() => { feishuIntegration.close(); repository.close(); process.exit(0) }) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
