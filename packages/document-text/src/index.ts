import { createRequire } from 'node:module'
import { Worker as NodeWorker } from 'node:worker_threads'
import sharp from 'sharp'
import { createWorker, PSM, type Worker as TesseractWorker } from 'tesseract.js'

export type DocumentMimeType = 'application/pdf' | 'image/png' | 'image/jpeg'
export type DocumentTextMethod = 'pdf_text' | 'ocr' | 'hybrid' | 'none'
export type PdfTextStrategy = 'prefer_text' | 'hybrid'
export type DocumentTextErrorCode = 'cancelled' | 'invalid_document' | 'limit_exceeded' | 'timeout' | 'unavailable'
export type DocumentTextExtraction = {
  text: string
  method: DocumentTextMethod
  pagesProcessed: number
  pagesTotal: number
  truncated: boolean
}

/** A text region expressed in the pixel coordinate system of its page image. */
export type DocumentTextRegion = {
  text: string
  x: number
  y: number
  width: number
  height: number
  /** `1` for a native PDF text fragment; otherwise Tesseract's 0–1 confidence. */
  confidence: number
}

/**
 * A page's unchanged visual evidence and its text evidence.
 *
 * `image` is always a PNG. For PDFs it is the page raster produced before any
 * OCR preprocessing. For input images, EXIF orientation is applied once so the
 * PNG is the same visual orientation that its region coordinates describe.
 */
export type DocumentEvidencePage = {
  page: number
  width: number
  height: number
  image: Buffer
  text: string
  regions: DocumentTextRegion[]
}

export type DocumentEvidenceExtraction = {
  pages: DocumentEvidencePage[]
  method: DocumentTextMethod
  pagesProcessed: number
  pagesTotal: number
  truncated: false
}

export type DocumentImageRegion = {
  x: number
  y: number
  width: number
  height: number
}

export type DocumentRegionRecognition = {
  text: string
  regions: DocumentTextRegion[]
}

export class DocumentTextError extends Error {
  constructor(message = '文档文字识别服务暂时不可用，请稍后重试。', readonly code: DocumentTextErrorCode = 'unavailable') {
    super(message)
    this.name = 'DocumentTextError'
  }
}

const require = createRequire(import.meta.url)
const chineseLanguage = require('@tesseract.js-data/chi_sim') as { code: string; gzip: boolean; langPath: string }
const englishLanguage = require('@tesseract.js-data/eng') as { code: string; gzip: boolean; langPath: string }
const PAGE_TIMEOUT_MS = 45_000
const JOB_TIMEOUT_MS = 120_000
const PDF_TIMEOUT_MS = 30_000
const MAX_PENDING_JOBS = 2
let workerPromise: Promise<TesseractWorker> | undefined
let numericWorkerPromise: Promise<TesseractWorker> | undefined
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

function cancelledError() {
  return new DocumentTextError('文档文字识别已取消。', 'cancelled')
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw cancelledError()
}

