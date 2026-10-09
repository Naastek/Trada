import type { FeishuReadClient } from './feishuReadClient.js'
import type { ProjectionStatus, ProjectionSummary } from './projectionService.js'
import { createReadModelService } from './readModelService.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

/** Safe HTTP status projection: never returns raw snapshots, baselines or source keys. */
export function createReadModelHttpService(repository: Repository, client: FeishuReadClient, projection?: {
  runAfterChanges(): Promise<ProjectionSummary>
  status(): ProjectionStatus
}, options: Omit<Parameters<typeof createReadModelService>[2], 'projection'> = { mode: 'isolated' }) {
  const model = createReadModelService(repository, client, { ...options, projection })
  const running = new Set<Promise<unknown>>()
  let closing = false
  function track<T>(work: () => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(new HttpError(503, '资料中心正在停止'))
    const task = Promise.resolve().then(work)
    running.add(task)
    void task.then(() => running.delete(task), () => running.delete(task))
    return task
  }
  function getStatus() {
    const batch = model.status()
    const storage = model.storageStatus()
    const counts: Record<string, number> = {}
    for (const record of repository.listRecords()) {
      const status = record.readModelState?.status === 'rejected' ? 'error' : record.readModelState?.status === 'deleted' ? 'missing' : record.syncStatus
      counts[status] = (counts[status] ?? 0) + 1
    }
    return {
      configured: true, running: model.isRunning(), conflicts: [], counts,
      lastRun: storage.blocked ? { id: batch?.id ?? null, status: 'failed', finishedAt: null, error: storage.reason } : batch ? { id: batch.id, status: batch.status === 'published' ? 'succeeded' : batch.status === 'staged' ? 'interrupted' : 'failed', finishedAt: batch.publishedAt, error: batch.status === 'staged' && !model.isRunning() ? '上次采集未完成，请重新采集' : batch.error } : null,
      ...(projection ? { projection: projection.status() } : {}),
      readModel: { mode: options.mode, batchStatus: batch?.status ?? null, storage, projection: model.projectionStatus() },
    }
  }
  return {
    mode: options.mode,
    getStatus,
    readiness() {
      try {
        model.checkAuthority()
        const batch = model.status()
        const projected = model.projectionStatus()
        const current = projection?.status()
        const busy = closing || running.size > 0 || model.isRunning() || Boolean(current?.running)
        const ready = !model.storageStatus().blocked && !busy && batch?.status === 'published' && projected?.status === 'succeeded'
          && projected.summary?.status === 'succeeded' && projected.summary.errors === 0 && projected.summary.conflicts === 0
          && current?.configured === true && current.lastRun?.status === 'succeeded' && current.conflicts.length === 0
        return { ready: Boolean(ready), storageBlocked: model.storageStatus().blocked, running: busy, batchStatus: batch?.status ?? null, publishedBatchId: batch?.status === 'published' ? batch.id : null,
          projection: projected ? { status: projected.status, ...(projected.summary ? { checked: projected.summary.checked, updated: projected.summary.updated, errors: projected.summary.errors, conflicts: projected.summary.conflicts } : {}) } : null }
      } catch { return { ready: false, running: false, batchStatus: null, publishedBatchId: null, projection: null } }
    },
    run() { return track(async () => { await model.run(); return getStatus() }) },
    retryProjection() { return track(() => model.retryProjection()) },
    async drain() { closing = true; await Promise.allSettled([...running]) },
  }
}
