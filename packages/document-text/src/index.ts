import { createRequire } from 'node:module'
import { Worker as NodeWorker } from 'node:worker_threads'
import sharp from 'sharp'
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js'

export type DocumentMimeType = 'application/pdf' | 'image/png' | 'image/jpeg'
export type DocumentTextMethod = 'pdf_text' | 'ocr' | 'hybrid' | 'none'
export type PdfTextStrategy = 'prefer_text' | 'hybrid'
export type DocumentTextErrorCode = 'invalid_document' | 'limit_exceeded' | 'timeout' | 'unavailable'
export type DocumentTextExtraction = {
  text: string
  method: DocumentTextMethod
  pagesProcessed: number
  pagesTotal: number
  truncated: boolean
}

export class DocumentTextError extends Error {
  constructor(message = '文档文字识别服务暂时不可用，请稍后重试。', readonly code: DocumentTextErrorCode = 'unavailable') {
    super(message)
    this.name = 'DocumentTextError'
  }
}

const require = createRequire(import.meta.url)
const chineseLanguage = require('@tesseract.js-data/chi_sim') as { code: string; gzip: boolean; langPath: string }
const PAGE_TIMEOUT_MS = 45_000
const JOB_TIMEOUT_MS = 120_000
const PDF_TIMEOUT_MS = 30_000
const MAX_PENDING_JOBS = 2
let workerPromise: Promise<TesseractWorker> | undefined
let extractionQueue: Promise<void> = Promise.resolve()
let pendingJobs = 0

function meaningfulCharacterCount(text: string) {
  return (text.match(/[\p{Script=Han}\p{L}\p{N}]/gu) ?? []).length
}

export function normalizeDocumentText(text: string) {
  return text.normalize('NFKC').replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '').trim()
}

export function hasUsableDocumentText(text: string) {
  return meaningfulCharacterCount(text) >= 40
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DocumentTextError(message, 'timeout')), timeoutMs)
    timer.unref?.()
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      () => { clearTimeout(timer); reject(new DocumentTextError()) },
    )
  })
}

async function getWorker() {
  workerPromise ??= createWorker(chineseLanguage.code, undefined, {
    langPath: chineseLanguage.langPath,
    cacheMethod: 'none',
    gzip: chineseLanguage.gzip,
  }).catch((error) => {
    workerPromise = undefined
    throw error
  })
  return workerPromise
}

async function resetChineseOcrWorker() {
  const current = workerPromise
  workerPromise = undefined
  if (current) await current.then((worker) => worker.terminate()).catch(() => undefined)
}

export async function terminateChineseOcrWorker() {
  await resetChineseOcrWorker()
  extractionQueue = Promise.resolve()
  pendingJobs = 0
}

export async function recognizeChinesePage(image: Buffer): Promise<string> {
  try {
    const worker = await getWorker()
    const result = await withTimeout(worker.recognize(image), PAGE_TIMEOUT_MS, 'OCR 识别超时，请稍后重试。')
    return normalizeDocumentText(result.data.text)
  } catch (error) {
    await resetChineseOcrWorker()
    if (error instanceof DocumentTextError) throw error
    throw new DocumentTextError('OCR 服务暂时不可用，请稍后重试。')
  }
}

