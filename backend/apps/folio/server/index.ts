import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parsePlatformAuthMode, parsePlatformAuthVerifyUrl } from '@trada/shared/moduleAccess'
import { localHttpOrigin } from '@trada/shared/runtimeTopology'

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
void deletionSubscription.check()
const subscriptionTimer = setInterval(() => { void deletionSubscription.check() }, 300_000)
subscriptionTimer.unref()
const projection = prepareProjectionService(sqlitePath, repository, projectionConfig)
const consumerRouter = createConsumerRoutes(repository, projection, projectionConfig)
consumerRouter.use(createSourceSnapshotRoutes(repository, projection, projectionConfig))
const service = createSyncService(repository, feishuClient, projection)
const intervalMs = Number(process.env.FOLIO_SYNC_INTERVAL_MS ?? 60_000)
if (!Number.isInteger(intervalMs) || intervalMs < 15_000 || intervalMs > 3_600_000) throw new Error('FOLIO_SYNC_INTERVAL_MS must be between 15000 and 3600000')
const stopSync = service.start(intervalMs)
const eventTimer = setInterval(() => { void Promise.all([eventInbox?.process(), changeInbox?.process()]).catch(() => console.error('folio.event_processing_failed')) }, 15_000)
eventTimer.unref()
void Promise.all([eventInbox?.process(), changeInbox?.process()]).catch(() => console.error('folio.event_processing_failed'))
// Consumer propagation remains available when Feishu is unconfigured or unavailable.
const projectionTimer = setInterval(() => { void projection.run().catch((error: unknown) => console.error('Folio application sync failed', error instanceof Error ? error.message : 'unknown error')) }, 60_000)
projectionTimer.unref()
const accountDirectory = platformAuthVerifyUrl ? createTaskAssigneeDirectory({ platformBaseUrl: platformAuthVerifyUrl, internalToken: process.env.TRADA_INTERNAL_TOKEN }) : undefined
const server = createApp(repository, { changeInbox: changeInbox ?? undefined, feishuEventRouter: eventRouter, consumerRouter, versionRouter: createVersionRoutes(repository, projectionConfig), labelToken, platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session', ...(accountDirectory ? { taskAssignees: accountDirectory, actorDirectory: accountDirectory } : {}), sync: { getStatus: () => ({ ...service.status(), deletionEvents: { ...eventRouter.state, ...deletionSubscription.status() } }), run: service.run, restoreDeletion: service.restoreDeletion, resolveUncertainDeletionRestore: service.resolveUncertainDeletionRestore, resolveUncertain: service.resolveUncertain, uploadAttachment: service.uploadAttachment, downloadAttachment: service.downloadAttachment }, projection: { run: projection.runAfterChanges, status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict } })
  .listen(port, host, () => console.log(`Folio API listening on http://${host}:${port}`))
function shutdown() { clearInterval(subscriptionTimer); clearInterval(projectionTimer); clearInterval(eventTimer); server.close(() => { void Promise.all([eventInbox?.close(), changeInbox?.close()]).then(() => stopSync()).then(() => projection.run()).finally(() => { projection.close(); repository.close(); process.exit(0) }) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
