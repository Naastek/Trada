import { createHash, randomUUID } from 'node:crypto'
import { chown, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { HttpError } from './httpError.js'

const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg'])
export const MAX_RICHER_DOCUMENT_BYTES = 10 * 1024 * 1024

const RICHER_STORAGE_KEY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9a-f-]+\.bin$/
const FOLIO_STORAGE_KEY_RE = /^[0-9a-f]{64}(?:\.[A-Za-z0-9]{1,15})?$/

export function isRicherStorageKey(storageKey: string): boolean {
  return RICHER_STORAGE_KEY_RE.test(storageKey)
}

export function isFolioStorageKey(storageKey: string): boolean {
  return FOLIO_STORAGE_KEY_RE.test(storageKey)
}

export function isValidDocumentStorageKey(storageKey: string): boolean {
  return isRicherStorageKey(storageKey) || isFolioStorageKey(storageKey)
}

export interface DocumentStorage {
  save(input: { base64: string; mimeType: string }): Promise<{ storageKey: string; byteSize: number; sha256: string }>
  read(storageKey: string): Promise<Buffer>
  remove(storageKey: string): Promise<void>
  mirrorToFolio?(storageKey: string): Promise<void>
}

function decodeDocument(base64: string) {
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new HttpError(400, '文件内容不是有效 Base64')
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0) throw new HttpError(400, '文件不能为空')
  if (buffer.length > MAX_RICHER_DOCUMENT_BYTES) throw new HttpError(413, '文件不能超过 10 MB')
  return buffer
}

function matchesMagic(buffer: Buffer, mimeType: string) {
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))
  if (mimeType === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (mimeType === 'image/jpeg') return buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9
  return false
}

export function validatedDocument(input: { base64: string; mimeType: string }) {
  if (!ALLOWED_MIME.has(input.mimeType)) throw new HttpError(400, '仅支持 PDF、PNG 和 JPEG')
  const buffer = decodeDocument(input.base64)
  if (!matchesMagic(buffer, input.mimeType)) throw new HttpError(400, '文件内容与 MIME 类型不匹配')
  return buffer
}

export class FileDocumentStorage implements DocumentStorage {
  constructor(
    private readonly root: string,
    private readonly folioStorageDir?: string,
  ) {}

  async save(input: { base64: string; mimeType: string }) {
    const buffer = validatedDocument(input)
    const storageKey = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}.bin`
    const target = path.join(this.root, storageKey)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, buffer, { flag: 'wx', mode: 0o600 })
    return { storageKey, byteSize: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
  }

  async read(storageKey: string) {
    if (!isValidDocumentStorageKey(storageKey)) throw new HttpError(400, '文件存储键无效')
    const baseName = path.basename(storageKey)
    const candidates = isRicherStorageKey(storageKey)
      ? [
          path.join(this.root, storageKey),
          ...(this.folioStorageDir ? [path.join(this.folioStorageDir, baseName)] : []),
        ]
      : [
          ...(this.folioStorageDir ? [path.join(this.folioStorageDir, baseName)] : []),
          path.join(this.root, baseName),
        ]

    for (const candidate of candidates) {
      try {
        return await readFile(candidate)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    }
    throw new HttpError(404, '文件不存在')
  }

  async remove(storageKey: string) {
    if (!isValidDocumentStorageKey(storageKey)) throw new HttpError(400, '文件存储键无效')
    // Never delete files from Folio's shared directory; only clean up Richer-owned files.
    if (!isRicherStorageKey(storageKey)) return
    await rm(path.join(this.root, storageKey), { force: true })
  }

  async mirrorToFolio(storageKey: string) {
    if (!this.folioStorageDir || !isRicherStorageKey(storageKey)) return
    let dirStat
    try {
      dirStat = await stat(this.folioStorageDir)
      if (!dirStat.isDirectory()) return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }

    const baseName = path.basename(storageKey)
    const target = path.join(this.folioStorageDir, baseName)
    const alreadyExists = await stat(target).then(() => true, () => false)
    if (alreadyExists) return

    const content = await readFile(path.join(this.root, storageKey))
    const tmpTarget = path.join(this.folioStorageDir, `.${baseName}.${randomUUID()}.tmp`)
    try {
      await writeFile(tmpTarget, content, { flag: 'wx', mode: 0o600 })
      // Preserve Folio directory ownership (e.g. ubuntu:ubuntu on host) when container runs as root.
      if (typeof process.getuid === 'function' && process.getuid() === 0 && (dirStat.uid !== 0 || dirStat.gid !== 0)) {
        await chown(tmpTarget, dirStat.uid, dirStat.gid)
      }
      await rename(tmpTarget, target)
    } catch (error) {
      await rm(tmpTarget, { force: true }).catch(() => undefined)
      throw error
    }
  }
}

export class MemoryDocumentStorage implements DocumentStorage {
  readonly files = new Map<string, Buffer>()
  readonly mirroredToFolio = new Set<string>()
  async save(input: { base64: string; mimeType: string }) {
    const buffer = validatedDocument(input); const storageKey = randomUUID(); this.files.set(storageKey, buffer)
    return { storageKey, byteSize: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
  }
  async read(storageKey: string) { const file = this.files.get(storageKey); if (!file) throw new HttpError(404, '文件不存在'); return file }
  async remove(storageKey: string) { this.files.delete(storageKey) }
  async mirrorToFolio(storageKey: string) { if (this.files.has(storageKey)) this.mirroredToFolio.add(storageKey) }
}
