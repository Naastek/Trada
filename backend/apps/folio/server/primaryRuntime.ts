import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { verifyPrimaryStartup, assertPrimaryPermit, type ReadModelStartupInput } from './readModelPermit.js'
import { createApp, type CreateAppOptions } from './createApp.js'
import { createRepository } from './repository.js'
import { createFeishuClient, type FeishuBackupConfig } from './feishuClient.js'
import { createPrimaryService } from './primaryService.js'
import { prepareProjectionService, type ProjectionConfig } from './projectionService.js'
import { createConsumerRoutes } from './consumerRoutes.js'
import { createSourceSnapshotRoutes } from './sourceSnapshotRoutes.js'
import { createVersionRoutes } from './versionRoutes.js'
import { createAutomaticConsumers } from './automaticConsumers.js'

export function createPrimaryRuntime(options: {
  sqlitePath: string; config: FeishuBackupConfig | null; projectionConfig: ProjectionConfig | null;
  startup?: ReadModelStartupInput & { probeToken: string }; paused: boolean; intervalMs: number; auth: Pick<CreateAppOptions, 'internalToken' | 'authOverride' | 'verifyPlatformAccess' | 'platformAuthMode' | 'platformAuthVerifyUrl' | 'platformSessionCookieName' | 'labelToken' | 'taskAssignees' | 'actorDirectory'>; fetcher?: typeof fetch
}) {
  const primaryPermit = options.startup ? verifyPrimaryStartup(options.startup) : undefined
  if (['production', 'staging'].includes(process.env.NODE_ENV ?? '') && !primaryPermit) throw new Error('Primary startup permit required')
  const assertRuntime = () => { if (primaryPermit) assertPrimaryPermit(primaryPermit, { sqlitePath: options.sqlitePath }) }
  const requireInitialBackup = options.startup ? JSON.parse(readFileSync(options.startup.journalPath, 'utf8')).primaryBackupInitialized !== true : true
  const fetcher: typeof fetch = (input, init) => { assertRuntime(); return (options.fetcher ?? fetch)(input, init) }
  const autoNumberKinds = (['products', 'locations'] as const).filter(kind => options.config?.tables[kind].autoNumber)
  const repository = createRepository(options.sqlitePath, { primary: true, primaryPermit, autoNumberKinds })
  let projection: ReturnType<typeof prepareProjectionService> | undefined
  try {
    repository.primary!.migrateLocationCodes()
    projection = prepareProjectionService(options.sqlitePath, repository, options.projectionConfig, fetcher)
    const ownedProjection = projection
    const client = options.config ? createFeishuClient(options.config, fetcher) : null
    const automatic = createAutomaticConsumers(repository, options.projectionConfig, projection.getBaseline, fetcher)
    const service = createPrimaryService(repository, client, { run: projection.runAfterChanges, status: projection.status }, automatic)
    const consumerRouter = createConsumerRoutes(repository, projection, options.projectionConfig, fetcher)
    consumerRouter.use(createSourceSnapshotRoutes(repository, projection, options.projectionConfig))
    const app = createApp(repository, {
      ...options.auth, assertRuntime, maintenancePaused: options.paused, consumerRouter, versionRouter: createVersionRoutes(repository, options.projectionConfig),
      sync: { getStatus: service.status, run: () => { assertRuntime(); return service.run() }, uploadAttachment: service.uploadAttachment, downloadAttachment: service.downloadAttachment },
      projection: { run: service.project, status: projection.status, getManagedFields: projection.getManagedFields, resolveConflict: projection.resolveConflict },
    })
    if (options.startup) {
      const expected = Buffer.from(options.startup.probeToken)
      if (expected.length < 32) throw new Error('Primary internal probe token required')
      app.get('/internal/read-model/status', (request, response) => {
        const supplied = Buffer.from(request.get('x-trada-internal-token') ?? '')
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { response.status(401).json({ message: '内部服务认证失败' }); return }
        const status = service.status()
        response.json({ mode: 'primary', ready: status.primary.backupConfigured && (!requireInitialBackup || !status.running) && status.primary.deliveries.filter(job => requireInitialBackup || job.target === 'projection' || repository.unifiedProducts && job.kind === 'products').every(job => job.state === 'succeeded'), deliveries: status.primary.deliveries.length })
      })
    }
    const run = () => { try { assertRuntime(); return service.run() } catch (error) { return Promise.reject(error) } }
    let timer: ReturnType<typeof setInterval> | undefined
    const pause = () => { if (timer) clearInterval(timer); timer = undefined }
    return { app, repository, service,
      start() { if (options.paused || timer) return; void run().catch(() => {}); timer = setInterval(() => { void run().catch(() => {}) }, options.intervalMs); timer.unref() },
      pause,
      async stop() { pause(); await service.stop(); ownedProjection.close(); repository.close() },
    }
  } catch (error) { projection?.close(); repository.close(); throw error }
}
