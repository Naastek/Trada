import { mkdirSync, lstatSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { assertStrongProductionSecret, isProductionLikeEnvironment, parsePlatformAuthMode, parsePlatformAuthVerifyUrl } from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { localHttpOrigin, TRADA_LOCAL_PORTS } from '@trada/shared/runtimeTopology'

import { createApp } from './createApp.js'
import { EvidenceStore } from './evidenceStore.js'
import { ExtractionQueue } from './jobQueue.js'
import { createRepository } from './repository.js'

const definition = getTradaApp('buttercheck')
const internalToken = process.env.TRADA_INTERNAL_TOKEN?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV)) assertStrongProductionSecret('TRADA_INTERNAL_TOKEN', internalToken)

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT ?? definition.localPort)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port')
const maxMemoryMiB = Number(process.env.BUTTERCHECK_MAX_MEMORY_MIB ?? 256)
if (!Number.isInteger(maxMemoryMiB) || maxMemoryMiB < 48 || maxMemoryMiB > 1024) throw new Error('BUTTERCHECK_MAX_MEMORY_MIB must be an integer from 48 to 1024')

const platformAuthMode = parsePlatformAuthMode(process.env.PLATFORM_AUTH_MODE, 'required')
if (platformAuthMode !== 'required') throw new Error('ButterCheck 仅支持 PassAuth required 模式')
const platformAuthVerifyUrl = parsePlatformAuthVerifyUrl(process.env.PLATFORM_AUTH_VERIFY_URL ?? localHttpOrigin(TRADA_LOCAL_PORTS.passauth), platformAuthMode)
const rawPermissionPath = process.env.SQLITE_PATH?.trim()
if (isProductionLikeEnvironment(process.env.NODE_ENV) && (!rawPermissionPath || !isAbsolute(rawPermissionPath))) throw new Error('Buttercheck production requires an absolute SQLITE_PATH for permissions')
const permissionSqlitePath = resolve(rawPermissionPath || 'data/buttercheck-permissions.sqlite')
if (isProductionLikeEnvironment(process.env.NODE_ENV)) {
  const identity = lstatSync(permissionSqlitePath)
  if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1) throw new Error('Buttercheck requires an initialized regular permission database')
} else mkdirSync(dirname(permissionSqlitePath), { recursive: true })
const store = new EvidenceStore(maxMemoryMiB * 1024 * 1024)
const queueRef: { current?: ExtractionQueue } = {}
const repository = createRepository({ permissionSqlitePath, onRemoveTask: (taskId) => store.deleteTask(taskId), onRemoveSession: (sessionId) => queueRef.current?.cancelSession(sessionId) })
const extractionQueue = new ExtractionQueue(repository, store)
queueRef.current = extractionQueue
extractionQueue.start()
const app = createApp(repository, { internalToken, store, queue: extractionQueue, platformAuthMode, platformAuthVerifyUrl, platformSessionCookieName: process.env.PLATFORM_SESSION_COOKIE_NAME?.trim() || 'passauth_session' })
const server = app.listen(port, host, () => console.log(`为了黄油！API listening on http://${host}:${port} (runtimeEnabled=${definition.runtimeEnabled}, session evidence in memory)`))

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  server.close(() => { repository.close(); store.clear(); process.exit(0) })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
