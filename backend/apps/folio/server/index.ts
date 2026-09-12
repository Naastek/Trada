import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parsePlatformAuthMode, parsePlatformAuthVerifyUrl } from '@trada/shared/moduleAccess'
import { localHttpOrigin } from '@trada/shared/runtimeTopology'

import { createApp } from './createApp.js'
import { createFeishuClient, loadFeishuConfig } from './feishuClient.js'
import { createRepository } from './repository.js'
import { createSyncService } from './syncService.js'
import { prepareProjectionService, loadProjectionConfig } from './projectionService.js'

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? 8797)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port')
const sqlitePath = isAbsolute(process.env.SQLITE_PATH?.trim() || '') ? process.env.SQLITE_PATH!.trim() : resolve(process.cwd(), process.env.SQLITE_PATH?.trim() || 'data/folio.sqlite')
mkdirSync(dirname(sqlitePath), { recursive: true })
const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (platformAuthMode !== 'required') throw new Error('Folio 仅支持 PassAuth required 模式')
const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(5176), platformAuthMode)
const repository = createRepository(sqlitePath)
const feishuConfig = loadFeishuConfig(process.env)
const projection = prepareProjectionService(sqlitePath, repository, loadProjectionConfig(process.env))
const service = createSyncService(repository, feishuConfig ? createFeishuClient(feishuConfig) : null, projection)
const intervalMs = Number(process.env.FOLIO_SYNC_INTERVAL_MS ?? 60_000)
if (!Number.isInteger(intervalMs) || intervalMs < 15_000 || intervalMs > 3_600_000) throw new Error('FOLIO_SYNC_INTERVAL_MS must be between 15000 and 3600000')
const stopSync = service.start(intervalMs)
const server = createApp(repository, { platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session', sync: { getStatus: service.status, run: service.run, resolveUncertain: service.resolveUncertain, uploadAttachment: service.uploadAttachment, downloadAttachment: service.downloadAttachment }, projection: { status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict } })
  .listen(port, host, () => console.log(`Folio API listening on http://${host}:${port}`))
function shutdown() { server.close(() => { void Promise.resolve(stopSync()).finally(() => { projection.close(); repository.close(); process.exit(0) }) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
