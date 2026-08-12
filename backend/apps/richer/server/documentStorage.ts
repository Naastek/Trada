import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { HttpError } from './httpError.js'

const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg'])
export const MAX_RICHER_DOCUMENT_BYTES = 10 * 1024 * 1024

export interface DocumentStorage {
  save(input: { base64: string; mimeType: string }): Promise<{ storageKey: string; byteSize: number; sha256: string }>
  read(storageKey: string): Promise<Buffer>
  remove(storageKey: string): Promise<void>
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
  constructor(private readonly root: string) {}
  async save(input: { base64: string; mimeType: string }) {
    const buffer = validatedDocument(input)
    const storageKey = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}.bin`
    const target = path.join(this.root, storageKey)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, buffer, { flag: 'wx', mode: 0o600 })
    return { storageKey, byteSize: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
  }
  async read(storageKey: string) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9a-f-]+\.bin$/.test(storageKey)) throw new HttpError(400, '文件存储键无效')
    return readFile(path.join(this.root, storageKey))
  }
  async remove(storageKey: string) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9a-f-]+\.bin$/.test(storageKey)) throw new HttpError(400, '文件存储键无效')
    await rm(path.join(this.root, storageKey), { force: true })
  }
}

export class MemoryDocumentStorage implements DocumentStorage {
  readonly files = new Map<string, Buffer>()
  async save(input: { base64: string; mimeType: string }) {
    const buffer = validatedDocument(input); const storageKey = randomUUID(); this.files.set(storageKey, buffer)
    return { storageKey, byteSize: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
  }
  async read(storageKey: string) { const file = this.files.get(storageKey); if (!file) throw new HttpError(404, '文件不存在'); return file }
  async remove(storageKey: string) { this.files.delete(storageKey) }
}
