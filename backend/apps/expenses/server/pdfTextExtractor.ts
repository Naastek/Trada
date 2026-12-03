import { readFile } from 'node:fs/promises'
import { Worker as NodeWorker } from 'node:worker_threads'
import { recognizeChinesePage, terminateChineseOcrWorker } from '@trada/document-text'
import sharp from 'sharp'
import { adaptPdfLexicalBoundariesForPdfLib } from './pdfLosslessMerge.js'
import { renderPdfPageWithPoppler } from './pdfPreviewRenderer.js'
import { shouldOcrRailwayInvoiceText } from './railwayTicket.js'
import { extractPdfLayoutText, type InvoiceLayoutEvidence } from './pdfLayoutText.js'
import { normalizeInvoiceHanCharacters, normalizeInvoiceText } from './invoiceTextNormalizer.js'

export type PdfTextMethod = 'pdf_text' | 'ocr' | 'none'
export interface PdfTextExtraction { text: string; method: PdfTextMethod; pagesProcessed: number; pagesTotal: number; truncated: boolean; layout?: InvoiceLayoutEvidence }
export interface ImageTextExtraction { text: string; method: 'ocr' | 'none'; pagesProcessed: number; pagesTotal: number; truncated: false }
export type OcrPage = (image: Buffer) => Promise<string>

export class PdfOcrError extends Error {
  constructor(message = 'OCR 服务暂时不可用，请稍后重试。') { super(message); this.name = 'PdfOcrError' }
}
export class InvalidPdfError extends Error {
  constructor(filename = '') { super(`文件不是有效 PDF${filename ? `：${filename}` : ''}`); this.name = 'InvalidPdfError' }
}

const MAX_OCR_PAGES = 3
const MAX_PENDING_OCR_JOBS = 2
const OCR_JOB_TIMEOUT_MS = 90_000
const OCR_PAGE_TIMEOUT_MS = 45_000
const PDF_TEXT_TIMEOUT_MS = 20_000
const PDF_RENDER_TIMEOUT_MS = 30_000
const INVOICE_TEXT_SIGNALS = ['发票', '项目名称', '购买方', '销售方', '价税合计', '开票日期', '统一社会信用代码', '行程单']
let extractionQueue: Promise<void> = Promise.resolve()
let pendingExtractionJobs = 0

function meaningfulCharacterCount(text: string) {
  return (text.match(/[\p{Script=Han}\p{L}\p{N}]/gu) ?? []).length
}

function hasInvoiceItemDetail(text: string) {
  if (/\*[^*\r\n]{2,}\*/u.test(text)) return true
  const lines = text.split(/\r?\n/u)
  const headerNoise = /(?:项目名称|规\s*格\s*型\s*号|车\s*牌\s*号|车\s*辆\s*类\s*型|通\s*行\s*日\s*期\s*[起止]|单\s*位|数\s*量|单\s*价|金\s*额|税\s*率|征收率|税\s*额)/gu
  const stop = /(?:发票号码|开票日期|购买方|销售方|统一社会信用代码|合\s*计|价税合计)/u
  for (let index = 0; index < lines.length; index += 1) {
    const headerAt = lines[index]!.indexOf('项目名称')
    if (headerAt < 0) continue
    for (let offset = 0; offset <= 3 && index + offset < lines.length; offset += 1) {
      const line = offset === 0 ? lines[index]!.slice(headerAt) : lines[index + offset]!
      if (offset > 0 && stop.test(line)) break
      const detail = line.replace(headerNoise, '').replace(/[^\p{Script=Han}\p{L}\p{N}]+/gu, '')
      if (detail.length >= 2) return true
    }
  }
  return false
}

export function hasUsablePdfText(text: string) {
  const normalized = normalizeInvoiceText(text)
  const signalCount = INVOICE_TEXT_SIGNALS.filter((signal) => normalized.includes(signal)).length
  // Some electronic invoices expose the table headers through their text layer
  // while painting the actual item rows separately. Treat that header-only layer
  // as incomplete so OCR can recover the visible service name and amount.
  if (normalized.includes('项目名称') && !hasInvoiceItemDetail(normalized)) return false
  return meaningfulCharacterCount(normalized) >= 80 || (meaningfulCharacterCount(normalized) >= 12 && signalCount >= 2)
}

