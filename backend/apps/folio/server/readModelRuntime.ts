import { timingSafeEqual } from 'node:crypto'
import { createApp, type CreateAppOptions } from './createApp.js'
import type { FeishuConfig } from './feishuClient.js'
import { createFeishuReadClient } from './feishuReadClient.js'
import { createReadModelHttpService } from './readModelHttp.js'
import { readModelStorageLimits } from './readModelPayloadStorage.js'
import { createReadModelLifecycle } from './readModelLifecycle.js'
import { verifyReadModelStartup } from './readModelPermit.js'
import { prepareProjectionService, type ProjectionConfig } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'
import { createVersionRoutes } from './versionRoutes.js'
import { createRepository } from './repository.js'

export function parseRuntimeMode(value: string | undefined): 'legacy' | 'read-model' | 'primary' {
  const mode = value?.trim() || 'legacy'
  if (mode !== 'legacy' && mode !== 'read-model' && mode !== 'primary') throw new Error('FOLIO_RUNTIME_MODE must be legacy, read-model or primary')
  return mode
}
type Auth = Pick<CreateAppOptions, 'internalToken' | 'authOverride' | 'platformAuthMode' | 'platformAuthVerifyUrl' | 'platformSessionCookieName' | 'labelToken' | 'taskAssignees' | 'actorDirectory'>
/** Constructs no legacy sync service, event inbox, subscription, or write client. */
export function createReadModelRuntime(options: {
  sqlitePath: string
  config: FeishuConfig
  projectionConfig: ProjectionConfig | null
  journalPath: string
  releasePath: string
  commit: string
  paused: boolean
  intervalMs: number
  auth: Auth
  probeToken: string
  fetcher?: typeof fetch
}) {
  readModelStorageLimits()
  if (!options.probeToken?.trim()) throw new Error('Read-model runtime requires an internal probe token')
  if (!options.projectionConfig || !Object.values(options.projectionConfig).some(item => item?.baseUrl && item.token)) throw new Error('Read-model runtime requires configured consumer projection')
  const client = createFeishuReadClient(options.config, options.fetcher)
  const permit = verifyReadModelStartup({ journalPath: options.journalPath, releasePath: options.releasePath, commit: options.commit, sqlitePath: options.sqlitePath, sourceIdentity: client.sourceIdentity })
  const repository = createRepository(options.sqlitePath, { readModel: 'production', permit })
  let projection: ReturnType<typeof prepareProjectionService> | undefined
  try {
    projection = prepareProjectionService(options.sqlitePath, repository, options.projectionConfig, options.fetcher)
    const service = createReadModelHttpService(repository, client, projection, { mode: 'production', permit, sqlitePath: options.sqlitePath })
    const consumerRouter = createConsumerRoutes(repository, projection, options.projectionConfig, options.fetcher)
    consumerRouter.use(createSourceSnapshotRoutes(repository, projection, options.projectionConfig))
    const app = createApp(repository, {
      ...options.auth, maintenancePaused: options.paused, readModel: service,
      consumerRouter, versionRouter: createVersionRoutes(repository, options.projectionConfig),
      projection: { run: projection.runAfterChanges, status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict },
    })
    app.get('/internal/read-model/status', (request, response) => {
      const provided = Buffer.from(request.get('x-trada-internal-token') ?? '')
      const expected = Buffer.from(options.probeToken)
      if (!provided.length || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        response.status(401).json({ message: '内部服务认证失败' }); return
      }
      response.json(service.readiness())
    })
    const ownedProjection = projection
    const lifecycle = createReadModelLifecycle({
      paused: options.paused, intervalMs: options.intervalMs,
      refresh: service.run, project: service.retryProjection, drain: service.drain,
      close() { ownedProjection.close(); repository.close() },
    })
    return { app, ...lifecycle }
  } catch (error) { projection?.close(); repository.close(); throw error }
}
