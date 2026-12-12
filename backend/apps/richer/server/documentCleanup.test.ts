import { describe, expect, it, vi } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { runPendingDocumentCleanup } from './documentCleanup.js'
import { MemoryDocumentStorage } from './documentStorage.js'

describe('Richer document cleanup outbox', () => {
  it('keeps failed cleanup jobs durable and removes them after a later successful retry', async () => {
    const repository = new MemoryRicherBusinessRepository()
    const storage = new MemoryDocumentStorage()
    repository.documentCleanupJobs.set('pending-file', { attempts: 0, lastError: '' })
    storage.files.set('pending-file', Buffer.from('contract'))
    const remove = vi.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('disk temporarily unavailable'))

    await runPendingDocumentCleanup(repository, storage)
    expect(repository.documentCleanupJobs.get('pending-file')).toEqual({ attempts: 1, lastError: 'disk temporarily unavailable' })
    expect(storage.files.has('pending-file')).toBe(true)

    remove.mockRestore()
    await runPendingDocumentCleanup(repository, storage)
    expect(repository.documentCleanupJobs.has('pending-file')).toBe(false)
    expect(storage.files.has('pending-file')).toBe(false)
  })
})