async function preparePage(image: Buffer) {
  return sharp(image, { limitInputPixels: 40_000_000 })
    .rotate()
    .removeAlpha()
    .grayscale()
    .normalize()
    .sharpen()
    .resize({ width: 2200, height: 3000, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer()
}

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
      const error = new Error('PDF page limit exceeded')
      error.code = 'PAGE_LIMIT'
      error.pagesTotal = pagesTotal
      throw error
    }
    const { PDFParse } = await import('pdf-parse')
    parser = new PDFParse({ data })
    if (workerData.action === 'text') {
      const parsed = await parser.getText()
      const text = parsed.pages.map((page) => page.text).join('\n')
      if (text.length > workerData.maxCharacters) {
        const error = new Error('PDF text limit exceeded')
        error.code = 'TEXT_LIMIT'
        throw error
      }
      parentPort.postMessage({ ok: true, result: { text, pagesTotal } })
    } else {
      const screenshot = await parser.getScreenshot({ partial: [workerData.pageNumber], desiredWidth: 2200, imageDataUrl: false })
      parentPort.postMessage({ ok: true, result: { image: screenshot.pages[0].data, pagesTotal } })
    }
  } catch (error) {
    parentPort.postMessage({ ok: false, code: error && error.code, pagesTotal: error && error.pagesTotal, message: error instanceof Error ? error.message : 'PDF processing failed' })
  } finally {
    if (parser) await parser.destroy().catch(() => undefined)
    parentPort.close()
  }
})()
`

function runPdfWorker<T>(data: Buffer, workerData: Record<string, unknown>, activeWorkers: Set<NodeWorker>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const worker = new NodeWorker(PDF_WORKER_SOURCE, {
      eval: true,
      workerData: { ...workerData, data },
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    })
    activeWorkers.add(worker)
    let settled = false
    const finish = (error?: Error, result?: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => undefined).finally(() => {
        activeWorkers.delete(worker)
        error ? reject(error) : resolve(result as T)
      })
    }
    const timer = setTimeout(() => finish(new DocumentTextError('PDF 解析超时，请稍后重试。', 'timeout')), PDF_TIMEOUT_MS)
    timer.unref?.()
    worker.once('error', () => finish(new DocumentTextError('PDF 解析服务暂时不可用，请稍后重试。')))
    worker.once('message', (message: { ok: boolean; result?: T; code?: string; pagesTotal?: number }) => {
      if (message.ok) return finish(undefined, message.result)
      if (message.code === 'PAGE_LIMIT') return finish(new DocumentTextError(`PDF 共 ${message.pagesTotal ?? '多'} 页，超过本次允许识别的页数。`, 'limit_exceeded'))
      if (message.code === 'TEXT_LIMIT') return finish(new DocumentTextError('PDF 可提取文字超过本次处理上限。', 'limit_exceeded'))
      return finish(new DocumentTextError('文件不是有效 PDF。', 'invalid_document'))
    })
    worker.once('exit', (code) => { if (!settled) finish(new DocumentTextError(code === 0 ? 'PDF 解析未返回结果，请稍后重试。' : 'PDF 解析服务暂时不可用，请稍后重试。')) })
  })
}

async function runBoundedJob<T>(job: (activeWorkers: Set<NodeWorker>) => Promise<T>) {
  const activeWorkers = new Set<NodeWorker>()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let timeoutReject: ((error: Error) => void) | undefined
  const timeout = new Promise<never>((_, reject) => { timeoutReject = reject })
  const operation = job(activeWorkers)
  timer = setTimeout(() => {
    timedOut = true
    for (const worker of activeWorkers) void worker.terminate().catch(() => undefined)
    void resetChineseOcrWorker()
    timeoutReject?.(new DocumentTextError('文档文字识别超时，请稍后重试。', 'timeout'))
  }, JOB_TIMEOUT_MS)
  timer.unref?.()
  try {
    return await Promise.race([operation, timeout])
  } catch (error) {
    if (timedOut) await operation.catch(() => undefined)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    await Promise.allSettled([...activeWorkers].map((worker) => worker.terminate()))
  }
}

async function queueJob<T>(job: () => Promise<T>) {
  if (pendingJobs >= MAX_PENDING_JOBS) throw new DocumentTextError('OCR 正在处理其他文件，请稍后重试。')
  pendingJobs += 1
  const queued = extractionQueue.then(job)
  extractionQueue = queued.then(() => undefined, () => undefined)
  try { return await queued } finally { pendingJobs -= 1 }
}

export async function extractDocumentText(input: {
  data: Buffer
  mimeType: DocumentMimeType
  maxPages?: number
  maxCharacters?: number
  pdfTextStrategy?: PdfTextStrategy
}): Promise<DocumentTextExtraction> {
  return queueJob(async () => runBoundedJob(async (activeWorkers) => {
    const maxPages = Math.max(1, input.maxPages ?? 8)
    const maxCharacters = Math.max(1, input.maxCharacters ?? 60_000)
    if (input.mimeType !== 'application/pdf') {
      const text = await recognizeChinesePage(await preparePage(input.data))
      if (text.length > maxCharacters) throw new DocumentTextError('图片可提取文字超过本次处理上限。', 'limit_exceeded')
      return { text, method: text ? 'ocr' : 'none', pagesProcessed: 1, pagesTotal: 1, truncated: false }
    }

    const limits = { maxPages, maxCharacters }
    const embedded = await runPdfWorker<{ text: string; pagesTotal: number }>(input.data, { action: 'text', ...limits }, activeWorkers)
    const embeddedText = normalizeDocumentText(embedded.text)
    const useHybridPdfText = input.pdfTextStrategy === 'hybrid'
    if (hasUsableDocumentText(embeddedText) && !useHybridPdfText) {
      return { text: embeddedText, method: 'pdf_text', pagesProcessed: embedded.pagesTotal, pagesTotal: embedded.pagesTotal, truncated: false }
    }

    const pagesProcessed = embedded.pagesTotal
    const pages: string[] = []
    for (let pageNumber = 1; pageNumber <= pagesProcessed; pageNumber += 1) {
      const rendered = await runPdfWorker<{ image: Uint8Array }>(input.data, { action: 'render', pageNumber, ...limits }, activeWorkers)
      pages.push(await recognizeChinesePage(await preparePage(Buffer.from(rendered.image))))
      if (pages.join('\n').length > maxCharacters) throw new DocumentTextError('OCR 可提取文字超过本次处理上限。', 'limit_exceeded')
    }
    const ocrText = normalizeDocumentText(pages.join('\n'))
    const text = normalizeDocumentText([embeddedText, ocrText].filter(Boolean).join('\n'))
    if (text.length > maxCharacters) throw new DocumentTextError('PDF 合并提取文字超过本次处理上限。', 'limit_exceeded')
    return { text, method: embeddedText && ocrText ? 'hybrid' : ocrText ? 'ocr' : embeddedText ? 'pdf_text' : 'none', pagesProcessed, pagesTotal: embedded.pagesTotal, truncated: false }
  }))
}
