import type { RicherBusinessRepository } from './businessRepositoryTypes.js'
import type { DocumentStorage } from './documentStorage.js'

export async function runPendingDocumentCleanup(repository: RicherBusinessRepository, storage: DocumentStorage) {
  const storageKeys = await repository.listPendingDocumentCleanup()
  await Promise.all(storageKeys.map(async (storageKey) => {
    try {
      await storage.remove(storageKey)
      await repository.completeDocumentCleanup(storageKey)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await repository.failDocumentCleanup(storageKey, message)
      console.warn('[richer-document-cleanup]', { storageKey, error: message })
    }
  }))
}
