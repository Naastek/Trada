import { createContractFileStorageHelper } from '@trada/core-db/folio-master'
import { HttpError } from './httpError.js'

export interface PactaFileStorage {
  saveFileBytes: (storageKey: string, data: Buffer) => void
  readFileBytes: (storageKey: string, notFoundMessage?: string) => Uint8Array
}

export function createPactaFileStorage(options: {
  storageDir?: string
  folioStorageDir?: string
} = {}): PactaFileStorage {
  const helper = createContractFileStorageHelper({
    storageDir: options.storageDir,
    folioStorageDir: options.folioStorageDir,
    createNotFoundError: (message) => new HttpError(404, message),
  })
  return {
    saveFileBytes: helper.saveFileBytes,
    readFileBytes: helper.readFileBytes,
  }
}
