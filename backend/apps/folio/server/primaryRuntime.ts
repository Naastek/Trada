import { createApp, type CreateAppOptions } from './createApp.js'
import { createRepository } from './repository.js'
import { createFeishuClient, type FeishuConfig } from './feishuClient.js'
import { createPrimaryService } from './primaryService.js'
import { prepareProjectionService, type ProjectionConfig } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'
import { createVersionRoutes } from './versionRoutes.js'

export function createPrimaryRuntime(options: {
  sqlitePath: string; config: FeishuConfig | null; projectionConfig: ProjectionConfig | null;
  paused: boolean; intervalMs: number; auth: Pick<CreateAppOptions, 'authOverride' | 'verifyPlatformAccess' | 'platformAuthMode' | 'platformAuthVerifyUrl' | 'platformSessionCookieName' | 'labelToken' | 'taskAssignees' | 'actorDirectory'>; fetcher?: typeof fetch
}) {
  if (['production', 'staging'].includes(process.env.NODE_ENV ?? '')) throw new Error('正式资料模式生产切换需专门核对，不允许直接启用')
  const repository = createRepository(options.sqlitePath, { primary: true })
  let projection: ReturnType<typeof prepareProjectionService> | undefined
  try {
    projection = prepareProjectionService(options.sqlitePath, repository, options.projectionConfig, options.fetcher)
    const ownedProjection = projection
    const client = options.config ? createFeishuClient(options.config, options.fetcher) : null
    const service = createPrimaryService(repository, client, { run: projection.runAfterChanges, status: projection.status })
    const consumerRouter = createConsumerRoutes(repository, projection, options.projectionConfig, options.fetcher)
    consumerRouter.use(createSourceSnapshotRoutes(repository, projection, options.projectionConfig))
    const app = createApp(repository, {
      ...options.auth, maintenancePaused: options.paused, consumerRouter, versionRouter: createVersionRoutes(repository, options.projectionConfig),
      sync: { getStatus: service.status, run: service.run, uploadAttachment: service.uploadAttachment, downloadAttachment: service.downloadAttachment },
      projection: { run: service.project, status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict },
    })
    let timer: ReturnType<typeof setInterval> | undefined
    const pause = () => { if (timer) clearInterval(timer); timer = undefined }
    return { app, repository, service,
      start() { if (options.paused || timer) return; void service.run(); timer = setInterval(() => { void service.run() }, options.intervalMs); timer.unref() },
      pause,
      async stop() { pause(); await service.stop(); ownedProjection.close(); repository.close() },
    }
  } catch (error) { projection?.close(); repository.close(); throw error }
}