async function runAbortableOcr<T>(operation: Promise<T>, signal: AbortSignal | undefined, reset: () => Promise<void>): Promise<T> {
  if (!signal) return operation
  throwIfAborted(signal)
  let aborted = false
  let rejectAbort: ((error: Error) => void) | undefined
  const abort = new Promise<never>((_, reject) => { rejectAbort = reject })
  const onAbort = () => {
    aborted = true
    void reset()
    rejectAbort?.(cancelledError())
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([operation, abort])
  } catch (error) {
    if (aborted) {
      await reset()
      await operation.catch(() => undefined)
      throw cancelledError()
    }
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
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

async function getNumericWorker() {
  numericWorkerPromise ??= createWorker(englishLanguage.code, undefined, {
    langPath: englishLanguage.langPath,
    cacheMethod: 'none',
    gzip: englishLanguage.gzip,
  }).catch((error) => {
    numericWorkerPromise = undefined
    throw error
  })
  return numericWorkerPromise
}

async function resetChineseOcrWorker() {
  const current = workerPromise
  workerPromise = undefined
  if (current) await current.then((worker) => worker.terminate()).catch(() => undefined)
}

async function resetNumericOcrWorker() {
  const current = numericWorkerPromise
  numericWorkerPromise = undefined
  if (current) await current.then((worker) => worker.terminate()).catch(() => undefined)
}

export async function terminateChineseOcrWorker() {
  await resetChineseOcrWorker()
  await resetNumericOcrWorker()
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

type OcrWord = { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }

async function recognizeChineseWords(image: Buffer): Promise<{ text: string; words: OcrWord[] }> {
  try {
    const worker = await getWorker()
    const result = await withTimeout(
      worker.recognize(image, {}, { blocks: true }),
      PAGE_TIMEOUT_MS,
      'OCR 识别超时，请稍后重试。',
    )
    const words = result.data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words))) ?? []
    return {
      text: normalizeDocumentText(result.data.text),
      words: words
        .filter((word) => word.text.trim() && word.bbox.x1 > word.bbox.x0 && word.bbox.y1 > word.bbox.y0)
        .map((word) => ({ text: normalizeDocumentText(word.text), confidence: Math.max(0, Math.min(1, word.confidence / 100)), bbox: word.bbox })),
    }
  } catch (error) {
    await resetChineseOcrWorker()
    if (error instanceof DocumentTextError) throw error
    throw new DocumentTextError('OCR 服务暂时不可用，请稍后重试。')
  }
}

async function recognizeSparseNumericWords(image: Buffer): Promise<{ text: string; words: OcrWord[] }> {
  try {
    const worker = await getNumericWorker()
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, tessedit_char_whitelist: '' })
    const result = await withTimeout(
      worker.recognize(image, {}, { blocks: true }),
      PAGE_TIMEOUT_MS,
      'OCR 识别超时，请稍后重试。',
    )
    const words = result.data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words))) ?? []
    return {
      text: normalizeDocumentText(result.data.text),
      words: words
        .filter((word) => word.text.trim() && word.bbox.x1 > word.bbox.x0 && word.bbox.y1 > word.bbox.y0)
        .map((word) => ({ text: normalizeDocumentText(word.text), confidence: Math.max(0, Math.min(1, word.confidence / 100)), bbox: word.bbox })),
    }
  } catch (error) {
    await resetNumericOcrWorker()
    if (error instanceof DocumentTextError) throw error
    throw new DocumentTextError('OCR 服务暂时不可用，请稍后重试。')
  }
}

