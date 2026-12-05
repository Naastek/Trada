import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFParse } from 'pdf-parse'
import sharp from 'sharp'

import { HttpError } from './httpError.js'
import { resolvePdfToolBins, type PdfToolBins } from './runtimeConfig.js'

const SUBPROCESS_CONCURRENCY_LIMIT = 2
const DEFAULT_SUBPROCESS_TIMEOUT_MS = 30_000
const DEFAULT_SUBPROCESS_MAX_BUFFER = 16 * 1024 * 1024
const DARK_PIXEL_THRESHOLD = 245
const GRID_SIZE = 16
const GRID_CELL_COUNT = GRID_SIZE * GRID_SIZE

let activeSubprocesses = 0
const subprocessWaiters: Array<() => void> = []

async function acquireSubprocessSlot(): Promise<void> {
  if (activeSubprocesses < SUBPROCESS_CONCURRENCY_LIMIT) {
    activeSubprocesses += 1
    return
  }
  await new Promise<void>((resolve) => {
    subprocessWaiters.push(resolve)
  })
  activeSubprocesses += 1
}

function releaseSubprocessSlot(): void {
  activeSubprocesses = Math.max(0, activeSubprocesses - 1)
  const next = subprocessWaiters.shift()
  if (next) next()
}

export interface SubprocessResult {
  stdout: Buffer
  stderr: Buffer
  exitCode: number
}

export async function runPdfSubprocess(
  bin: string,
  args: string[],
  options: {
    timeoutMs?: number
    maxBuffer?: number
    allowedExitCodes?: number[]
  } = {},
): Promise<SubprocessResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SUBPROCESS_TIMEOUT_MS
  const maxBuffer = options.maxBuffer ?? DEFAULT_SUBPROCESS_MAX_BUFFER
  const allowedExitCodes = new Set(options.allowedExitCodes ?? [0])

  await acquireSubprocessSlot()
  try {
    return await new Promise<SubprocessResult>((resolve, reject) => {
      execFile(
        bin,
        args,
        { encoding: 'buffer', timeout: timeoutMs, maxBuffer },
        (error, stdout, stderr) => {
          const outBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '')
          const errBuf = Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '')
          if (!error) {
            resolve({ stdout: outBuf, stderr: errBuf, exitCode: 0 })
            return
          }
          const code = typeof (error as NodeJS.ErrnoException & { code?: number | string }).code === 'number'
            ? (error as unknown as { code: number }).code
            : null
          if (code !== null && allowedExitCodes.has(code)) {
            resolve({ stdout: outBuf, stderr: errBuf, exitCode: code })
            return
          }
          const errWithDetail = Object.assign(new Error(
            `${bin} exited with ${code ?? (error as NodeJS.ErrnoException).code ?? 'error'}: ${errBuf.toString('utf8').trim() || error.message}`,
          ), {
            exitCode: code,
            errnoCode: typeof (error as NodeJS.ErrnoException).code === 'string' ? (error as NodeJS.ErrnoException).code : undefined,
            stdout: outBuf,
            stderr: errBuf,
            cause: error,
          })
          reject(errWithDetail)
        },
      )
    })
  } finally {
    releaseSubprocessSlot()
  }
}

export function isPasswordLockedError(error: unknown): boolean {
  const text = extractErrorText(error).toLowerCase()
  return text.includes('invalid password')
    || text.includes('incorrect password')
    || text.includes('password required')
    || text.includes('command line error: incorrect password')
    || text.includes('is encrypted')
}

export function extractErrorText(error: unknown): string {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (error instanceof Error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr
    const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : typeof stderr === 'string' ? stderr : ''
    return `${error.message}\n${stderrText}`.trim()
  }
  return String(error)
}

export function countMeaningfulChars(text: string): number {
  return (text.match(/[\p{Script=Han}\p{L}\p{N}]/gu) ?? []).length
}

export interface ParsedPgmImage {
  width: number
  height: number
  data: Uint8Array
}

