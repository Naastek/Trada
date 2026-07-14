import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { Worker as NodeWorker } from 'node:worker_threads'
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js'

export type PdfTextMethod = 'pdf_text' | 'ocr' | 'none'
export interface PdfTextExtraction { text: string; method: PdfTextMethod; pagesProcessed: number; pagesTotal: number; truncated: boolean }
export type OcrPage = (image: Buffer) => Promise<string>

export class PdfOcrError extends Error {
  constructor(message = 'OCR 服务暂时不可用，请稍后重试。') { super(message); this.name = 'PdfOcrError' }
}
export class InvalidPdfError extends Error {
  constructor(filename = '') { super(`文件不是有效 PDF${filename ? `：${filename}` : ''}`); this.name = 'InvalidPdfError' }
}

const require = createRequire(import.meta.url)
const chineseLanguage = require('@tesseract.js-data/chi_sim') as { code: string; gzip: boolean; langPath: string }
const MAX_OCR_PAGES = 3
const MAX_PENDING_OCR_JOBS = 2
const OCR_JOB_TIMEOUT_MS = 90_000
const OCR_PAGE_TIMEOUT_MS = 45_000
const PDF_TEXT_TIMEOUT_MS = 20_000
const PDF_RENDER_TIMEOUT_MS = 30_000
const INVOICE_TEXT_SIGNALS = ['发票', '项目名称', '购买方', '销售方', '价税合计', '开票日期', '统一社会信用代码', '行程单']
let workerPromise: Promise<TesseractWorker> | undefined
let extractionQueue: Promise<void> = Promise.resolve()
let pendingExtractionJobs = 0

function meaningfulCharacterCount(text: string) {
  return (text.match(/[\p{Script=Han}\p{L}\p{N}]/gu) ?? []).length
}

export function hasUsablePdfText(text: string) {
  const signalCount = INVOICE_TEXT_SIGNALS.filter((signal) => text.includes(signal)).length
  return meaningfulCharacterCount(text) >= 80 || (meaningfulCharacterCount(text) >= 12 && signalCount >= 2)
}

export function normalizeOcrText(text: string) {
  return text.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '').trim()
}

