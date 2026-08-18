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
  prepare(input: { data: Buffer; mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'; fileName: string }): Promise<ContractVisionInput>
}

const MAX_PAGES = 8
const PDF_TIMEOUT_MS = 45_000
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
    parser = new PDFParse({ data })
    const partial = Array.from({ length: pagesTotal }, (_, index) => index + 1)
    const screenshots = await parser.getScreenshot({ partial, desiredWidth: 2000, imageDataUrl: false })
    parentPort.postMessage({ ok: true, pagesTotal, images: screenshots.pages.map((page) => page.data) })
  } catch {
    parentPort.postMessage({ ok: false, code: 'INVALID_PDF' })
  } finally {
    if (parser) await parser.destroy().catch(() => undefined)
    parentPort.close()
  }
})()
`

function renderPdfPages(data: Buffer): Promise<{ images: Uint8Array[]; pagesTotal: number }> {
  return new Promise((resolve, reject) => {
    const worker = new NodeWorker(PDF_WORKER_SOURCE, {
      eval: true,
      workerData: { data, maxPages: MAX_PAGES },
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
    const timer = setTimeout(() => finish(new HttpError(504, '合同 PDF 页面渲染超时，请稍后重试')), PDF_TIMEOUT_MS)
    timer.unref?.()
    worker.once('error', () => finish(new HttpError(503, '合同 PDF 页面渲染暂时不可用，请稍后重试')))
    worker.once('message', (message: { ok: boolean; code?: string; pagesTotal?: number; images?: Uint8Array[] }) => {
      if (message.ok && message.images && message.pagesTotal) return finish(undefined, { images: message.images, pagesTotal: message.pagesTotal })
      if (message.code === 'PAGE_LIMIT') return finish(new HttpError(422, `合同共 ${message.pagesTotal ?? '多'} 页，当前最多识别 ${MAX_PAGES} 页，请拆分后重试`))
      return finish(new HttpError(400, '文件不是有效 PDF'))
    })
    worker.once('exit', (code) => {
      if (!settled) finish(new HttpError(code === 0 ? 503 : 400, code === 0 ? '合同 PDF 页面渲染未返回结果' : '文件不是有效 PDF'))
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
    async prepare({ data, mimeType }) {
      if (mimeType !== 'application/pdf') {
        const image = await normalizeVisionImage(data)
        return { images: [{ mimeType: 'image/jpeg', base64: image.toString('base64'), pageNumber: 1 }], pagesProcessed: 1, pagesTotal: 1 }
      }
      const rendered = await renderPdfPages(data)
      const pageImages = await Promise.all(rendered.images.map((image) => normalizeVisionImage(Buffer.from(image))))
      return {
        images: pageImages.map((image, index) => ({ mimeType: 'image/jpeg', base64: image.toString('base64'), pageNumber: index + 1 })),
        pagesProcessed: rendered.pagesTotal,
        pagesTotal: rendered.pagesTotal,
      }
    },
  }
}