export function parsePgmBuffer(buffer: Buffer): ParsedPgmImage {
  let offset = 0
  const readToken = (): string => {
    while (offset < buffer.length) {
      const byte = buffer[offset]!
      if (byte === 0x23) {
        while (offset < buffer.length && buffer[offset] !== 0x0a) offset += 1
        continue
      }
      if (byte <= 0x20) {
        offset += 1
        continue
      }
      break
    }
    const start = offset
    while (offset < buffer.length && buffer[offset]! > 0x20 && buffer[offset]! !== 0x23) {
      offset += 1
    }
    return buffer.subarray(start, offset).toString('ascii')
  }

  const magic = readToken()
  if (magic !== 'P5') {
    throw new Error(`Unsupported PGM format: ${magic || 'empty'}`)
  }
  const width = Number.parseInt(readToken(), 10)
  const height = Number.parseInt(readToken(), 10)
  const maxVal = Number.parseInt(readToken(), 10)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || maxVal <= 0 || maxVal > 255) {
    throw new Error(`Invalid PGM header: ${width}x${height} maxVal=${maxVal}`)
  }
  // Exactly one whitespace byte separates maxVal from binary pixel payload.
  if (offset < buffer.length && buffer[offset]! <= 0x20) offset += 1
  const expectedLength = width * height
  if (buffer.length - offset < expectedLength) {
    throw new Error(`Truncated PGM payload: expected ${expectedLength}, got ${buffer.length - offset}`)
  }
  return {
    width,
    height,
    data: buffer.subarray(offset, offset + expectedLength),
  }
}

export interface RegionInkAnalysis {
  inkPixels: number
  totalPixels: number
  inkRatio: number
  grid: Uint32Array
}

export function analyzeGrayscaleRegion(
  image: ParsedPgmImage,
  region: { x: number; y: number; width: number; height: number },
  borderInsetPx = 2,
): RegionInkAnalysis {
  const x0 = Math.max(0, Math.min(image.width, Math.floor(region.x) + borderInsetPx))
  const y0 = Math.max(0, Math.min(image.height, Math.floor(region.y) + borderInsetPx))
  const x1 = Math.max(x0, Math.min(image.width, Math.floor(region.x + region.width) - borderInsetPx))
  const y1 = Math.max(y0, Math.min(image.height, Math.floor(region.y + region.height) - borderInsetPx))
  const regionW = x1 - x0
  const regionH = y1 - y0
  const grid = new Uint32Array(GRID_CELL_COUNT)
  if (regionW <= 0 || regionH <= 0) {
    return { inkPixels: 0, totalPixels: 0, inkRatio: 0, grid }
  }

  let inkPixels = 0
  const totalPixels = regionW * regionH
  const { width, data } = image
  for (let py = y0; py < y1; py += 1) {
    const gy = Math.min(GRID_SIZE - 1, Math.floor(((py - y0) * GRID_SIZE) / regionH))
    const rowOffset = py * width
    const gridRowOffset = gy * GRID_SIZE
    for (let px = x0; px < x1; px += 1) {
      if (data[rowOffset + px]! < DARK_PIXEL_THRESHOLD) {
        inkPixels += 1
        const gx = Math.min(GRID_SIZE - 1, Math.floor(((px - x0) * GRID_SIZE) / regionW))
        grid[gridRowOffset + gx] = (grid[gridRowOffset + gx] ?? 0) + 1
      }
    }
  }
  return {
    inkPixels,
    totalPixels,
    inkRatio: totalPixels > 0 ? inkPixels / totalPixels : 0,
    grid,
  }
}

export interface SourcePageBaseline {
  pageIndex: number
  widthPx: number
  heightPx: number
  inkPixels: number
  totalPixels: number
  inkRatio: number
  grid: Uint32Array
  textChars: number
}

export interface ExpectedMergedPage {
  mergedPageNumber: number
  totalPages: number
  invoiceIndex: number
  filename: string
  kind: 'invoice' | 'attachment'
  sourceMediaType: 'application/pdf' | 'image/jpeg' | 'image/png'
  sourcePageIndex: number
  sourcePageCount: number
  visualWidthPt: number
  bodyHeightPt: number
  infoHeightPt: number
  /** Visual top-left coordinates (in pt) where the source page body is drawn on the target page. */
  bodyRectPt?: { x: number; y: number; width: number; height: number }
  /** Proportional scale factor applied to fit the source page into bodyRectPt. */
  contentScale?: number
  baseline: SourcePageBaseline
}

export interface PdfVerificationOptions {
  bins?: Partial<PdfToolBins>
}

function mergeBins(overrides?: Partial<PdfToolBins>): PdfToolBins {
  return { ...resolvePdfToolBins(), ...overrides }
}

