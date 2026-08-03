import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'

import { HttpError } from './httpError.js'

const execFileAsync = promisify(execFile)
const WORD_EXTENSIONS = new Set(['.doc', '.docx'])

export type PdfConverter = (input: Buffer, fileName: string) => Promise<Buffer>

export class UnsupportedContractFormatError extends HttpError {
  constructor(fileName: string) {
    super(400, `附件“${fileName}”格式不支持；仅支持 PDF、Word 文档`)
  }
}

export function isPdfFile(fileName: string, mimeType = ''): boolean {
  return extname(fileName).toLowerCase() === '.pdf' || mimeType === 'application/pdf'
}

export function isWordFile(fileName: string): boolean {
  return WORD_EXTENSIONS.has(extname(fileName).toLowerCase())
}

export function createPdfConverter(libreOfficeBin = process.env.LIBREOFFICE_BIN?.trim() || 'soffice'): PdfConverter {
  return async (input, fileName) => {
    if (isPdfFile(fileName)) {
      return input
    }

    if (!isWordFile(fileName)) {
      throw new UnsupportedContractFormatError(fileName)
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'seal-convert-'))
    const safeName = basename(fileName).replace(/[\\/:*?"<>|]+/g, '_') || 'contract.docx'
    const sourcePath = join(tempDir, safeName)

    try {
      await writeFile(sourcePath, input)
      await execFileAsync(
        libreOfficeBin,
        ['--headless', '--convert-to', 'pdf', '--outdir', tempDir, sourcePath],
        { timeout: 60_000 },
      )
      const convertedPath = join(tempDir, `${safeName.slice(0, -extname(safeName).length)}.pdf`)

      return await readFile(convertedPath)
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
      if (code === 'ENOENT') {
        throw new HttpError(503, 'Word 转 PDF 失败：服务器未安装 LibreOffice，请联系管理员处理，或先上传 PDF 文件')
      }

      throw new HttpError(422, error instanceof Error ? `Word 转 PDF 失败：${error.message}` : 'Word 转 PDF 失败')
    } finally {
      await rm(tempDir, { force: true, recursive: true })
    }
  }
}
