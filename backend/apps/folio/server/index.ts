import { feishuSourceIdentity } from './feishuReadClient.js'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { assertStrongProductionSecret, isProductionLikeEnvironment, parsePlatformAuthMode, parsePlatformAuthVerifyUrl } from '@trada/shared/moduleAccess'
import { localHttpOrigin } from '@trada/shared/runtimeTopology'

import { createPrimaryRuntime } from './primaryRuntime.js'
import { createApp } from './createApp.js'
import { createTaskAssigneeDirectory } from './taskAssignees.js'
import { createFeishuClient, loadFeishuConfig } from './feishuClient.js'
import { createRepository } from './repository.js'
import { createSyncService } from './syncService.js'
import { prepareProjectionService, loadProjectionConfig } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { createVersionRoutes } from './versionRoutes.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'
import { createFeishuDeletionEventRouter, loadFeishuDeletionEventConfig } from './feishuDeletionEvents.js'
import { createDeletionEventInbox } from './deletionEventInbox.js'
import { createFeishuChangeInbox } from './feishuChangeInbox.js'
import { createDeletionSubscription } from './deletionSubscription.js'
import { loadLabelToken } from './labelToken.js'
import { createReadModelRuntime, parseRuntimeMode } from './readModelRuntime.js'
import { parseBackgroundMode, startBackgroundWork } from './backgroundWork.js'