async function resetWorker() {
  const currentWorker = workerPromise
  workerPromise = undefined
  if (currentWorker) await currentWorker.then((worker) => worker.terminate()).catch(() => undefined)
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

const PDF_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
;(async () => {
  let parser
  try {
    const { PDFParse } = await import('pdf-parse')
    const data = Buffer.from(workerData.data)
    if (workerData.action === 'text') {
      try {
        const { PDFDocument } = await import('pdf-lib')
        await PDFDocument.load(data)
      } catch {
        parentPort.postMessage({ ok: false, invalid: true })
        return
      }
      parser = new PDFParse({ data })
      const parsed = await parser.getText()
      parentPort.postMessage({ ok: true, result: { text: parsed.pages.map((page) => page.text).join('\n').trim(), pagesTotal: parsed.pages.length } })
    } else {
      parser = new PDFParse({ data })
      const screenshot = await parser.getScreenshot({ partial: [workerData.pageNumber], desiredWidth: 2200, imageDataUrl: false })
      parentPort.postMessage({ ok: true, result: { image: screenshot.pages[0].data } })
    }
  } catch (error) {
    parentPort.postMessage({ ok: false, message: error instanceof Error ? error.message : 'PDF processing failed' })
  } finally {
    if (parser) await parser.destroy().catch(() => undefined)
    parentPort.close()
  }
})()
`

function runPdfWorker<T>(data: Buffer, workerData: Record<string, unknown>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const worker = new NodeWorker(PDF_WORKER_SOURCE, { eval: true, workerData: { ...workerData, data } })
    let settled = false
    const finish = (error?: Error, result?: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => undefined).finally(() => { if (error) reject(error); else resolve(result as T) })
    }
    const timer = setTimeout(() => finish(new PdfOcrError('PDF 解析超时，请稍后重试。')), timeoutMs)
    timer.unref?.()
    worker.once('error', () => finish(new PdfOcrError('PDF 解析服务暂时不可用，请稍后重试。')))
    worker.once('message', (message: { ok: boolean; invalid?: boolean; result?: T }) => message.ok ? finish(undefined, message.result) : finish(message.invalid ? new InvalidPdfError(typeof workerData.filename === 'string' ? workerData.filename : '') : new PdfOcrError('PDF 解析服务暂时不可用，请稍后重试。')))
    worker.once('exit', (code) => { if (!settled) finish(code === 0 ? new PdfOcrError('PDF 解析未返回结果，请稍后重试。') : new PdfOcrError('PDF 解析服务暂时不可用，请稍后重试。')) })
  })
}

function extractEmbeddedText(data: Buffer, filename: string) {
  return runPdfWorker<{ text: string; pagesTotal: number }>(data, { action: 'text', filename }, PDF_TEXT_TIMEOUT_MS)
}

async function renderPdfPage(data: Buffer, pageNumber: number) {
  const rendered = await runPdfWorker<{ image: Uint8Array }>(data, { action: 'render', pageNumber }, PDF_RENDER_TIMEOUT_MS)
  return Buffer.from(rendered.image)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PdfOcrError('OCR 识别超时，请稍后重试。')), timeoutMs)
    timer.unref?.()
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error: unknown) => { clearTimeout(timer); reject(error) },
    )
  })
}

export async function recognizeChineseInvoicePage(image: Buffer): Promise<string> {
  try {
    const worker = await getWorker()
    return (await withTimeout(worker.recognize(image), OCR_PAGE_TIMEOUT_MS)).data.text
  } catch (error) {
    await resetWorker()
    if (error instanceof PdfOcrError) throw error
    throw new PdfOcrError()
  }
}

async function queueExtractionJob<T>(job: () => Promise<T>): Promise<T> {
  if (pendingExtractionJobs >= MAX_PENDING_OCR_JOBS) throw new PdfOcrError('PDF 识别正在处理其他文件，请稍后重试。')
  pendingExtractionJobs += 1
  const queued = extractionQueue.then(job)
  extractionQueue = queued.then(() => undefined, () => undefined)
  try { return await queued } finally { pendingExtractionJobs -= 1 }
}

async function extractWithOcr(data: Buffer, pagesTotal: number, ocrPage: OcrPage) {
  const startedAt = Date.now()
  const pagesProcessed = Math.min(Math.max(pagesTotal, 1), MAX_OCR_PAGES)
  const pageTexts: string[] = []
  for (let pageNumber = 1; pageNumber <= pagesProcessed; pageNumber += 1) {
    const remainingMs = OCR_JOB_TIMEOUT_MS - (Date.now() - startedAt)
    if (remainingMs <= 0) { await resetWorker(); throw new PdfOcrError('OCR 识别超时，请稍后重试。') }
    try {
      const image = await renderPdfPage(data, pageNumber)
      const recognitionRemainingMs = OCR_JOB_TIMEOUT_MS - (Date.now() - startedAt)
      if (recognitionRemainingMs <= 0) throw new PdfOcrError('OCR 识别超时，请稍后重试。')
      pageTexts.push(await withTimeout(ocrPage(image), Math.min(recognitionRemainingMs, OCR_PAGE_TIMEOUT_MS)))
    } catch (error) {
      await resetWorker()
      if (error instanceof PdfOcrError) throw error
      throw new PdfOcrError()
    }
  }
  return { text: normalizeOcrText(pageTexts.join('\n')), pagesProcessed }
}

export async function terminatePdfOcrWorker() {
  await resetWorker()
  extractionQueue = Promise.resolve()
  pendingExtractionJobs = 0
}

export async function extractPdfText(input: Buffer | string, ocrPage: OcrPage = recognizeChineseInvoicePage, filename = ''): Promise<PdfTextExtraction> {
  return queueExtractionJob(async () => {
    try {
      const data = typeof input === 'string' ? await readFile(input) : input
      const { text: embedded, pagesTotal } = await extractEmbeddedText(data, filename)
      if (hasUsablePdfText(embedded)) return { text: embedded, method: 'pdf_text', pagesProcessed: pagesTotal, pagesTotal, truncated: false }

      const ocr = await extractWithOcr(data, pagesTotal, ocrPage)
      const text = [embedded, ocr.text].filter(Boolean).join('\n')
      return {
        text,
        method: ocr.text ? 'ocr' : embedded ? 'pdf_text' : 'none',
        pagesProcessed: ocr.pagesProcessed,
        pagesTotal,
        truncated: pagesTotal > ocr.pagesProcessed,
      }
    } catch (error) {
      if (error instanceof PdfOcrError || error instanceof InvalidPdfError) throw error
      return { text: '', method: 'none', pagesProcessed: 0, pagesTotal: 0, truncated: false }
    }
  })
}