export function hasTollInvoiceTable(text: string) {
  const normalized = normalizeInvoiceText(text).replace(/\s+/gu, '')
  return ['车牌号', '车辆类型', '通行日期起', '通行日期止'].every((marker) => normalized.includes(marker))
}

export function isTollInvoiceText(text: string) {
  const normalized = normalizeInvoiceText(text).replace(/\s+/gu, '')
  return hasTollInvoiceTable(normalized) && normalized.includes('电子发票') && normalized.includes('通行费')
}

export function shouldUsePopplerForInvoiceOcr(text: string) {
  return shouldOcrRailwayInvoiceText(text) || isTollInvoiceText(text)
}

export function normalizeOcrText(text: string) {
  return normalizeInvoiceHanCharacters(text).replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '').trim()
}

async function resetWorker() {
  await terminateChineseOcrWorker()
}

const PDF_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
;(async () => {
  let parser
  try {
    const data = Buffer.from(workerData.data)
    const { PDFParse } = await import('pdf-parse')
    if (workerData.action === 'text') {
      if (data.subarray(0, 5).toString('ascii') !== '%PDF-') {
        parentPort.postMessage({ ok: false, invalid: true })
        return
      }
      try {
        parser = new PDFParse({ data })
        const parsed = await parser.getText()
        if (!Array.isArray(parsed.pages) || parsed.pages.length === 0) {
          parentPort.postMessage({ ok: false, invalid: true })
          return
        }
        parentPort.postMessage({ ok: true, result: { text: parsed.pages.map((page) => page.text).join('\n').trim(), pagesTotal: parsed.pages.length } })
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        const name = error instanceof Error ? error.name : ''
        if (name === 'InvalidPDFException' || name === 'PasswordException' || /invalid pdf|password|xref|startxref|eof/iu.test(message)) {
          parentPort.postMessage({ ok: false, invalid: true })
          return
        }
        throw error
      }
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

const PDF_OVERLAY_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const LIMITS = { pages: 20, streams: 200, decodedBytes: 8 * 1024 * 1024, textChars: 128 * 1024 }
function literalBytes(value) {
  const bytes = []
  for (let index = 0; index < value.length; index += 1) {
    const current = value.charCodeAt(index)
    if (current !== 0x5c) { bytes.push(current & 0xff); continue }
    const next = value[index + 1]
    if (next === undefined) break
    if (/[0-7]/u.test(next)) { const octal = value.slice(index + 1).match(/^[0-7]{1,3}/u)?.[0] ?? ''; bytes.push(Number.parseInt(octal, 8)); index += octal.length; continue }
    const escaped = new Map([['n', 0x0a], ['r', 0x0d], ['t', 0x09], ['b', 0x08], ['f', 0x0c]])
    if (next === '\r' || next === '\n') { if (next === '\r' && value[index + 2] === '\n') index += 1; index += 1; continue }
    bytes.push(escaped.get(next) ?? next.charCodeAt(0)); index += 1
  }
  return Buffer.from(bytes)
}
function directUtf16Be(bytes) {
  if (bytes.length < 2 || bytes.length % 2 !== 0) return ''
  const codeUnits = []; let wideEvidence = 0
  for (let index = 0; index < bytes.length; index += 2) { const high = bytes[index]; if (high === 0 || high >= 0x2e) wideEvidence += 1; codeUnits.push((high << 8) | bytes[index + 1]) }
  if (wideEvidence < Math.ceil(codeUnits.length * 0.6)) return ''
  let decoded = ''
  for (let index = 0; index < codeUnits.length; index += 8_192) decoded += String.fromCharCode(...codeUnits.slice(index, index + 8_192))
  decoded = decoded.replace(/^\uFEFF/u, '').trim()
  const hasNullHighByte = codeUnits.some((_codeUnit, index) => bytes[index * 2] === 0)
  const significant = decoded.match(/[\u3400-\u9fff\p{L}\p{N}]/gu)?.length ?? 0
  const commonHan = decoded.match(/[\u4e00-\u9fff]/gu)?.length ?? 0
  if (!hasNullHighByte && commonHan < Math.ceil(significant * 0.8)) return ''
  const meaningful = decoded.match(/[\p{Script=Han}\p{L}\p{N}¥￥*]/gu)?.length ?? 0
  return meaningful >= Math.max(1, Math.ceil(decoded.length * 0.5)) ? decoded : ''
}
function directGbk(bytes) {
  if (!bytes.length) return ''
  let decoded = ''
  try { decoded = new TextDecoder('gbk', { fatal: true }).decode(bytes).trim() } catch { return '' }
  if (!decoded || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(decoded)) return ''
  const meaningful = decoded.match(/[\u3400-\u9fff\p{L}\p{N}¥￥*]/gu)?.length ?? 0
  return meaningful >= Math.max(1, Math.ceil(decoded.length * 0.5)) ? decoded : ''
}
;(async () => {
  try {
    const pdfLib = await import('pdf-lib')
    const document = await pdfLib.PDFDocument.load(Buffer.from(workerData.data))
    const recovered = []; let recoveredChars = 0; let decodedBytes = 0; let streamCount = 0
    outer: for (const page of document.getPages().slice(0, LIMITS.pages)) {
      const resources = page.node.Resources()
      const fontResources = resources ? document.context.lookup(resources.get(pdfLib.PDFName.of('Font'))) : undefined
      const declaredFonts = new Set(); const gbkFonts = new Set()
      if (fontResources instanceof pdfLib.PDFDict) {
        for (const key of fontResources.keys()) {
          const font = document.context.lookup(fontResources.get(key))
          if (!(font instanceof pdfLib.PDFDict)) continue
          const name = key.decodeText(); declaredFonts.add(name)
          const encoding = font.get(pdfLib.PDFName.of('Encoding'))
          if (encoding instanceof pdfLib.PDFName && encoding.decodeText() === 'GBK-EUC-H') gbkFonts.add(name)
        }
      }
      const contents = page.node.Contents()
      const entries = contents instanceof pdfLib.PDFArray ? Array.from({ length: contents.size() }, (_, index) => contents.get(index)) : contents ? [contents] : []
      for (const entry of entries) {
        if (streamCount >= LIMITS.streams) break outer
        streamCount += 1
        const stream = document.context.lookup(entry)
        if (!(stream instanceof pdfLib.PDFRawStream)) continue
        const remainingDecoded = LIMITS.decodedBytes - decodedBytes
        if (remainingDecoded <= 0) break outer
        const decodedStream = Buffer.from(pdfLib.decodePDFRawStream(stream).getBytes(remainingDecoded + 1))
        if (decodedStream.length > remainingDecoded) break outer
        decodedBytes += decodedStream.length
        for (const textBlock of decodedStream.toString('latin1').matchAll(/\bBT\b([\s\S]*?)\bET\b/gu)) {
          let currentFont = ''; let renderMode = 0
          const operations = (textBlock[1] ?? '').matchAll(/\/([^\s()[\]<>\/%]+)\s+[-+]?(?:\d+\.?\d*|\.\d+)\s+Tf\b|([-+]?\d+)\s+Tr\b|\[((?:\((?:\\[\s\S]|[^\\()])*\)|[^()[\]]+)*)\]\s*TJ\b|\(((?:\\[\s\S]|[^\\()])*)\)\s*Tj\b/gu)
          for (const operation of operations) {
            if (operation[1]) { currentFont = operation[1]; continue }
            if (operation[2]) { renderMode = Number(operation[2]); continue }
            if (!declaredFonts.has(currentFont) || renderMode === 3 || renderMode === 7) continue
            const operands = operation[3]
              ? [...operation[3].matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)/gu)].map((match) => match[1] ?? '')
              : [operation[4] ?? '']
            for (const operand of operands) {
              const bytes = literalBytes(operand).subarray(0, Math.max(0, (LIMITS.textChars - recoveredChars) * 2))
              const decoded = directUtf16Be(bytes) || (gbkFonts.has(currentFont) ? directGbk(bytes) : '')
              if (decoded) { recovered.push(decoded); recoveredChars += decoded.length }
              if (recoveredChars >= LIMITS.textChars) break outer
            }
          }
        }
      }
    }
    parentPort.postMessage({ ok: true, result: { text: [...new Set(recovered)].join('\n').slice(0, LIMITS.textChars) } })
  } catch (error) {
    parentPort.postMessage({ ok: false, message: error instanceof Error ? error.message : 'PDF overlay processing failed' })
  } finally { parentPort.close() }
})()
`

function runPdfWorker<T>(data: Buffer, workerData: Record<string, unknown>, timeoutMs: number, source = PDF_WORKER_SOURCE): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const worker = new NodeWorker(source, { eval: true, workerData: { ...workerData, data }, ...(source === PDF_OVERLAY_WORKER_SOURCE ? { resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 } } : {}) })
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

/** Recover direct UTF-16BE text from overlay streams that PDF.js may skip. */
export async function extractDirectUnicodeOverlayText(data: Buffer) {
  const adapted = adaptPdfLexicalBoundariesForPdfLib(data)
  return (await runPdfWorker<{ text: string }>(adapted, { action: 'overlay' }, PDF_TEXT_TIMEOUT_MS, PDF_OVERLAY_WORKER_SOURCE)).text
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
    return await withTimeout(recognizeChinesePage(image), OCR_PAGE_TIMEOUT_MS)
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

async function extractWithOcr(data: Buffer, pagesTotal: number, ocrPage: OcrPage, renderPage = renderPdfPage) {
  const startedAt = Date.now()
  const pagesProcessed = Math.min(Math.max(pagesTotal, 1), MAX_OCR_PAGES)
  const pageTexts: string[] = []
  for (let pageNumber = 1; pageNumber <= pagesProcessed; pageNumber += 1) {
    const remainingMs = OCR_JOB_TIMEOUT_MS - (Date.now() - startedAt)
    if (remainingMs <= 0) { await resetWorker(); throw new PdfOcrError('OCR 识别超时，请稍后重试。') }
    try {
      const image = await renderPage(data, pageNumber)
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

export async function extractPdfText(
  input: Buffer | string,
  ocrPage: OcrPage = recognizeChineseInvoicePage,
  filename = '',
  renderers: { standard?: typeof renderPdfPage; poppler?: typeof renderPdfPageWithPoppler; layout?: typeof extractPdfLayoutText } = {},
): Promise<PdfTextExtraction> {
  return queueExtractionJob(async () => {
    try {
      const data = typeof input === 'string' ? await readFile(input) : input
      const { text: rawEmbedded, pagesTotal } = await extractEmbeddedText(data, filename)
      const embedded = normalizeInvoiceHanCharacters(rawEmbedded)
      // Keep mixed/multi-page documents on the established OCR/truncation path.
      if (pagesTotal === 1) {
        const recovered = await (renderers.layout ?? extractPdfLayoutText)(data).catch(() => null)
        const normalizedRecovered = recovered ? { ...recovered, text: normalizeInvoiceHanCharacters(recovered.text) } : null
        if (normalizedRecovered && hasUsablePdfText(normalizedRecovered.text) && !shouldOcrRailwayInvoiceText(normalizedRecovered.text)) {
          return { ...normalizedRecovered, method: 'pdf_text', pagesProcessed: 1, pagesTotal, truncated: false }
        }
      }
      const forceRailwayOcrFromEmbedded = shouldOcrRailwayInvoiceText(embedded)
      if (!forceRailwayOcrFromEmbedded && hasUsablePdfText(embedded)) return { text: embedded, method: 'pdf_text', pagesProcessed: pagesTotal, pagesTotal, truncated: false }
      const recoveredOverlay = normalizeInvoiceHanCharacters(await extractDirectUnicodeOverlayText(data).catch(() => ''))
      const embeddedWithOverlay = [embedded, recoveredOverlay].filter(Boolean).join('\n')
      const forceRailwayOcr = shouldOcrRailwayInvoiceText(embeddedWithOverlay)
      if (!forceRailwayOcr && hasUsablePdfText(embeddedWithOverlay)) return { text: embeddedWithOverlay, method: 'pdf_text', pagesProcessed: pagesTotal, pagesTotal, truncated: false }

      const ocr = await extractWithOcr(
        data,
        pagesTotal,
        ocrPage,
        shouldUsePopplerForInvoiceOcr(embeddedWithOverlay) ? (renderers.poppler ?? renderPdfPageWithPoppler) : (renderers.standard ?? renderPdfPage),
      )
      const text = normalizeInvoiceHanCharacters([embeddedWithOverlay, ocr.text].filter(Boolean).join('\n'))
      return {
        text,
        method: ocr.text || forceRailwayOcr ? 'ocr' : embeddedWithOverlay ? 'pdf_text' : 'none',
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

export async function extractImageText(input: Buffer | string, ocrPage: OcrPage = recognizeChineseInvoicePage): Promise<ImageTextExtraction> {
  return queueExtractionJob(async () => {
    const data = typeof input === 'string' ? await readFile(input) : input
    try {
      const variants = await preprocessInvoiceImage(data)
      const pageTexts: string[] = []
      // The shared Tesseract worker accepts one recognition request at a time.
      for (const image of variants) pageTexts.push(await ocrPage(image))
      const text = normalizeOcrText(pageTexts.join('\n'))
      return { text, method: text ? 'ocr' : 'none', pagesProcessed: 1, pagesTotal: 1, truncated: false }
    } catch (error) {
      await resetWorker()
      if (error instanceof PdfOcrError) throw error
      throw new PdfOcrError('图片 OCR 服务暂时不可用，请稍后重试。')
    }
  })
}

async function preprocessInvoiceImage(data: Buffer): Promise<Buffer[]> {
  const normalized = sharp(data, { limitInputPixels: 40_000_000 }).rotate().removeAlpha().resize({ width: 1600, height: 2200, fit: 'inside', withoutEnlargement: true })
  const { data: pixels, info } = await normalized.clone().raw().toBuffer({ resolveWithObject: true })
  const columns = Array<number>(info.width).fill(0)
  const rows = Array<number>(info.height).fill(0)
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels
      const red = pixels[offset] ?? 0; const green = pixels[offset + 1] ?? 0; const blue = pixels[offset + 2] ?? 0
      const maximum = Math.max(red, green, blue); const minimum = Math.min(red, green, blue)
      if (minimum > 135 && maximum - minimum < 55) { columns[x]! += 1; rows[y]! += 1 }
    }
  }
  const paperColumns = columns.flatMap((count, index) => count > info.height * 0.25 ? [index] : [])
  const paperRows = rows.flatMap((count, index) => count > info.width * 0.25 ? [index] : [])
  let region = { left: 0, top: 0, width: info.width, height: info.height }
  if (paperColumns.length && paperRows.length) {
    const padding = Math.max(8, Math.round(Math.min(info.width, info.height) * 0.01))
    const left = Math.max(0, paperColumns[0]! - padding); const right = Math.min(info.width - 1, paperColumns.at(-1)! + padding)
    const top = Math.max(0, paperRows[0]! - padding); const bottom = Math.min(info.height - 1, paperRows.at(-1)! + padding)
    if (right - left > info.width * 0.2 && bottom - top > info.height * 0.2) region = { left, top, width: right - left + 1, height: bottom - top + 1 }
  }
  const receipt = sharp(pixels, { raw: info }).extract(region).grayscale().normalize().sharpen().resize({ width: 1800, withoutEnlargement: false })
  return Promise.all([165, 210].map((threshold) => receipt.clone().threshold(threshold).png().toBuffer()))
}