const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV)) assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? 8797)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port')
const sqlitePath = isAbsolute(process.env.SQLITE_PATH?.trim() || '') ? process.env.SQLITE_PATH!.trim() : resolve(process.cwd(), process.env.SQLITE_PATH?.trim() || 'data/folio.sqlite')
mkdirSync(dirname(sqlitePath), { recursive: true })
const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (platformAuthMode !== 'required') throw new Error('Folio 仅支持 PassAuth required 模式')
const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(5176), platformAuthMode)
// Validate the Label boundary before opening or migrating Folio's SQLite store.
const labelToken = loadLabelToken(process.env)
const backgroundMode = parseBackgroundMode(process.env.FOLIO_BACKGROUND_MODE)
const runtimeMode = parseRuntimeMode(process.env.FOLIO_RUNTIME_MODE)
const intervalMs = Number(process.env.FOLIO_SYNC_INTERVAL_MS ?? 60_000)
if (!Number.isInteger(intervalMs) || intervalMs < 15_000 || intervalMs > 3_600_000) throw new Error('FOLIO_SYNC_INTERVAL_MS must be between 15000 and 3600000')
if (runtimeMode === 'primary') {
  const config = loadFeishuConfig(process.env, 'primary')
  const startup = ['production', 'staging'].includes(process.env.NODE_ENV ?? '') ? (() => {
    const releasePath = resolve(dirname(fileURLToPath(import.meta.url)), import.meta.url.endsWith('.ts') ? '../../../..' : '../../../../..')
    const metadata = JSON.parse(readFileSync(resolve(releasePath, '.trada-release.json'), 'utf8'))
    if (!config || metadata.source?.dirty !== false) throw new Error('Primary requires an identified release and configured backup')
    const journalPath = process.env.FOLIO_READ_MODEL_JOURNAL?.trim() ?? ''
    const sourceIdentity = feishuSourceIdentity(config)
    return { journalPath, releasePath, commit: metadata.source.commit as string, sqlitePath, sourceIdentity, probeToken: process.env.TRADA_INTERNAL_TOKEN?.trim() ?? '' }
  })() : undefined
  const accountDirectory = platformAuthVerifyUrl ? createTaskAssigneeDirectory({ platformBaseUrl: platformAuthVerifyUrl, internalToken: process.env.TRADA_INTERNAL_TOKEN }) : undefined
  const runtime = createPrimaryRuntime({ sqlitePath, config, startup, projectionConfig: loadProjectionConfig(process.env), paused: backgroundMode === 'paused', intervalMs, auth: { internalToken, ...(accountDirectory ? { taskAssignees: accountDirectory, actorDirectory: accountDirectory } : {}), labelToken, platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session' } })
  const server = runtime.app.listen(port, host, () => { console.log(`Folio API listening on http://${host}:${port}`); runtime.start() })
  let closing = false
  const shutdown = () => { if (closing) return; closing = true; runtime.pause(); server.close(() => { void runtime.stop().then(() => process.exit(0), () => process.exit(1)) }) }
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
  server.on('error', () => { runtime.pause(); void runtime.stop().finally(() => process.exit(1)) })
} else if (runtimeMode === 'read-model') {
  const config = loadFeishuConfig(process.env)
  if (!config) throw new Error('Read-model runtime requires configured Feishu source')
  const journalPath = process.env.FOLIO_READ_MODEL_JOURNAL?.trim()
  if (!journalPath || !isAbsolute(journalPath)) throw new Error('Read-model runtime requires absolute FOLIO_READ_MODEL_JOURNAL')
  // Bind to the code actually loaded, never an environment-claimed release.
  const moduleDirectory = dirname(fileURLToPath(import.meta.url))
  const releasePath = resolve(moduleDirectory, import.meta.url.endsWith('.ts') ? '../../../..' : '../../../../..')
  const metadata = JSON.parse(readFileSync(resolve(releasePath, '.trada-release.json'), 'utf8')) as { source?: { commit?: string; dirty?: boolean } }
  if (!metadata.source?.commit || metadata.source.dirty !== false) throw new Error('Read-model runtime requires a clean identified release')
  const accountDirectory = platformAuthVerifyUrl ? createTaskAssigneeDirectory({ platformBaseUrl: platformAuthVerifyUrl, internalToken: process.env.TRADA_INTERNAL_TOKEN }) : undefined
  const runtime = createReadModelRuntime({
    sqlitePath, config, journalPath, releasePath, commit: metadata.source.commit, probeToken: process.env.TRADA_INTERNAL_TOKEN?.trim() ?? '',
    projectionConfig: loadProjectionConfig(process.env), paused: backgroundMode === 'paused', intervalMs,
    auth: { internalToken, labelToken, platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session', ...(accountDirectory ? { taskAssignees: accountDirectory, actorDirectory: accountDirectory } : {}) },
  })
  const server = runtime.app.listen(port, host, () => {
    console.log(`Folio API listening on http://${host}:${port}`)
    runtime.startBackground()
  })
  let shuttingDown = false
  function shutdown() {
    if (shuttingDown) return
    shuttingDown = true
    runtime.pauseScheduling()
    server.close(() => { void runtime.stop().then(() => process.exit(0), () => process.exit(1)) })
  }
  server.on('error', () => { runtime.pauseScheduling(); void runtime.stop().finally(() => process.exit(1)) })
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
} else {
const repository = createRepository(sqlitePath)
const feishuConfig = loadFeishuConfig(process.env)
const feishuClient = feishuConfig ? createFeishuClient(feishuConfig) : null
const eventConfig = loadFeishuDeletionEventConfig(process.env)
const eventInbox = feishuClient && feishuConfig ? createDeletionEventInbox(sqlitePath, repository, feishuClient, feishuConfig) : null
const changeInbox = feishuClient && feishuConfig ? createFeishuChangeInbox(sqlitePath, repository, feishuClient, feishuConfig) : null
const eventRouter = createFeishuDeletionEventRouter({ config: feishuConfig, ...eventConfig, onDeletion: (deletion) => {
  if (!eventInbox) throw new Error('Feishu event storage is unavailable')
  eventInbox.enqueue(deletion)
}, onRecordChange: (change) => {
  if (!changeInbox) throw new Error('Feishu event storage is unavailable')
  changeInbox.enqueue(change)
} })
const projectionConfig = loadProjectionConfig(process.env)
const deletionSubscription = createDeletionSubscription(feishuClient, eventRouter.state.configured)
const projection = prepareProjectionService(sqlitePath, repository, projectionConfig)
const consumerRouter = createConsumerRoutes(repository, projection, projectionConfig)
consumerRouter.use(createSourceSnapshotRoutes(repository, projection, projectionConfig))
const service = createSyncService(repository, feishuClient, projection)
const background = startBackgroundWork({ mode: backgroundMode, intervalMs, sync: service, subscription: deletionSubscription, inboxes: [eventInbox, changeInbox], projection })
const accountDirectory = platformAuthVerifyUrl ? createTaskAssigneeDirectory({ platformBaseUrl: platformAuthVerifyUrl, internalToken: process.env.TRADA_INTERNAL_TOKEN }) : undefined
const server = createApp(repository, { internalToken, maintenancePaused: backgroundMode === 'paused', changeInbox: changeInbox ?? undefined, feishuEventRouter: eventRouter, consumerRouter, versionRouter: createVersionRoutes(repository, projectionConfig), labelToken, platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session', ...(accountDirectory ? { taskAssignees: accountDirectory, actorDirectory: accountDirectory } : {}), sync: { getStatus: () => ({ ...service.status(), deletionEvents: { ...eventRouter.state, ...deletionSubscription.status() } }), run: service.run, restoreDeletion: service.restoreDeletion, resolveUncertainDeletionRestore: service.resolveUncertainDeletionRestore, resolveUncertain: service.resolveUncertain, uploadAttachment: service.uploadAttachment, downloadAttachment: service.downloadAttachment }, projection: { run: projection.runAfterChanges, status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict } })
  .listen(port, host, () => console.log(`Folio API listening on http://${host}:${port}`))
function shutdown() { background.pauseScheduling(); server.close(() => { void background.stop().finally(() => { projection.close(); repository.close(); process.exit(0) }) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

}
