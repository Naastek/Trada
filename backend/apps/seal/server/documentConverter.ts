import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'

import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'

import { HttpError } from './httpError.js'
import { normalizeA4WorkingPaper } from './workingPaper.js'

const execFileAsync = promisify(execFile)
const WORD_EXTENSIONS = new Set(['.doc', '.docx'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg'])
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg'])
const MAX_IMAGE_PIXELS = 50_000_000
const A4_PORTRAIT = { width: 595.28, height: 841.89 }
const A4_300_DPI = { width: 2480, height: 3508 }

export type PdfConverter = (input: Buffer, fileName: string, mimeType?: string) => Promise<Buffer>

export class UnsupportedContractFormatError extends HttpError {
  constructor(fileName: string, message = `附件“${fileName}”格式不支持；仅支持 PDF、Word 或 PNG/JPEG 图片`) {
    super(400, message)
  }
}

class InvalidContractImageError extends UnsupportedContractFormatError {
  constructor(fileName: string) {
    super(fileName, `图片“${fileName}”无法读取，请确认文件未损坏且为 PNG 或 JPEG 格式`)
  }
}

function normalizedMimeType(mimeType: string): string {
  return mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

export function isPdfFile(fileName: string, mimeType = ''): boolean {
  return extname(fileName).toLowerCase() === '.pdf' || normalizedMimeType(mimeType) === 'application/pdf'
}

export function isWordFile(fileName: string): boolean {
  return WORD_EXTENSIONS.has(extname(fileName).toLowerCase())
}

export function isImageFile(fileName: string, mimeType = ''): boolean {
  return IMAGE_EXTENSIONS.has(extname(fileName).toLowerCase()) || IMAGE_MIME_TYPES.has(normalizedMimeType(mimeType))
}

export function isSupportedContractFile(fileName: string, mimeType = ''): boolean {
  return isPdfFile(fileName, mimeType) || isWordFile(fileName) || isImageFile(fileName, mimeType)
}

async function imageToPdf(input: Buffer, fileName: string): Promise<Buffer> {
  try {
    const source = sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS, sequentialRead: true })
    const metadata = await source.metadata()
    if (metadata.format !== 'png' && metadata.format !== 'jpeg') {
      throw new UnsupportedContractFormatError(fileName)
    }
    if (!metadata.width || !metadata.height) {
      throw new Error('无法读取图片尺寸')
    }

    const swapsDimensions = [5, 6, 7, 8].includes(metadata.orientation ?? 1)
    const orientedWidth = swapsDimensions ? metadata.height : metadata.width
    const orientedHeight = swapsDimensions ? metadata.width : metadata.height
    const targetPixels = orientedWidth > orientedHeight
      ? { width: A4_300_DPI.height, height: A4_300_DPI.width }
      : A4_300_DPI
    const normalized = source
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ ...targetPixels, fit: 'inside', withoutEnlargement: true })
    const converted = metadata.format === 'png'
      ? await normalized.png().toBuffer({ resolveWithObject: true })
      : await normalized.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true })
    const { width, height } = converted.info
    if (!width || !height) {
      throw new Error('无法读取图片尺寸')
    }

    const pdf = await PDFDocument.create()
    const pageSize = width > height
      ? { width: A4_PORTRAIT.height, height: A4_PORTRAIT.width }
      : A4_PORTRAIT
    const page = pdf.addPage([pageSize.width, pageSize.height])
    const embedded = metadata.format === 'png'
      ? await pdf.embedPng(converted.data)
      : await pdf.embedJpg(converted.data)
    const scale = Math.min(pageSize.width / width, pageSize.height / height)
    const renderedWidth = width * scale
    const renderedHeight = height * scale

    page.drawImage(embedded, {
      x: (pageSize.width - renderedWidth) / 2,
      y: (pageSize.height - renderedHeight) / 2,
      width: renderedWidth,
      height: renderedHeight,
    })

    return Buffer.from(await pdf.save())
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new InvalidContractImageError(fileName)
  }
}

export function createPdfConverter(libreOfficeBin = process.env.LIBREOFFICE_BIN?.trim() || 'soffice'): PdfConverter {
  return async (input, fileName, mimeType = '') => {
    if (isImageFile(fileName, mimeType)) {
      return (await normalizeA4WorkingPaper(await imageToPdf(input, fileName))).bytes
    }

    if (isPdfFile(fileName, mimeType)) {
      return (await normalizeA4WorkingPaper(input)).bytes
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

      return (await normalizeA4WorkingPaper(await readFile(convertedPath))).bytes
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
