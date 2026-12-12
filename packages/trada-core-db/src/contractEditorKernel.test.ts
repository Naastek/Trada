import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ContractEditorValidationError } from './contractEditor.js'
import {
  buildContractAttachmentContentDisposition,
  createContractFileStorageHelper,
  mapContractEditorError,
  MAX_CONTRACT_FILE_BYTES,
  validateContractAttachmentUpload,
} from './contractEditorKernel.js'
import { FolioContractError } from './contracts.js'

class TestHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const createError = (status: number, message: string) => new TestHttpError(status, message)
const isPassthrough = (error: unknown) => error instanceof TestHttpError

describe('contractEditorKernel helpers', () => {
  it('maps domain, validation, and heuristic errors without altering passthrough HTTP errors', () => {
    const existing = new TestHttpError(403, 'forbidden')
    expect(() => mapContractEditorError(existing, createError, isPassthrough)).toThrow(existing)

    expect(() =>
      mapContractEditorError(new ContractEditorValidationError('参数校验失败', 422), createError, isPassthrough),
    ).toThrow(expect.objectContaining({ status: 422, message: '参数校验失败' }))

    expect(() =>
      mapContractEditorError(new FolioContractError('CONFLICT', '合同冲突', 409), createError, isPassthrough),
    ).toThrow(expect.objectContaining({ status: 409, message: '合同冲突' }))

    expect(() => mapContractEditorError(new Error('目标合同不存在'), createError, isPassthrough)).toThrow(
      expect.objectContaining({ status: 404 }),
    )
    expect(() => mapContractEditorError(new Error('合同已被其他人修改'), createError, isPassthrough)).toThrow(
      expect.objectContaining({ status: 409 }),
    )
    expect(() => mapContractEditorError(new Error('日期无效'), createError, isPassthrough)).toThrow(
      expect.objectContaining({ status: 400 }),
    )
  })

  it('validates attachment headers, MIME type, size limit, and SHA-256 storage key', () => {
    const bytes = Buffer.from('%PDF-1.7 sample contract')
    const validated = validateContractAttachmentUpload(
      {
        encodedFileName: encodeURIComponent('采购合同 2026.pdf'),
        contentType: 'application/pdf; charset=binary',
        body: bytes,
      },
      createError,
    )
    expect(validated.fileName).toBe('采购合同 2026.pdf')
    expect(validated.mimeType).toBe('application/pdf')
    expect(validated.byteSize).toBe(bytes.length)
    expect(validated.storageKey).toBe(`${validated.sha256}.pdf`)

    expect(() =>
      validateContractAttachmentUpload({ contentType: 'application/pdf', body: bytes }, createError),
    ).toThrow(expect.objectContaining({ status: 400, message: '缺少 x-file-name' }))

    expect(() =>
      validateContractAttachmentUpload(
        { encodedFileName: '%E0%A4%A', contentType: 'application/pdf', body: bytes },
        createError,
      ),
    ).toThrow(expect.objectContaining({ status: 400, message: 'x-file-name 无效' }))

    expect(() =>
      validateContractAttachmentUpload(
        { encodedFileName: encodeURIComponent('../evil.pdf'), contentType: 'application/pdf', body: bytes },
        createError,
      ),
    ).toThrow(expect.objectContaining({ status: 400, message: '附件名称无效' }))

    expect(() =>
      validateContractAttachmentUpload(
        { encodedFileName: encodeURIComponent('notes.txt'), contentType: 'text/plain', body: bytes },
        createError,
      ),
    ).toThrow(expect.objectContaining({ status: 400 }))

    expect(() =>
      validateContractAttachmentUpload(
        {
          encodedFileName: encodeURIComponent('huge.pdf'),
          contentType: 'application/pdf',
          body: Buffer.alloc(MAX_CONTRACT_FILE_BYTES + 1),
        },
        createError,
      ),
    ).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('formats inline and attachment content-disposition headers', () => {
    expect(buildContractAttachmentContentDisposition('合同.pdf', true)).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent('合同.pdf')}`,
    )
    expect(buildContractAttachmentContentDisposition('合同.pdf', false)).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('合同.pdf')}`,
    )
  })

  it('persists and reads bytes across primary and mirror directories or in-memory fallback', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'core-db-contract-storage-'))
    try {
      const primaryDir = path.join(dir, 'primary')
      const mirrorDir = path.join(dir, 'mirror')
      const helper = createContractFileStorageHelper({
        storageDir: primaryDir,
        folioStorageDir: mirrorDir,
        createNotFoundError: (msg) => createError(404, msg),
      })
      const payload = Buffer.from('contract-bytes')
      helper.saveFileBytes('abc123.pdf', payload)
      expect(Buffer.from(helper.readFileBytes('abc123.pdf')).toString()).toBe('contract-bytes')
      expect(readFileSync(path.join(mirrorDir, 'abc123.pdf')).toString()).toBe('contract-bytes')

      const memoryHelper = createContractFileStorageHelper({
        createNotFoundError: (msg) => createError(404, msg),
      })
      memoryHelper.saveFileBytes('mem.pdf', payload)
      expect(Buffer.from(memoryHelper.readFileBytes('mem.pdf')).toString()).toBe('contract-bytes')
      expect(() => memoryHelper.readFileBytes('missing.pdf', '自定义缺失')).toThrow(
        expect.objectContaining({ status: 404, message: '自定义缺失' }),
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
