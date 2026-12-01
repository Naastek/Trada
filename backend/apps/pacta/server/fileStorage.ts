import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { HttpError } from './httpError.js'

export interface PactaFileStorage {
  saveFileBytes: (storageKey: string, data: Buffer) => void
  readFileBytes: (storageKey: string, notFoundMessage?: string) => Uint8Array
}

export function createPactaFileStorage(options: {
  storageDir?: string
  folioStorageDir?: string
} = {}): PactaFileStorage {
  const storageDir = options.storageDir ? path.resolve(options.storageDir) : null
  const folioStorageDir = options.folioStorageDir ? path.resolve(options.folioStorageDir) : null
  const memoryFiles = new Map<string, Uint8Array>()

  const saveFileBytes = (storageKey: string, data: Buffer) => {
    const safeName = path.basename(storageKey)
    if (storageDir) {
      mkdirSync(storageDir, { recursive: true })
      writeFileSync(path.join(storageDir, safeName), data)
    }
    if (folioStorageDir && folioStorageDir !== storageDir) {
      try {
        mkdirSync(folioStorageDir, { recursive: true })
        writeFileSync(path.join(folioStorageDir, safeName), data)
      } catch {
        // Folio storage directory may not be mounted in isolated dev/test environments.
      }
    }
    if (!storageDir) {
      memoryFiles.set(safeName, new Uint8Array(data))
    }
  }

  const readFileBytes = (storageKey: string, notFoundMessage = '附件文件不存在'): Uint8Array => {
    const safeName = path.basename(storageKey)
    const candidates = [storageDir, folioStorageDir].filter((dir): dir is string => Boolean(dir))
    for (const dir of candidates) {
      const fullPath = path.join(dir, safeName)
      if (existsSync(fullPath)) {
        return readFileSync(fullPath)
      }
    }
    const mem = memoryFiles.get(safeName)
    if (mem) return mem
    throw new HttpError(404, notFoundMessage)
  }

  return { saveFileBytes, readFileBytes }
}
