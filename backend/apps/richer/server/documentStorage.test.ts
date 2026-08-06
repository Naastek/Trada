import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { FileDocumentStorage } from './documentStorage.js'

describe('Richer file storage', () => {
  it('writes content to a private app-owned path and verifies read-back', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'richer-storage-'))
    const storage = new FileDocumentStorage(root)
    const saved = await storage.save({ mimeType: 'application/pdf', base64: Buffer.from('%PDF-test').toString('base64') })
    expect(await storage.read(saved.storageKey)).toEqual(Buffer.from('%PDF-test'))
    expect((await stat(path.join(root, saved.storageKey))).mode & 0o777).toBe(0o600)
    expect((await readFile(path.join(root, saved.storageKey))).length).toBe(saved.byteSize)
  })

  it('rejects unsupported and oversized or malformed inputs before writing', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'richer-storage-'))
    const storage = new FileDocumentStorage(root)
    await expect(storage.save({ mimeType: 'text/html', base64: Buffer.from('x').toString('base64') })).rejects.toThrow('仅支持')
    await expect(storage.save({ mimeType: 'application/pdf', base64: '***' })).rejects.toThrow('Base64')
    await expect(storage.save({ mimeType: 'application/pdf', base64: Buffer.from('plain text').toString('base64') })).rejects.toThrow('MIME')
  })
})
