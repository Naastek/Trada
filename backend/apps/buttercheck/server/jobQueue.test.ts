import { describe, expect, it } from 'vitest'

import { EvidenceStore } from './evidenceStore.js'
import { ExtractionQueue } from './jobQueue.js'
import { createRepository, type SessionActor } from './repository.js'

const owner: SessionActor = { authUserId: 'owner', username: 'owner', displayName: '核对员', isPlatformAdmin: false, sessionId: 'session-owner' }

describe('ButterCheck extraction cancellation', () => {
  it('aborts active extraction and cannot restore cleared session data', async () => {
    const store = new EvidenceStore()
    const queueRef: { current?: ExtractionQueue } = {}
    const repository = createRepository({
      onRemoveTask: (taskId) => store.deleteTask(taskId),
      onRemoveSession: (sessionId) => queueRef.current?.cancelSession(sessionId),
    })
    let extractionStarted!: () => void
    const started = new Promise<void>((resolve) => { extractionStarted = resolve })
    let aborted = false
    const queue = new ExtractionQueue(repository, store, async (input) => {
      extractionStarted()
      await new Promise<never>((_resolve, reject) => {
        input.signal?.addEventListener('abort', () => {
          aborted = true
          reject(new Error('cancelled'))
        }, { once: true })
      })
    })
    queueRef.current = queue

    const task = repository.create(owner, 'cancel active extraction')
    store.activateTask(task.id)
    store.put(task.id, 'file-1', 'original', Buffer.from('司机：测试员'))
    repository.addMaterials(owner, task.id, task.revision, [{ id: 'file-1', jobId: 'job-1', name: '资料.txt', digest: 'd', mimeType: 'text/plain', kind: 'other', status: 'processing', pages: 0, rows: [], observations: [], originalUrl: '/original' }])

    const processing = queue.processPending()
    await started
    repository.clearSession(owner)
    await processing

    expect(aborted).toBe(true)
    expect(store.byteLength).toBe(0)
    expect(repository.peekSession(owner)).toEqual({ sessionGeneration: 0, tasks: [] })
    repository.close()
  })
})
