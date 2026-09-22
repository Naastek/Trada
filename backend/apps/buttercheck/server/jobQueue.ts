import { extractMaterial } from './extraction.js'
import type { EvidenceStore } from './evidenceStore.js'
import { reconcileTask } from './reconciliation.js'
import type { Repository } from './repository.js'

type ExtractMaterial = typeof extractMaterial

export class ExtractionQueue {
  private running = false
  private scheduled = false
  private readonly active = new Map<string, { controller: AbortController; sessionId: string }>()

  constructor(private readonly repository: Repository, private readonly store: EvidenceStore, private readonly extract: ExtractMaterial = extractMaterial) {}

  start() {
    this.schedule()
  }

  schedule() {
    if (this.scheduled) return
    this.scheduled = true
    setImmediate(() => { this.scheduled = false; void this.processPending() })
  }

  cancelSession(sessionId: string) {
    for (const active of this.active.values()) if (active.sessionId === sessionId) active.controller.abort()
  }

  async processPending(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      let job = this.repository.claimJob()
      while (job) {
        const task = this.repository.getSystem(job)
        const material = task?.materials.find((item) => item.id === job!.fileId)
        if (!task || !material) {
          job = this.repository.claimJob()
          continue
        }
        const controller = new AbortController()
        this.active.set(job.id, { controller, sessionId: job.sessionId })
        try {
          const data = this.store.get(task.id, material.id, 'original')
          if (!data) throw new Error('临时原件已经清除')
          const extracted = await this.extract({ id: material.id, name: material.name, mimeType: material.mimeType, data, taskId: task.id, store: this.store, signal: controller.signal })
          this.repository.completeJob(job, { ...extracted, supersedes: material.supersedes, ignoredReason: material.ignoredReason }, reconcileTask)
        } catch (error) {
          if (!controller.signal.aborted) console.error('buttercheck.extraction_failed', { taskId: task.id, fileId: material.id, attempt: job.attempts, error: error instanceof Error ? error.message : 'unknown' })
          this.repository.failJob(job, '材料识别失败，请重试', reconcileTask)
        } finally {
          this.active.delete(job.id)
        }
        job = this.repository.claimJob()
      }
    } finally {
      this.running = false
    }
  }
}
