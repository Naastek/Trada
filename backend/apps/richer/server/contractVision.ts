import { Worker as NodeWorker } from 'node:worker_threads'
import sharp from 'sharp'

import { HttpError } from './httpError.js'

export type ContractVisionImage = {
  mimeType: 'image/png' | 'image/jpeg'
  base64: string
  pageNumber: number
}

export type ContractVisionInput = {
  images: ContractVisionImage[]
  pagesProcessed: number
  pagesTotal: number
}

export type ContractVisionPreparer = {
  prepare(input: {
    data: Buffer
    mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
    fileName: string
    maxPages?: number
  }): Promise<ContractVisionInput>
}

const MAX_PAGES = 50
const PDF_TIMEOUT_MS = 120_000
const LONG_PDF_PAGE_THRESHOLD = 20
const STANDARD_PDF_PAGE_WIDTH = 2000
const LONG_PDF_PAGE_WIDTH = 1000
const PDF_RENDER_BATCH_SIZE = 5
const MAX_RENDERED_IMAGE_BYTES = 28 * 1024 * 1024
const PDF_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
;(async () => {
  let parser
  try {
    const data = Buffer.from(workerData.data)
    const { PDFDocument } = await import('pdf-lib')
    const document = await PDFDocument.load(data)
    const pagesTotal = document.getPageCount()
    if (pagesTotal > workerData.maxPages) {
      parentPort.postMessage({ ok: false, code: 'PAGE_LIMIT', pagesTotal })
      return
    }
    const { PDFParse } = await import('pdf-parse')
    const sharp = (await import('sharp')).default
    parser = new PDFParse({ data })
    const desiredWidth = pagesTotal > workerData.longPdfPageThreshold
      ? workerData.longPdfPageWidth
      : workerData.standardPdfPageWidth
    const jpegQuality = pagesTotal > workerData.longPdfPageThreshold ? 72 : 86
    const images = []
    let renderedImageBytes = 0
    for (let firstPage = 1; firstPage <= pagesTotal; firstPage += workerData.renderBatchSize) {
      const partial = Array.from(
        { length: Math.min(workerData.renderBatchSize, pagesTotal - firstPage + 1) },
        (_, index) => firstPage + index,
      )
      const screenshots = await parser.getScreenshot({ partial, desiredWidth, imageDataUrl: false })
      for (const page of screenshots.pages) {
        const image = await sharp(page.data)
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: jpegQuality, mozjpeg: true })
          .toBuffer()
        renderedImageBytes += image.byteLength
        if (renderedImageBytes > workerData.maxRenderedImageBytes) {
          parentPort.postMessage({ ok: false, code: 'INPUT_BUDGET', pagesTotal })
          return
        }
        images.push(image)
      }
    }
    parentPort.postMessage({ ok: true, pagesTotal, images })
  } catch {
    parentPort.postMessage({ ok: false, code: 'INVALID_PDF' })
  } finally {
    if (parser) await parser.destroy().catch(() => undefined)
    parentPort.close()
  }
})()
`

function renderPdfPages(data: Buffer, maxPages = MAX_PAGES): Promise<{ images: Uint8Array[]; pagesTotal: number }> {
  return new Promise((resolve, reject) => {
    const worker = new NodeWorker(PDF_WORKER_SOURCE, {
      eval: true,
      workerData: {
        data,
        maxPages,
        longPdfPageThreshold: LONG_PDF_PAGE_THRESHOLD,
        standardPdfPageWidth: STANDARD_PDF_PAGE_WIDTH,
        longPdfPageWidth: LONG_PDF_PAGE_WIDTH,
        renderBatchSize: PDF_RENDER_BATCH_SIZE,
        maxRenderedImageBytes: MAX_RENDERED_IMAGE_BYTES,
      },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    })
    let settled = false
    const finish = (error?: Error, result?: { images: Uint8Array[]; pagesTotal: number }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => undefined)
      if (error) reject(error)
      else resolve(result!)
    }
    const docLabel = maxPages === MAX_PAGES ? '合同' : '文件'
    const timer = setTimeout(() => finish(new HttpError(504, `${docLabel} PDF 页面渲染超时，请稍后重试`)), PDF_TIMEOUT_MS)
    timer.unref?.()
    worker.once('error', () => finish(new HttpError(503, `${docLabel} PDF 页面渲染暂时不可用，请稍后重试`)))
    worker.once('message', (message: { ok: boolean; code?: string; pagesTotal?: number; images?: Uint8Array[] }) => {
      if (message.ok && message.images && message.pagesTotal) return finish(undefined, { images: message.images, pagesTotal: message.pagesTotal })
      if (message.code === 'PAGE_LIMIT') return finish(new HttpError(422, `${docLabel}共 ${message.pagesTotal ?? '多'} 页，当前最多识别 ${maxPages} 页，请拆分后重试`))
      if (message.code === 'INPUT_BUDGET') return finish(new HttpError(422, `${docLabel}页面图像内容过大，无法在单次识别中安全处理，请压缩扫描质量后重试`))
      return finish(new HttpError(400, '文件不是有效 PDF'))
    })
    worker.once('exit', (code) => {
      if (!settled) finish(new HttpError(code === 0 ? 503 : 400, code === 0 ? `${docLabel} PDF 页面渲染未返回结果` : '文件不是有效 PDF'))
    })
  })
}

async function normalizeVisionImage(data: Buffer) {
  try {
    return await sharp(data, { limitInputPixels: 40_000_000 })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ width: 2000, height: 3000, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer()
  } catch {
    throw new HttpError(400, '文件不是有效的 PNG 或 JPEG 图片')
  }
}

export function createContractVisionPreparer(): ContractVisionPreparer {
  return {
    async prepare({ data, mimeType, maxPages }) {
      if (mimeType !== 'application/pdf') {
        const image = await normalizeVisionImage(data)
        return { images: [{ mimeType: 'image/jpeg', base64: image.toString('base64'), pageNumber: 1 }], pagesProcessed: 1, pagesTotal: 1 }
      }
      const rendered = await renderPdfPages(data, maxPages ?? MAX_PAGES)
      return {
        images: rendered.images.map((image, index) => ({ mimeType: 'image/jpeg', base64: Buffer.from(image).toString('base64'), pageNumber: index + 1 })),
        pagesProcessed: rendered.pagesTotal,
        pagesTotal: rendered.pagesTotal,
      }
    },
  }
}