async function recognizeNumericWords(image: Buffer): Promise<{ text: string; words: OcrWord[] }> {
  try {
    const worker = await getNumericWorker()
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, tessedit_char_whitelist: '0123456789' })
    const result = await withTimeout(
      worker.recognize(image, {}, { blocks: true }),
      PAGE_TIMEOUT_MS,
      'OCR 识别超时，请稍后重试。',
    )
    const words = result.data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words))) ?? []
    return {
      text: normalizeDocumentText(result.data.text),
      words: words
        .filter((word) => word.text.trim() && word.bbox.x1 > word.bbox.x0 && word.bbox.y1 > word.bbox.y0)
        .map((word) => ({ text: normalizeDocumentText(word.text), confidence: Math.max(0, Math.min(1, word.confidence / 100)), bbox: word.bbox })),
    }
  } catch (error) {
    await resetNumericOcrWorker()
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

async function prepareEvidenceOcrPage(image: Buffer) {
  const original = await sharp(image, { limitInputPixels: 40_000_000 }).metadata()
  const prepared = await sharp(image, { limitInputPixels: 40_000_000 })
    .removeAlpha()
    .grayscale()
    .normalize()
    .sharpen()
    .resize({ width: 2480, height: 3508, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true })
  if (!original.width || !original.height || !prepared.info.width || !prepared.info.height) {
    throw new DocumentTextError('图片不是有效 PNG 或 JPEG。', 'invalid_document')
  }
  return {
    image: prepared.data,
    scaleX: original.width / prepared.info.width,
    scaleY: original.height / prepared.info.height,
  }
}

function ocrRegions(words: OcrWord[], scaleX: number, scaleY: number): DocumentTextRegion[] {
  return words.map((word) => ({
    text: word.text,
    x: word.bbox.x0 * scaleX,
    y: word.bbox.y0 * scaleY,
    width: (word.bbox.x1 - word.bbox.x0) * scaleX,
    height: (word.bbox.y1 - word.bbox.y0) * scaleY,
    confidence: word.confidence,
  }))
}

function mergeOcrEvidence(primary: { text: string; words: OcrWord[] }, sparse: { text: string; words: OcrWord[] }, scaleX: number, scaleY: number) {
  const regions = [...ocrRegions(primary.words, scaleX, scaleY)]
  for (const region of ocrRegions(sparse.words, scaleX, scaleY)) {
    const duplicate = regions.some((candidate) => candidate.text === region.text
      && Math.abs(candidate.x - region.x) < Math.max(8, region.width * 0.25)
      && Math.abs(candidate.y - region.y) < Math.max(8, region.height * 0.25))
    if (!duplicate) regions.push(region)
  }
  return {
    text: normalizeDocumentText([primary.text, sparse.text].filter(Boolean).join('\n')),
    regions,
  }
}

async function recognizeEvidenceOcr(image: Buffer) {
  const prepared = await prepareEvidenceOcrPage(image)
  const [primary, sparse] = await Promise.all([
    recognizeChineseWords(prepared.image),
    recognizeSparseNumericWords(prepared.image),
  ])
  return mergeOcrEvidence(primary, sparse, prepared.scaleX, prepared.scaleY)
}

/**
 * Recognize an explicit original-image rectangle without assigning any
 * document meaning. `numeric` is a generic digits-only mode for identifiers;
 * callers choose the rectangle and decide whether a candidate is acceptable.
 */
export async function recognizeDocumentRegion(
  image: Buffer,
  input: { region: DocumentImageRegion; mode?: 'text' | 'numeric'; signal?: AbortSignal },
): Promise<DocumentRegionRecognition> {
  throwIfAborted(input.signal)
  const metadata = await sharp(image, { limitInputPixels: 40_000_000 }).metadata()
  const sourceWidth = metadata.width
  const sourceHeight = metadata.height
  const { x, y, width, height } = input.region
  if (!sourceWidth || !sourceHeight || ![x, y, width, height].every(Number.isFinite)
    || x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > sourceWidth || y + height > sourceHeight) {
    throw new DocumentTextError('识别区域不在图片范围内。', 'invalid_document')
  }
  const left = Math.floor(x)
  const top = Math.floor(y)
  const right = Math.ceil(x + width)
  const bottom = Math.ceil(y + height)
  const cropped = await sharp(image, { limitInputPixels: 40_000_000 })
    .extract({ left, top, width: right - left, height: bottom - top })
    .png()
    .toBuffer()
  const prepared = await prepareEvidenceOcrPage(cropped)
  throwIfAborted(input.signal)
  const recognized = input.mode === 'numeric'
    ? await runAbortableOcr(recognizeNumericWords(prepared.image), input.signal, resetNumericOcrWorker)
    : await runAbortableOcr(recognizeChineseWords(prepared.image), input.signal, resetChineseOcrWorker)
  return {
    text: recognized.text,
    regions: ocrRegions(recognized.words, prepared.scaleX, prepared.scaleY).map((candidate) => ({
      ...candidate,
      x: candidate.x + left,
      y: candidate.y + top,
    })),
  }
}

const PDF_WORKER_SOURCE = String.raw`
;(async () => {
  const { parentPort, workerData } = await import('node:worker_threads')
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
    } else if (workerData.action === 'render') {
      const screenshot = await parser.getScreenshot({ partial: [workerData.pageNumber], desiredWidth: 2200, imageDataUrl: false })
      const page = screenshot.pages[0]
      parentPort.postMessage({ ok: true, result: { image: page.data, width: page.width, height: page.height, pagesTotal } })
    } else {
      const { PDFParse } = await import('pdf-parse')
      PDFParse.setWorker()
      const pdfjs = globalThis.pdfjs
      const loaded = pdfjs.getDocument({ data: new Uint8Array(data), disableWorker: true })
      const pdf = await loaded.promise
      const pages = []
      const renderEvidencePage = async (pageNumber) => {
        try {
          const { spawn } = await import('node:child_process')
          const image = await new Promise((resolve, reject) => {
            const process = spawn('pdftocairo', ['-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', '-png', '-r', '300', '-', '-'])
            const chunks = []
            const errors = []
            let size = 0
            const timer = setTimeout(() => {
              process.kill('SIGKILL')
              reject(new Error('PDF raster timeout'))
            }, 25000)
            process.stdout.on('data', (chunk) => {
              size += chunk.length
              if (size > 40 * 1024 * 1024) process.kill('SIGKILL')
              else chunks.push(chunk)
            })
            process.stderr.on('data', (chunk) => errors.push(chunk))
            process.once('error', (error) => { clearTimeout(timer); reject(error) })
            process.once('close', (code) => {
              clearTimeout(timer)
              if (code === 0 && size > 0 && size <= 40 * 1024 * 1024) resolve(Buffer.concat(chunks))
              else reject(new Error(Buffer.concat(errors).toString() || 'PDF raster failed'))
            })
            process.stdin.end(data)
          })
          const sharp = (await import('sharp')).default
          const metadata = await sharp(image, { limitInputPixels: 40000000 }).metadata()
          if (!metadata.width || !metadata.height) throw new Error('missing raster dimensions')
          return { image, width: metadata.width, height: metadata.height }
        } catch {
          const screenshot = await parser.getScreenshot({ partial: [pageNumber], desiredWidth: 2480, imageDataUrl: false })
          const raster = screenshot.pages[0]
          return { image: raster.data, width: raster.width, height: raster.height }
        }
      }
      for (let pageNumber = 1; pageNumber <= pagesTotal; pageNumber += 1) {
        const raster = await renderEvidencePage(pageNumber)
        const page = await pdf.getPage(pageNumber)
        const viewport = page.getViewport({ scale: 1 })
        const content = await page.getTextContent()
        const scaleX = raster.width / viewport.width
        const scaleY = raster.height / viewport.height
        const regions = content.items
          .filter((item) => 'str' in item && item.str.trim())
          .map((item) => {
            const transform = pdfjs.Util.transform(viewport.transform, item.transform)
            const x = transform[4] * scaleX
            const baselineY = transform[5] * scaleY
            const width = Math.abs(item.width * scaleX)
            const height = Math.abs(item.height * scaleY)
            return { text: item.str, x, y: baselineY - height, width, height, confidence: 1 }
          })
          .filter((region) => region.width > 0 && region.height > 0)
        pages.push({ image: raster.image, width: raster.width, height: raster.height, text: content.items.filter((item) => 'str' in item).map((item) => item.str).join('\n'), regions })
        page.cleanup()
      }
      await pdf.destroy()
      parentPort.postMessage({ ok: true, result: { pages, pagesTotal } })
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

async function runBoundedJob<T>(job: (activeWorkers: Set<NodeWorker>) => Promise<T>, signal?: AbortSignal) {
  throwIfAborted(signal)
  const activeWorkers = new Set<NodeWorker>()
  let timedOut = false
  let aborted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let timeoutReject: ((error: Error) => void) | undefined
  const timeout = new Promise<never>((_, reject) => { timeoutReject = reject })
  let abortReject: ((error: Error) => void) | undefined
  const abort = new Promise<never>((_, reject) => { abortReject = reject })
  const operation = job(activeWorkers)
  const onAbort = () => {
    aborted = true
    for (const worker of activeWorkers) void worker.terminate().catch(() => undefined)
    void Promise.all([resetChineseOcrWorker(), resetNumericOcrWorker()])
    abortReject?.(cancelledError())
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  timer = setTimeout(() => {
    timedOut = true
    for (const worker of activeWorkers) void worker.terminate().catch(() => undefined)
    void Promise.all([resetChineseOcrWorker(), resetNumericOcrWorker()])
    timeoutReject?.(new DocumentTextError('文档文字识别超时，请稍后重试。', 'timeout'))
  }, JOB_TIMEOUT_MS)
  timer.unref?.()
  try {
    return await Promise.race([operation, timeout, abort])
  } catch (error) {
    if (timedOut || aborted) await operation.catch(() => undefined)
    if (aborted) throw cancelledError()
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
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

async function originalEvidenceImage(data: Buffer) {
  try {
    const converted = await sharp(data, { limitInputPixels: 40_000_000 }).rotate().png().toBuffer({ resolveWithObject: true })
    if (!converted.info.width || !converted.info.height) throw new Error('missing dimensions')
    return { image: converted.data, width: converted.info.width, height: converted.info.height }
  } catch {
    throw new DocumentTextError('图片不是有效 PNG 或 JPEG。', 'invalid_document')
  }
}

/**
 * Extract visual evidence for a PDF, PNG, or JPEG without applying business
 * matching. PDF text fragments are preferred page-by-page; sparse/scanned
 * pages fall back to OCR words. Every region uses the returned PNG's pixels.
 */
export async function extractDocumentEvidence(input: {
  data: Buffer
  mimeType: DocumentMimeType
  maxPages?: number
  maxCharacters?: number
  signal?: AbortSignal
}): Promise<DocumentEvidenceExtraction> {
  return queueJob(async () => runBoundedJob(async (activeWorkers) => {
    const maxPages = Math.max(1, input.maxPages ?? 8)
    const maxCharacters = Math.max(1, input.maxCharacters ?? 60_000)
    if (input.mimeType !== 'application/pdf') {
      const original = await originalEvidenceImage(input.data)
      const recognized = await recognizeEvidenceOcr(original.image)
      if (recognized.text.length > maxCharacters) throw new DocumentTextError('图片可提取文字超过本次处理上限。', 'limit_exceeded')
      return {
        pages: [{
          page: 1,
          width: original.width,
          height: original.height,
          image: original.image,
          text: recognized.text,
          regions: recognized.regions,
        }],
        method: recognized.text ? 'ocr' : 'none',
        pagesProcessed: 1,
        pagesTotal: 1,
        truncated: false,
      }
    }

    const extracted = await runPdfWorker<{
      pages: Array<{ image: Uint8Array; width: number; height: number; text: string; regions: DocumentTextRegion[] }>
      pagesTotal: number
    }>(input.data, { action: 'evidence', maxPages, maxCharacters }, activeWorkers)
    const pages: DocumentEvidencePage[] = []
    const sources = new Set<'pdf_text' | 'ocr'>()
    let characters = 0
    for (const page of extracted.pages) {
      const nativeText = normalizeDocumentText(page.text)
      if (hasUsableDocumentText(nativeText)) {
        const regions = page.regions
          .map((region) => ({ ...region, text: normalizeDocumentText(region.text) }))
          .filter((region) => region.text)
        pages.push({ page: pages.length + 1, width: page.width, height: page.height, image: Buffer.from(page.image), text: nativeText, regions })
        sources.add('pdf_text')
        characters += nativeText.length
      } else {
        const image = Buffer.from(page.image)
        const recognized = await recognizeEvidenceOcr(image)
        pages.push({
          page: pages.length + 1,
          width: page.width,
          height: page.height,
          image,
          text: recognized.text,
          regions: recognized.regions,
        })
        if (recognized.text) sources.add('ocr')
        characters += recognized.text.length
      }
      if (characters > maxCharacters) throw new DocumentTextError('文档可提取文字超过本次处理上限。', 'limit_exceeded')
    }
    const method: DocumentTextMethod = sources.size === 2 ? 'hybrid' : sources.has('pdf_text') ? 'pdf_text' : sources.has('ocr') ? 'ocr' : 'none'
    return { pages, method, pagesProcessed: pages.length, pagesTotal: extracted.pagesTotal, truncated: false }
  }, input.signal))
}

export async function extractDocumentText(input: {
  data: Buffer
  mimeType: DocumentMimeType
  maxPages?: number
  maxCharacters?: number
  pdfTextStrategy?: PdfTextStrategy
  signal?: AbortSignal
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
  }, input.signal))
}
