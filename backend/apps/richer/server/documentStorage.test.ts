import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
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

  it('reads Folio-uploaded sha256 attachments from folioStorageDir and mirrors Richer uploads to Folio', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'richer-storage-'))
    const folioDir = await mkdtemp(path.join(tmpdir(), 'folio-storage-'))
    const storage = new FileDocumentStorage(root, folioDir)

    // 1. Folio-uploaded file (${sha256}.pdf) in folioDir -> readable by Richer
    const folioKey = `${'a'.repeat(64)}.pdf`
    const folioPdf = Buffer.from('%PDF-folio-original')
    await writeFile(path.join(folioDir, folioKey), folioPdf, { mode: 0o600 })
    expect(await storage.read(folioKey)).toEqual(folioPdf)

    // Removing a Folio key from Richer cleanup must never delete Folio's shared file
    await storage.remove(folioKey)
    expect(await readFile(path.join(folioDir, folioKey))).toEqual(folioPdf)

    // 2. Richer-uploaded file mirrored to folioDir under path.basename(storageKey)
    const richerPdf = Buffer.from('%PDF-richer-contract')
    const saved = await storage.save({ mimeType: 'application/pdf', base64: richerPdf.toString('base64') })
    await storage.mirrorToFolio(saved.storageKey)
    const mirroredPath = path.join(folioDir, path.basename(saved.storageKey))
    expect(await readFile(mirroredPath)).toEqual(richerPdf)
    expect((await stat(mirroredPath)).mode & 0o777).toBe(0o600)

    // 3. Rejects path traversal and invalid storage keys
    await expect(storage.read('../etc/passwd')).rejects.toThrow('文件存储键无效')
    await expect(storage.read('2026-11-26/not-valid-key.pdf')).rejects.toThrow('文件存储键无效')
  })
})