async function renderPdfPagesToPgm(pdfBytes: Buffer, bins: PdfToolBins): Promise<ParsedPgmImage[]> {
  const dir = await mkdtemp(join(tmpdir(), 'expenses-pgm-'))
  try {
    const inputPath = join(dir, 'source.pdf')
    const outPrefix = join(dir, 'page')
    await writeFile(inputPath, pdfBytes, { mode: 0o400 })
    await runPdfSubprocess(bins.pdftoppmBin, ['-gray', '-r', '72', '-cropbox', inputPath, outPrefix])
    const entries = (await readdir(dir))
      .filter((name) => name.startsWith('page-') && name.endsWith('.pgm'))
      .sort((a, b) => {
        const na = Number.parseInt(a.slice(5, -4), 10)
        const nb = Number.parseInt(b.slice(5, -4), 10)
        return na - nb
      })
    const images: ParsedPgmImage[] = []
    for (const entry of entries) {
      images.push(parsePgmBuffer(await readFile(join(dir, entry))))
    }
    return images
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function extractPerPageTextWithPdftotext(pdfBytes: Buffer, bins: PdfToolBins): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'expenses-txt-'))
  try {
    const inputPath = join(dir, 'source.pdf')
    await writeFile(inputPath, pdfBytes, { mode: 0o400 })
    const { stdout } = await runPdfSubprocess(bins.pdftotextBin, [inputPath, '-'])
    const raw = stdout.toString('utf8')
    const pages = raw.split('\f')
    if (pages.length > 1 && pages.at(-1)?.trim() === '') pages.pop()
    return pages
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function extractCroppedBodyTextChars(
  pdfPath: string,
  pageNumber: number,
  visualWidthPt: number,
  bodyHeightPt: number,
  bins: PdfToolBins,
  bodyRectPt?: { x: number; y: number; width: number; height: number },
): Promise<number> {
  const cropX = bodyRectPt ? Math.max(0, Math.floor(bodyRectPt.x) - 2) : 0
  const cropY = bodyRectPt ? Math.max(0, Math.floor(bodyRectPt.y) - 2) : 0
  const cropW = bodyRectPt
    ? Math.max(1, Math.min(Math.ceil(visualWidthPt) - cropX, Math.ceil(bodyRectPt.width) + 4))
    : Math.max(1, Math.floor(visualWidthPt))
  const cropH = bodyRectPt
    ? Math.max(1, Math.min(Math.ceil(bodyHeightPt) - cropY, Math.ceil(bodyRectPt.height) + 4))
    : Math.max(1, Math.floor(bodyHeightPt))
  const { stdout } = await runPdfSubprocess(bins.pdftotextBin, [
    '-f', String(pageNumber),
    '-l', String(pageNumber),
    '-r', '72',
    '-x', String(cropX),
    '-y', String(cropY),
    '-W', String(cropW),
    '-H', String(cropH),
    pdfPath,
    '-',
  ])
  return countMeaningfulChars(stdout.toString('utf8'))
}

export async function capturePdfSourceBaseline(
  sourceData: Buffer,
  meta: { invoiceIndex: number; filename: string; kind: 'invoice' | 'attachment' },
  options: PdfVerificationOptions = {},
): Promise<SourcePageBaseline[]> {
  const bins = mergeBins(options.bins)
  let images: ParsedPgmImage[]
  try {
    images = await renderPdfPagesToPgm(sourceData, bins)
  } catch (error) {
    if (isPasswordLockedError(error)) {
      throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${meta.filename}`)
    }
    throw new HttpError(400, `文件不是有效 PDF：${meta.filename}`)
  }
  if (images.length === 0) {
    throw new HttpError(400, `文件不是有效 PDF：${meta.filename}`)
  }
  const pageTexts = await extractPerPageTextWithPdftotext(sourceData, bins).catch(() => [] as string[])
  const baselines: SourcePageBaseline[] = images.map((image, pageIndex) => {
    const analysis = analyzeGrayscaleRegion(image, { x: 0, y: 0, width: image.width, height: image.height }, 2)
    return {
      pageIndex,
      widthPx: image.width,
      heightPx: image.height,
      inkPixels: analysis.inkPixels,
      totalPixels: analysis.totalPixels,
      inkRatio: analysis.inkRatio,
      grid: analysis.grid,
      textChars: countMeaningfulChars(pageTexts[pageIndex] ?? ''),
    }
  })

  if (meta.kind === 'invoice' && baselines.every((entry) => entry.inkPixels < 50 || entry.inkRatio < 0.0002)) {
    throw new HttpError(
      400,
      `第 ${meta.invoiceIndex + 1} 张发票「${meta.filename}」原件票面为空白，无法导出。请重新下载该发票原件后替换重试。`,
    )
  }

  return baselines
}

export function inMemoryPlaceholderBaselines(pageCount: number): SourcePageBaseline[] {
  return Array.from({ length: Math.max(1, pageCount) }, (_, pageIndex) => ({
    pageIndex,
    widthPx: 595,
    heightPx: 842,
    inkPixels: 0,
    totalPixels: 1,
    inkRatio: 0,
    grid: new Uint32Array(0),
    textChars: 0,
  }))
}

export async function captureImageSourceBaseline(
  normalizedImage: Buffer,
  targetWidthPt: number,
  targetHeightPt: number,
  meta: { invoiceIndex: number; filename: string; kind: 'invoice' | 'attachment' },
): Promise<SourcePageBaseline> {
  const widthPx = Math.max(1, Math.round(targetWidthPt))
  const heightPx = Math.max(1, Math.round(targetHeightPt))
  const { data, info } = await sharp(normalizedImage, { limitInputPixels: 40_000_000 })
    .flatten({ background: '#ffffff' })
    .resize({ width: widthPx, height: heightPx, fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const analysis = analyzeGrayscaleRegion(
    { width: info.width, height: info.height, data },
    { x: 0, y: 0, width: info.width, height: info.height },
    2,
  )
  if (meta.kind === 'invoice' && (analysis.inkPixels < 50 || analysis.inkRatio < 0.0002)) {
    throw new HttpError(
      400,
      `第 ${meta.invoiceIndex + 1} 张发票「${meta.filename}」原件票面为空白，无法导出。请重新下载该发票原件后替换重试。`,
    )
  }
  return {
    pageIndex: 0,
    widthPx: info.width,
    heightPx: info.height,
    inkPixels: analysis.inkPixels,
    totalPixels: analysis.totalPixels,
    inkRatio: analysis.inkRatio,
    grid: analysis.grid,
    textChars: 0,
  }
}

export interface FidelityFailure {
  pageNumber: number
  invoiceIndex: number
  filename: string
  gate: 'gate1_structure' | 'gate2_blank' | 'gate3_retention' | 'gate4_footer'
  reason: string
}

function compareBodyPageFidelity(
  mergedImage: ParsedPgmImage,
  expected: ExpectedMergedPage,
): FidelityFailure | null {
  const { baseline } = expected
  const footerCropPx = Math.ceil(expected.infoHeightPt) + 4
  const bodyHeightPx = Math.max(0, mergedImage.height - footerCropPx)
  const bodyRegion = expected.bodyRectPt
    ? {
        x: Math.max(0, expected.bodyRectPt.x),
        y: Math.max(0, expected.bodyRectPt.y),
        width: Math.max(0, Math.min(mergedImage.width - Math.max(0, expected.bodyRectPt.x), expected.bodyRectPt.width)),
        height: Math.max(0, Math.min(bodyHeightPx - Math.max(0, expected.bodyRectPt.y), expected.bodyRectPt.height)),
      }
    : { x: 0, y: 0, width: mergedImage.width, height: bodyHeightPx }
  const bodyAnalysis = analyzeGrayscaleRegion(mergedImage, bodyRegion, 2)

  // Gate 2: Cropped body non-blank hard gate
  if (baseline.inkPixels >= 50 && baseline.inkRatio >= 0.0002) {
    if (bodyAnalysis.inkPixels < 50 || bodyAnalysis.inkRatio < 0.0002) {
      return {
        pageNumber: expected.mergedPageNumber,
        invoiceIndex: expected.invoiceIndex,
        filename: expected.filename,
        gate: 'gate2_blank',
        reason: `正文区域空白（墨迹像素 ${bodyAnalysis.inkPixels}，占比 ${(bodyAnalysis.inkRatio * 100).toFixed(3)}%）`,
      }
    }
  }
  if (expected.kind === 'invoice' && expected.sourcePageCount === 1 && (bodyAnalysis.inkPixels < 50 || bodyAnalysis.inkRatio < 0.0002)) {
    return {
      pageNumber: expected.mergedPageNumber,
      invoiceIndex: expected.invoiceIndex,
      filename: expected.filename,
      gate: 'gate2_blank',
      reason: `发票正文区域近似空白（墨迹像素 ${bodyAnalysis.inkPixels}，占比 ${(bodyAnalysis.inkRatio * 100).toFixed(3)}%）`,
    }
  }

  // Gate 3a: Global ink retention (scaled down cleanly when oversized sources shrink to fit A4)
  const scaleFactor = expected.contentScale && expected.contentScale > 0 && expected.contentScale < 1
    ? expected.contentScale * expected.contentScale
    : 1
  if (baseline.inkPixels >= 200 && bodyAnalysis.inkPixels < baseline.inkPixels * 0.70 * scaleFactor) {
    return {
      pageNumber: expected.mergedPageNumber,
      invoiceIndex: expected.invoiceIndex,
      filename: expected.filename,
      gate: 'gate3_retention',
      reason: `正文墨迹留存不足（原件 ${baseline.inkPixels} px，合页 ${bodyAnalysis.inkPixels} px）`,
    }
  }

  // Gate 3b: 16x16 local grid retention (catches missing red seal / QR code / table rows / clipping)
  let activeSourceCells = 0
  let retainedCells = 0
  for (let i = 0; i < GRID_CELL_COUNT; i += 1) {
    if ((baseline.grid[i] ?? 0) >= 25) {
      activeSourceCells += 1
      if ((bodyAnalysis.grid[i] ?? 0) > 0) {
        retainedCells += 1
      }
    }
  }
  if (activeSourceCells > 0 && retainedCells / activeSourceCells < 0.85) {
    return {
      pageNumber: expected.mergedPageNumber,
      invoiceIndex: expected.invoiceIndex,
      filename: expected.filename,
      gate: 'gate3_retention',
      reason: `局部票面要素网格留存不足（${retainedCells}/${activeSourceCells} 活跃格，可能丢失印章、二维码或表体）`,
    }
  }

  return null
}

/**
 * Shared Gate 1a check: verifies Poppler pdfinfo readability, page count, and per-page
 * visual dimensions (`visualWidthPt` x `bodyHeightPt + infoHeightPt`, tolerance 1.0 pt).
 */
async function verifyPdfInfoStructureAndSizes(
  pdfPath: string,
  expectedPages: ExpectedMergedPage[],
  bins: PdfToolBins,
  options: {
    getPdfPageNumber: (expected: ExpectedMergedPage, index: number) => number
    openFailPrefix: string
    countFailLabel: string
  },
): Promise<FidelityFailure | null> {
  if (expectedPages.length === 0) return null
  const first = expectedPages[0]!

  let infoParsed: { pageCount: number; pages: Map<number, PdfInfoPageSize> }
  try {
    const { stdout } = await runPdfSubprocess(bins.pdfinfoBin, [
      '-f', '1',
      '-l', String(expectedPages.length),
      pdfPath,
    ])
    infoParsed = parsePdfInfoPages(stdout.toString('utf8'))
  } catch (error) {
    return {
      pageNumber: first.mergedPageNumber,
      invoiceIndex: first.invoiceIndex,
      filename: first.filename,
      gate: 'gate1_structure',
      reason: `${options.openFailPrefix}（${extractErrorText(error)}）`,
    }
  }

  if (infoParsed.pageCount !== expectedPages.length) {
    return {
      pageNumber: first.mergedPageNumber,
      invoiceIndex: first.invoiceIndex,
      filename: first.filename,
      gate: 'gate1_structure',
      reason: `${options.countFailLabel}（期望 ${expectedPages.length} 页，Poppler 读取 ${infoParsed.pageCount} 页）`,
    }
  }

  for (let idx = 0; idx < expectedPages.length; idx += 1) {
    const expected = expectedPages[idx]!
    const actualSize = infoParsed.pages.get(options.getPdfPageNumber(expected, idx))
    if (!actualSize) continue
    const expectedHeightPt = expected.bodyHeightPt + expected.infoHeightPt
    if (
      Math.abs(actualSize.visualWidthPt - expected.visualWidthPt) > 1.0
      || Math.abs(actualSize.visualHeightPt - expectedHeightPt) > 1.0
    ) {
      return {
        pageNumber: expected.mergedPageNumber,
        invoiceIndex: expected.invoiceIndex,
        filename: expected.filename,
        gate: 'gate1_structure',
        reason: `合页尺寸偏差过大（期望 ${expected.visualWidthPt.toFixed(1)}×${expectedHeightPt.toFixed(1)} pt，实际 ${actualSize.visualWidthPt.toFixed(1)}×${actualSize.visualHeightPt.toFixed(1)} pt）`,
      }
    }
  }

  return null
}

/**
 * Single-source fidelity check run immediately after each tier produces a segment.
 * Allows automatic fallback to the next tier for that single source before assembly.
 */
export async function verifySegmentFidelity(
  segmentBytes: Buffer,
  expectedPages: ExpectedMergedPage[],
  options: PdfVerificationOptions = {},
): Promise<{ ok: true } | { ok: false; failure: FidelityFailure }> {
  if (expectedPages.length === 0) return { ok: true }
  const bins = mergeBins(options.bins)
  const dir = await mkdtemp(join(tmpdir(), 'expenses-seg-verify-'))
  try {
    const segPath = join(dir, 'segment.pdf')
    await writeFile(segPath, segmentBytes, { mode: 0o400 })

    // Gate 1a: Poppler pdfinfo structure, page count, and per-page dimensions (1-based within segment)
    const sizeFailure = await verifyPdfInfoStructureAndSizes(segPath, expectedPages, bins, {
      getPdfPageNumber: (_expected, idx) => idx + 1,
      openFailPrefix: 'Poppler 无法打开分段 PDF',
      countFailLabel: '分段页数不符',
    })
    if (sizeFailure) return { ok: false, failure: sizeFailure }

    // Render segment pages to PGM
    const outPrefix = join(dir, 'page')
    const renderResult = await runPdfSubprocess(bins.pdftoppmBin, ['-gray', '-r', '72', '-cropbox', segPath, outPrefix])
    const fontError = detectPopplerFontError(renderResult.stderr)
    if (fontError) {
      const first = expectedPages[0]!
      return {
        ok: false,
        failure: {
          pageNumber: first.mergedPageNumber,
          invoiceIndex: first.invoiceIndex,
          filename: first.filename,
          gate: 'gate4_footer',
          reason: `嵌入字体损坏导致渲染异常（${fontError}）`,
        },
      }
    }
    const entries = (await readdir(dir))
      .filter((name) => name.startsWith('page-') && name.endsWith('.pgm'))
      .sort((a, b) => Number.parseInt(a.slice(5, -4), 10) - Number.parseInt(b.slice(5, -4), 10))

    if (entries.length !== expectedPages.length) {
      const first = expectedPages[0]!
      return {
        ok: false,
        failure: {
          pageNumber: first.mergedPageNumber,
          invoiceIndex: first.invoiceIndex,
          filename: first.filename,
          gate: 'gate1_structure',
          reason: `分段页数不符（期望 ${expectedPages.length} 页，实际 ${entries.length} 页）`,
        },
      }
    }

    for (let idx = 0; idx < expectedPages.length; idx += 1) {
      const expected = expectedPages[idx]!
      const pgm = parsePgmBuffer(await readFile(join(dir, entries[idx]!)))
      const bodyFailure = compareBodyPageFidelity(pgm, expected)
      if (bodyFailure) return { ok: false, failure: bodyFailure }

      // Gate 3c: Vector text retention
      if (expected.sourceMediaType === 'application/pdf' && expected.baseline.textChars >= 15) {
        const mergedTextChars = await extractCroppedBodyTextChars(
          segPath,
          idx + 1,
          expected.visualWidthPt,
          expected.bodyHeightPt,
          bins,
          expected.bodyRectPt,
        ).catch(() => 0)
        if (mergedTextChars < expected.baseline.textChars * 0.80) {
          return {
            ok: false,
            failure: {
              pageNumber: expected.mergedPageNumber,
              invoiceIndex: expected.invoiceIndex,
              filename: expected.filename,
              gate: 'gate3_retention',
              reason: `矢量文本留存不足（原件 ${expected.baseline.textChars} 字，合页 ${mergedTextChars} 字）`,
            },
          }
        }
      }
    }

    return { ok: true }
  } catch (error) {
    const first = expectedPages[0]!
    return {
      ok: false,
      failure: {
        pageNumber: first.mergedPageNumber,
        invoiceIndex: first.invoiceIndex,
        filename: first.filename,
        gate: 'gate1_structure',
        reason: `分段渲染校验失败：${extractErrorText(error)}`,
      },
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

interface PdfInfoPageSize {
  visualWidthPt: number
  visualHeightPt: number
}

function parsePdfInfoPages(stdout: string): { pageCount: number; pages: Map<number, PdfInfoPageSize> } {
  const countMatch = stdout.match(/^Pages:\s+(\d+)/m)
  const pageCount = countMatch ? Number.parseInt(countMatch[1]!, 10) : 0
  const sizes = new Map<number, { w: number; h: number }>()
  const rots = new Map<number, number>()

  for (const match of stdout.matchAll(/^Page\s+(\d+)\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/gm)) {
    sizes.set(Number.parseInt(match[1]!, 10), {
      w: Number.parseFloat(match[2]!),
      h: Number.parseFloat(match[3]!),
    })
  }
  for (const match of stdout.matchAll(/^Page\s+(\d+)\s+rot:\s+(-?\d+)/gm)) {
    rots.set(Number.parseInt(match[1]!, 10), Number.parseInt(match[2]!, 10))
  }

  // Fallback for single-page pdfinfo output without "Page 1 size:"
  if (sizes.size === 0 && pageCount === 1) {
    const singleSize = stdout.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m)
    const singleRot = stdout.match(/^Page rot:\s+(-?\d+)/m)
    if (singleSize) {
      sizes.set(1, { w: Number.parseFloat(singleSize[1]!), h: Number.parseFloat(singleSize[2]!) })
      rots.set(1, singleRot ? Number.parseInt(singleRot[1]!, 10) : 0)
    }
  }

  const pages = new Map<number, PdfInfoPageSize>()
  for (const [pageNum, { w, h }] of sizes.entries()) {
    const rot = (((rots.get(pageNum) ?? 0) % 360) + 360) % 360
    const swapped = rot === 90 || rot === 270
    pages.set(pageNum, {
      visualWidthPt: swapped ? h : w,
      visualHeightPt: swapped ? w : h,
    })
  }
  return { pageCount, pages }
}

export function detectPopplerFontError(stderr: Buffer | string): string | null {
  const text = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr
  const patterns = [
    /Syntax Error:\s*Embedded font file may be invalid/i,
    /Syntax Error:\s*Couldn't create a font for\s+[^\r\n]+/i,
    /Syntax Error:\s*non-embedded font using identity encoding:\s*[^\r\n]+/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) return match[0].trim()
  }
  return null
}

export function formatFinalGateErrorMessage(failure: FidelityFailure): string {
  const label = `第 ${failure.invoiceIndex + 1} 张发票「${failure.filename}」（合并后第 ${failure.pageNumber} 页）`
  return `${label}经三级无损引擎处理后仍未通过票面完整性终检（${failure.reason}），已停止导出。请重新下载该发票原件后替换重试。`
}

/**
 * Final 4-gate anti-blank & fidelity verification executed on the final merged PDF bytes
 * right before returning a download or uploading to Feishu.
 */
export async function verifyFinalMergedExpensePdf(
  finalMergedPdfBytes: Buffer,
  expectedPages: ExpectedMergedPage[],
  options: PdfVerificationOptions = {},
): Promise<void> {
  if (expectedPages.length === 0) return
  const bins = mergeBins(options.bins)
  const dir = await mkdtemp(join(tmpdir(), 'expenses-final-gate-'))
  try {
    const mergedPath = join(dir, 'merged.pdf')
    await writeFile(mergedPath, finalMergedPdfBytes, { mode: 0o400 })

    // Gate 1a: Poppler pdfinfo structure, page count, and per-page dimensions
    const gate1aFailure = await verifyPdfInfoStructureAndSizes(mergedPath, expectedPages, bins, {
      getPdfPageNumber: (expected) => expected.mergedPageNumber,
      openFailPrefix: 'Poppler 无法打开最终合页 PDF',
      countFailLabel: '最终合页总页数不符',
    })
    if (gate1aFailure) {
      throw new HttpError(422, formatFinalGateErrorMessage(gate1aFailure))
    }

    // Gate 1b: PDF.js (pdf-parse) dual-engine open, page count & per-page text
    let pdfJsPages: Array<{ text: string }>
    const parser = new PDFParse({ data: finalMergedPdfBytes })
    try {
      const parsed = await parser.getText()
      pdfJsPages = parsed.pages
    } catch (error) {
      const first = expectedPages[0]!
      throw new HttpError(422, formatFinalGateErrorMessage({
        pageNumber: first.mergedPageNumber,
        invoiceIndex: first.invoiceIndex,
        filename: first.filename,
        gate: 'gate1_structure',
        reason: `PDF.js 引擎无法打开最终合页 PDF（${extractErrorText(error)}）`,
      }))
    } finally {
      await parser.destroy().catch(() => undefined)
    }

    if (pdfJsPages.length !== expectedPages.length) {
      const first = expectedPages[0]!
      throw new HttpError(422, formatFinalGateErrorMessage({
        pageNumber: first.mergedPageNumber,
        invoiceIndex: first.invoiceIndex,
        filename: first.filename,
        gate: 'gate1_structure',
        reason: `PDF.js 读取页数不符（期望 ${expectedPages.length} 页，实际 ${pdfJsPages.length} 页）`,
      }))
    }

    // Gate 2 + Gate 3 + Gate 4: Render final merged PDF once at 72 DPI grayscale PGM
    const outPrefix = join(dir, 'page')
    const renderResult = await runPdfSubprocess(bins.pdftoppmBin, ['-gray', '-r', '72', '-cropbox', mergedPath, outPrefix])
    const fontError = detectPopplerFontError(renderResult.stderr)
    if (fontError) {
      const first = expectedPages[0]!
      throw new HttpError(422, formatFinalGateErrorMessage({
        pageNumber: first.mergedPageNumber,
        invoiceIndex: first.invoiceIndex,
        filename: first.filename,
        gate: 'gate4_footer',
        reason: `嵌入字体损坏导致渲染异常（${fontError}）`,
      }))
    }
    const pgmFiles = (await readdir(dir))
      .filter((name) => name.startsWith('page-') && name.endsWith('.pgm'))
      .sort((a, b) => Number.parseInt(a.slice(5, -4), 10) - Number.parseInt(b.slice(5, -4), 10))

    if (pgmFiles.length !== expectedPages.length) {
      const first = expectedPages[0]!
      throw new HttpError(422, formatFinalGateErrorMessage({
        pageNumber: first.mergedPageNumber,
        invoiceIndex: first.invoiceIndex,
        filename: first.filename,
        gate: 'gate1_structure',
        reason: `渲染页数不符（期望 ${expectedPages.length} 页，实际 ${pgmFiles.length} 页）`,
      }))
    }

    const totalPages = expectedPages.length
    for (let idx = 0; idx < expectedPages.length; idx += 1) {
      const expected = expectedPages[idx]!
      const pgm = parsePgmBuffer(await readFile(join(dir, pgmFiles[idx]!)))

      // Gate 2 & Gate 3a/3b: Cropped body non-blank + global ink + 16x16 grid retention
      const bodyFailure = compareBodyPageFidelity(pgm, expected)
      if (bodyFailure) {
        throw new HttpError(422, formatFinalGateErrorMessage(bodyFailure))
      }

      // Gate 3c: Vector text retention on cropped body region
      if (expected.sourceMediaType === 'application/pdf' && expected.baseline.textChars >= 15) {
        const mergedTextChars = await extractCroppedBodyTextChars(
          mergedPath,
          expected.mergedPageNumber,
          expected.visualWidthPt,
          expected.bodyHeightPt,
          bins,
          expected.bodyRectPt,
        ).catch(() => 0)
        if (mergedTextChars < expected.baseline.textChars * 0.80) {
          throw new HttpError(422, formatFinalGateErrorMessage({
            pageNumber: expected.mergedPageNumber,
            invoiceIndex: expected.invoiceIndex,
            filename: expected.filename,
            gate: 'gate3_retention',
            reason: `矢量文本留存不足（原件 ${expected.baseline.textChars} 字，合页 ${mergedTextChars} 字）`,
          }))
        }
      }

      // Gate 4: Footer band non-blank ink + exact continuous page label "第 k / N 页"
      const footerY = Math.max(0, pgm.height - Math.ceil(expected.infoHeightPt))
      const footerAnalysis = analyzeGrayscaleRegion(
        pgm,
        { x: 0, y: footerY, width: pgm.width, height: pgm.height - footerY },
        1,
      )
      if (footerAnalysis.inkPixels < 20) {
        throw new HttpError(422, formatFinalGateErrorMessage({
          pageNumber: expected.mergedPageNumber,
          invoiceIndex: expected.invoiceIndex,
          filename: expected.filename,
          gate: 'gate4_footer',
          reason: '底部发票信息栏缺失或全白',
        }))
      }
      const expectedPageLabel = `第 ${expected.mergedPageNumber} / ${totalPages} 页`
      const normalizedPageText = (pdfJsPages[idx]?.text ?? '').replace(/\s+/gu, ' ')
      if (!normalizedPageText.includes(expectedPageLabel)) {
        throw new HttpError(422, formatFinalGateErrorMessage({
          pageNumber: expected.mergedPageNumber,
          invoiceIndex: expected.invoiceIndex,
          filename: expected.filename,
          gate: 'gate4_footer',
          reason: `底部页码栏缺失或不匹配（期望「${expectedPageLabel}」）`,
        }))
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
