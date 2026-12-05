import fontkit from '@pdf-lib/fontkit'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import subsetFont from 'subset-font'
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  popGraphicsState,
  pushGraphicsState,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib'

import { HttpError } from './httpError.js'
import {
  extractErrorText,
  formatFinalGateErrorMessage,
  isPasswordLockedError,
  runPdfSubprocess,
  verifySegmentFidelity,
  type ExpectedMergedPage,
  type FidelityFailure,
  type SourcePageBaseline,
} from './pdfMergeFinalGate.js'
import { PDF_SAFE_FONT_FEATURES } from './pdfTextUtils.js'
import { resolvePdfToolBins, type PdfToolBins } from './runtimeConfig.js'

const MAX_DISTILLED_PDF_BYTES = 64 * 1024 * 1024
const QPDF_SUCCESS_EXIT_CODES = [0, 3]

export const A4_PORTRAIT_PT = { width: 595.28, height: 841.89 } as const
export const A4_LANDSCAPE_PT = { width: 841.89, height: 595.28 } as const
export const A4_PRINT_MARGIN_PT = 12
const A4_DIMENSION_TOLERANCE_PT = 2

export function isStandardA4PageSize(
  widthPt: number,
  heightPt: number,
  tolerancePt = A4_DIMENSION_TOLERANCE_PT,
): boolean {
  if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt)) return false
  const matchesPortrait =
    Math.abs(widthPt - A4_PORTRAIT_PT.width) <= tolerancePt
    && Math.abs(heightPt - A4_PORTRAIT_PT.height) <= tolerancePt
  const matchesLandscape =
    Math.abs(widthPt - A4_LANDSCAPE_PT.width) <= tolerancePt
    && Math.abs(heightPt - A4_LANDSCAPE_PT.height) <= tolerancePt
  return matchesPortrait || matchesLandscape
}

/**
 * Verify in-memory that every page of a PDF buffer is already normalized to upright
 * standard A4 (portrait or landscape) within tolerance. Legacy archived merged PDFs
 * (e.g. ~595x460pt raw invoice + narrow footer) return false so callers can rebuild them.
 */
export async function isNormalizedA4PdfBuffer(data: Buffer): Promise<boolean> {
  if (!data || data.byteLength === 0) return false
  try {
    const doc = await PDFDocument.load(adaptPdfLexicalBoundariesForPdfLib(data), { ignoreEncryption: true })
    const pages = doc.getPages()
    if (pages.length === 0) return false
    for (const page of pages) {
      if (normalizeRotation(page.getRotation().angle) !== 0) return false
      const rawMedia = page.getMediaBox()
      const mediaBox: PdfBox = [rawMedia.x, rawMedia.y, rawMedia.x + rawMedia.width, rawMedia.y + rawMedia.height]
      const rawCrop = page.node.CropBox() ? page.getCropBox() : undefined
      const cropBox: PdfBox | undefined = rawCrop
        ? [rawCrop.x, rawCrop.y, rawCrop.x + rawCrop.width, rawCrop.y + rawCrop.height]
        : undefined
      const visibleBox = intersectBoxes(mediaBox, cropBox)
      const userUnit = readPdfLibUserUnit(page)
      const widthPt = (visibleBox[2] - visibleBox[0]) * userUnit
      const heightPt = (visibleBox[3] - visibleBox[1]) * userUnit
      if (!isStandardA4PageSize(widthPt, heightPt)) return false
    }
    return true
  } catch {
    return false
  }
}

export interface A4FitLayout {
  pageWidthPt: number
  pageHeightPt: number
  orientation: 'portrait' | 'landscape'
  infoHeightPt: number
  lines: string[]
  scale: number
  drawXPt: number
  drawYPt: number
  drawWidthPt: number
  drawHeightPt: number
  bodyRectPt: { x: number; y: number; width: number; height: number }
}

/**
 * Normalize any source page/image dimensions into standard A4 (landscape for wider sources,
 * portrait otherwise), maximizing proportional scale inside printable margins above the footer band.
 */
export function computeA4FitLayout(
  sourceWidthPt: number,
  sourceHeightPt: number,
  layoutForWidth: (pageWidth: number) => { height: number; lines: string[] },
): A4FitLayout {
  const safeSrcW = Number.isFinite(sourceWidthPt) && sourceWidthPt > 0 ? sourceWidthPt : A4_PORTRAIT_PT.width
  const safeSrcH = Number.isFinite(sourceHeightPt) && sourceHeightPt > 0 ? sourceHeightPt : A4_PORTRAIT_PT.height
  const isLandscape = safeSrcW > safeSrcH
  const pageWidthPt = isLandscape ? A4_LANDSCAPE_PT.width : A4_PORTRAIT_PT.width
  const pageHeightPt = isLandscape ? A4_LANDSCAPE_PT.height : A4_PORTRAIT_PT.height
  const info = layoutForWidth(pageWidthPt)
  const infoHeightPt = info.height
  const availW = Math.max(1, pageWidthPt - A4_PRINT_MARGIN_PT * 2)
  const availH = Math.max(1, pageHeightPt - infoHeightPt - A4_PRINT_MARGIN_PT * 2)
  const scale = Math.min(availW / safeSrcW, availH / safeSrcH)
  const drawWidthPt = safeSrcW * scale
  const drawHeightPt = safeSrcH * scale
  const drawXPt = A4_PRINT_MARGIN_PT + (availW - drawWidthPt) / 2
  const drawYPt = infoHeightPt + A4_PRINT_MARGIN_PT + (availH - drawHeightPt) / 2
  return {
    pageWidthPt,
    pageHeightPt,
    orientation: isLandscape ? 'landscape' : 'portrait',
    infoHeightPt,
    lines: info.lines,
    scale,
    drawXPt,
    drawYPt,
    drawWidthPt,
    drawHeightPt,
    bodyRectPt: {
      x: drawXPt,
      y: pageHeightPt - (drawYPt + drawHeightPt),
      width: drawWidthPt,
      height: drawHeightPt,
    },
  }
}

/**
 * Subset the annotation font with HarfBuzz (subset-font) for only the characters
 * actually drawn, then embed with `subset: false` and OpenType GSUB disabled so
 * pdf-lib's /W width table and /ToUnicode CMap match every rendered glyph 1:1.
 */
export async function embedSubsettedAnnotationFont(
  doc: PDFDocument,
  fontBytes: Buffer,
  textSamples: Iterable<string>,
): Promise<PDFFont> {
  doc.registerFontkit(fontkit)
  const uniqueChars = new Set<string>([' '])
  for (const sample of textSamples) {
    for (const ch of sample) uniqueChars.add(ch)
  }
  const subsetBytes = await subsetFont(fontBytes, Array.from(uniqueChars).join(''), {
    targetFormat: 'truetype',
  })
  return doc.embedFont(subsetBytes, { subset: false, features: PDF_SAFE_FONT_FEATURES })
}

export type LosslessMergeTier = 1 | 2 | 3

export interface FooterBandRenderer {
  (
    page: PDFPage,
    font: PDFFont,
    height: number,
    lines: string[],
    options: { title: string; pageNumber: number; totalPages: number; pageWidth: number },
  ): void
}

export interface PdfMergeEngineOptions {
  bins?: Partial<PdfToolBins>
  /** When true, avoid writing any temporary files and stay purely in-memory via pdf-lib. */
  inMemoryOnly?: boolean
  /** Optional test hooks to simulate tier failures or inspect tier selection. */
  disableTiers?: ReadonlyArray<LosslessMergeTier>
  onTierUsed?: (event: { filename: string; invoiceIndex: number; tier: LosslessMergeTier; fallbackReasons: string[] }) => void
}

function mergeBins(overrides?: Partial<PdfToolBins>): PdfToolBins {
  return { ...resolvePdfToolBins(), ...overrides }
}

/**
 * Collect in-use object byte offsets from classic xref tables.
 * Used exclusively by Tier 2 (pdf-lib) and the text overlay worker to adapt
 * comment lines lacking a trailing newline (e.g. `%%ULC:1.01.01 5 0 obj`)
 * without ever touching stream payloads or changing file byte length.
 */
function collectXrefInUseOffsets(data: Buffer): number[] {
  const latin1 = data.toString('latin1')
  const offsets = new Set<number>()
  const xrefRegex = /\bxref\s*\r?\n/gu
  let match: RegExpExecArray | null
  while ((match = xrefRegex.exec(latin1)) !== null) {
    let cursor = match.index + match[0].length
    while (cursor < latin1.length) {
      const lineEnd = latin1.indexOf('\n', cursor)
      const end = lineEnd < 0 ? latin1.length : lineEnd
      const headerLine = latin1.slice(cursor, end).trim()
      if (!headerLine || headerLine.startsWith('trailer')) break
      const subsection = headerLine.match(/^(\d+)\s+(\d+)$/u)
      if (!subsection) break
      const count = Number.parseInt(subsection[2]!, 10)
      cursor = lineEnd < 0 ? latin1.length : lineEnd + 1
      for (let index = 0; index < count && cursor < latin1.length; index += 1) {
        const entryEnd = latin1.indexOf('\n', cursor)
        const entryLine = latin1.slice(cursor, entryEnd < 0 ? latin1.length : entryEnd).trim()
        const entry = entryLine.match(/^(\d{10})\s+(\d{5})\s+([nf])$/u)
        if (entry && entry[3] === 'n') {
          const offset = Number.parseInt(entry[1]!, 10)
          if (offset > 0 && offset < data.length) offsets.add(offset)
        }
        cursor = entryEnd < 0 ? latin1.length : entryEnd + 1
      }
    }
  }
  return [...offsets].sort((a, b) => a - b)
}

/**
 * Pure in-memory lexical boundary adapter for pdf-lib's sequential parser.
 * Never mutates the caller's Buffer; preserves byte length so xref offsets stay exact.
 */
export function adaptPdfLexicalBoundariesForPdfLib(data: Buffer): Buffer {
  const offsets = collectXrefInUseOffsets(data)
  if (offsets.length === 0) return data

  let copy: Buffer | null = null
  for (const offset of offsets) {
    if (offset <= 0 || offset >= data.length) continue
    const prevByte = data[offset - 1]!
    if (prevByte !== 0x20 && prevByte !== 0x09) continue
    // Verify this offset actually starts an indirect object header "<num> <gen> obj"
    const snippet = data.subarray(offset, Math.min(data.length, offset + 24)).toString('latin1')
    if (!/^\d+\s+\d+\s+obj\b/u.test(snippet)) continue
    // Scan backward to the start of this line to see if it began with a PDF comment '%'
    let lineStart = offset - 1
    while (lineStart > 0 && data[lineStart - 1] !== 0x0a && data[lineStart - 1] !== 0x0d) {
      lineStart -= 1
    }
    let hasComment = false
    for (let pos = lineStart; pos < offset - 1; pos += 1) {
      if (data[pos] === 0x25) {
        hasComment = true
        break
      }
    }
    if (hasComment) {
      if (!copy) copy = Buffer.from(data)
      copy[offset - 1] = 0x0a
    }
  }
  return copy ?? data
}

/**
 * Multi-engine read-only PDF page counter:
 * Tier 1: qpdf --password="" --show-npages
 * Tier 2: Poppler pdfinfo
 * Tier 3: pdf-lib (with lexical boundary adaptation)
 */
export async function countPdfPagesLossless(
  data: Buffer,
  filename: string,
  options: { bins?: Partial<PdfToolBins>; inMemoryOnly?: boolean } = {},
): Promise<number> {
  if (!options.inMemoryOnly) {
    const bins = mergeBins(options.bins)
    const dir = await mkdtemp(join(tmpdir(), 'expenses-pdf-count-'))
    try {
      const filePath = join(dir, 'source.pdf')
      await writeFile(filePath, data, { mode: 0o400 })

      // Tier 1: qpdf
      try {
        const { stdout } = await runPdfSubprocess(
          bins.qpdfBin,
          ['--password=', '--show-npages', filePath],
          { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
        )
        const count = Number.parseInt(stdout.toString('utf8').trim(), 10)
        if (Number.isInteger(count) && count > 0) return count
      } catch (error) {
        if (isPasswordLockedError(error)) {
          throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${filename}`)
        }
      }

      // Tier 2: pdfinfo
      try {
        const { stdout } = await runPdfSubprocess(bins.pdfinfoBin, [filePath])
        const match = stdout.toString('utf8').match(/^Pages:\s+(\d+)/m)
        if (match) {
          const count = Number.parseInt(match[1]!, 10)
          if (Number.isInteger(count) && count > 0) return count
        }
      } catch (error) {
        if (isPasswordLockedError(error)) {
          throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${filename}`)
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  // Tier 3: pdf-lib
  try {
    const doc = await PDFDocument.load(adaptPdfLexicalBoundariesForPdfLib(data))
    const count = doc.getPageCount()
    if (count > 0) return count
  } catch (error) {
    if (isPasswordLockedError(error)) {
      throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${filename}`)
    }
  }

  throw new HttpError(400, `文件不是有效 PDF：${filename}`)
}

type NormalizedRotation = 0 | 90 | 180 | 270
type PdfBox = [number, number, number, number]

function normalizeRotation(raw: number): NormalizedRotation {
  const normalized = ((Math.round(raw) % 360) + 360) % 360
  if (normalized === 90 || normalized === 180 || normalized === 270) return normalized
  return 0
}

function normalizeBox(box: PdfBox): PdfBox {
  const x0 = Math.min(box[0], box[2])
  const y0 = Math.min(box[1], box[3])
  const x1 = Math.max(box[0], box[2])
  const y1 = Math.max(box[1], box[3])
  return [x0, y0, x1, y1]
}

function intersectBoxes(media: PdfBox, crop?: PdfBox): PdfBox {
  const m = normalizeBox(media)
  if (!crop) return m
  const c = normalizeBox(crop)
  const x0 = Math.max(m[0], c[0])
  const y0 = Math.max(m[1], c[1])
  const x1 = Math.min(m[2], c[2])
  const y1 = Math.min(m[3], c[3])
  if (x1 > x0 && y1 > y0) return [x0, y0, x1, y1]
  return m
}

type PdfCtm = [number, number, number, number, number, number]

function fmtPdfNum(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-9) return '0'
  return Number(value.toFixed(6)).toString()
}

function transformBoxByCtm(box: PdfBox, ctm: PdfCtm): PdfBox {
  const [a, b, c, d, e, f] = ctm
  const corners: Array<[number, number]> = [
    [box[0], box[1]],
    [box[0], box[3]],
    [box[2], box[1]],
    [box[2], box[3]],
  ]
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const [x, y] of corners) {
    const tx = a * x + c * y + e
    const ty = b * x + d * y + f
    if (tx < minX) minX = tx
    if (ty < minY) minY = ty
    if (tx > maxX) maxX = tx
    if (ty > maxY) maxY = ty
  }
  return [minX, minY, maxX, maxY]
}

interface NormalizedA4PageGeometry {
  visibleBox: PdfBox
  targetBox: PdfBox
  rotate: NormalizedRotation
  userUnit: number
  pageWidthPt: number
  pageHeightPt: number
  bodyHeightPt: number
  infoHeightPt: number
  scale: number
  drawXPt: number
  drawYPt: number
  drawWidthPt: number
  drawHeightPt: number
  bodyRectPt: { x: number; y: number; width: number; height: number }
  contentCtm: PdfCtm
}

function computeNormalizedA4PageGeometry(
  mediaBox: PdfBox,
  cropBox: PdfBox | undefined,
  rawRotate: number,
  rawUserUnit: number,
  layoutForWidth: (pageWidth: number) => { height: number; lines: string[] },
): { geometry: NormalizedA4PageGeometry; lines: string[] } {
  const visibleBox = intersectBoxes(mediaBox, cropBox)
  const rotate = normalizeRotation(rawRotate)
  const userUnit = Number.isFinite(rawUserUnit) && rawUserUnit > 0 ? rawUserUnit : 1
  const boxW = visibleBox[2] - visibleBox[0]
  const boxH = visibleBox[3] - visibleBox[1]
  const swapped = rotate === 90 || rotate === 270
  const srcVisualWidthPt = (swapped ? boxH : boxW) * userUnit
  const srcVisualHeightPt = (swapped ? boxW : boxH) * userUnit

  const a4 = computeA4FitLayout(srcVisualWidthPt, srcVisualHeightPt, layoutForWidth)
  const [vx0, vy0, vx1, vy1] = visibleBox
  const s = a4.scale * userUnit

  let contentCtm: PdfCtm
  if (rotate === 0) {
    contentCtm = [s, 0, 0, s, a4.drawXPt - s * vx0, a4.drawYPt - s * vy0]
  } else if (rotate === 90) {
    contentCtm = [0, -s, s, 0, a4.drawXPt - s * vy0, a4.drawYPt + s * vx1]
  } else if (rotate === 180) {
    contentCtm = [-s, 0, 0, -s, a4.drawXPt + s * vx1, a4.drawYPt + s * vy1]
  } else {
    contentCtm = [0, s, -s, 0, a4.drawXPt + s * vy1, a4.drawYPt - s * vx0]
  }

  return {
    geometry: {
      visibleBox,
      targetBox: [0, 0, a4.pageWidthPt, a4.pageHeightPt],
      rotate,
      userUnit,
      pageWidthPt: a4.pageWidthPt,
      pageHeightPt: a4.pageHeightPt,
      bodyHeightPt: a4.pageHeightPt - a4.infoHeightPt,
      infoHeightPt: a4.infoHeightPt,
      scale: a4.scale,
      drawXPt: a4.drawXPt,
      drawYPt: a4.drawYPt,
      drawWidthPt: a4.drawWidthPt,
      drawHeightPt: a4.drawHeightPt,
      bodyRectPt: a4.bodyRectPt,
      contentCtm,
    },
    lines: a4.lines,
  }
}

function buildContentTransformPrefix(geometry: NormalizedA4PageGeometry): string {
  const [a, b, c, d, e, f] = geometry.contentCtm
  const [vx0, vy0, vx1, vy1] = geometry.visibleBox
  return [
    'q',
    `${fmtPdfNum(geometry.drawXPt)} ${fmtPdfNum(geometry.drawYPt)} ${fmtPdfNum(geometry.drawWidthPt)} ${fmtPdfNum(geometry.drawHeightPt)} re W n`,
    `${fmtPdfNum(a)} ${fmtPdfNum(b)} ${fmtPdfNum(c)} ${fmtPdfNum(d)} ${fmtPdfNum(e)} ${fmtPdfNum(f)} cm`,
    `${fmtPdfNum(vx0)} ${fmtPdfNum(vy0)} ${fmtPdfNum(vx1 - vx0)} ${fmtPdfNum(vy1 - vy0)} re W n`,
  ].join(' ') + '\n'
}

interface QpdfJsonPageEntry {
  object: string
  contents?: string[]
}

interface QpdfJsonDocument {
  pages: QpdfJsonPageEntry[]
  qpdf: [
    { jsonversion: number; maxobjectid: number },
    Record<string, { value?: unknown; stream?: { dict?: Record<string, unknown> } }>,
  ]
}

const QPDF_REF_REGEX = /^\d+\s+\d+\s+R$/u

function isQpdfRef(value: unknown): value is string {
  return typeof value === 'string' && QPDF_REF_REGEX.test(value)
}

function resolveQpdfValue(
  objects: Record<string, { value?: unknown; stream?: { dict?: Record<string, unknown> } }>,
  value: unknown,
  depth = 0,
): unknown {
  if (depth > 10 || !isQpdfRef(value)) return value
  const entry = objects[`obj:${value}`]
  if (!entry) return value
  return resolveQpdfValue(objects, entry.value, depth + 1)
}

function resolveInheritedQpdfPageKey(
  objects: Record<string, { value?: unknown; stream?: { dict?: Record<string, unknown> } }>,
  pageDict: Record<string, unknown>,
  key: string,
): unknown {
  let current: Record<string, unknown> | undefined = pageDict
  const visited = new Set<string>()
  for (let depth = 0; depth < 32 && current; depth += 1) {
    if (key in current) {
      return resolveQpdfValue(objects, current[key])
    }
    const parentRef: unknown = current['/Parent']
    if (!isQpdfRef(parentRef) || visited.has(parentRef)) break
    visited.add(parentRef)
    const parentVal: unknown = objects[`obj:${parentRef}`]?.value
    current = parentVal && typeof parentVal === 'object' && !Array.isArray(parentVal)
      ? parentVal as Record<string, unknown>
      : undefined
  }
  return undefined
}

function parseQpdfBox(value: unknown): PdfBox | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined
  const nums = value.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN))
  if (nums.some((n) => Number.isNaN(n))) return undefined
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!]
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

interface BuildSegmentContext {
  sourceData: Buffer
  annotationFontBytes: Buffer
  invoiceIndex: number
  filename: string
  kind: 'invoice' | 'attachment'
  title: string
  startPageNumber: number
  totalPages: number
  baselines: SourcePageBaseline[]
  layoutForWidth: (pageWidth: number) => { height: number; lines: string[] }
  drawFooterBand: FooterBandRenderer
  bins: PdfToolBins
}

interface BuiltSegment {
  segmentBytes: Buffer
  expectedPages: ExpectedMergedPage[]
}

/**
 * Tier 1: qpdf native xref A4 normalization (proportional maximize & center via CTM + /Annots /Rect sync)
 * + standard A4 footer overlay. Leaves original content stream bytes untouched (zero re-encoding).
 */
async function buildSegmentWithQpdf(ctx: BuildSegmentContext): Promise<BuiltSegment> {
  const dir = await mkdtemp(join(tmpdir(), 'expenses-qpdf-seg-'))
  try {
    const sourcePath = join(dir, 'source.pdf')
    const unpackedPath = join(dir, 'unpacked.pdf')
    await writeFile(sourcePath, ctx.sourceData, { mode: 0o400 })

    // Unpack /ObjStm compressed object streams into standard indirect objects before --json
    // and --update-from-json, because qpdf 11.9.x silently skips box updates inside /ObjStm.
    await runPdfSubprocess(
      ctx.bins.qpdfBin,
      ['--password=', '--decrypt', '--object-streams=disable', sourcePath, unpackedPath],
      { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
    )

    const { stdout: jsonBuf } = await runPdfSubprocess(
      ctx.bins.qpdfBin,
      ['--password=', '--json', '--json-stream-data=none', unpackedPath],
      { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
    )
    const qpdfJson = JSON.parse(jsonBuf.toString('utf8')) as QpdfJsonDocument
    if (!Array.isArray(qpdfJson.pages) || qpdfJson.pages.length === 0) {
      throw new Error('qpdf JSON returned 0 pages')
    }

    const objects = qpdfJson.qpdf[1]
    let nextObjId = (qpdfJson.qpdf[0]?.maxobjectid ?? 0) + 1
    const patchObjects: Record<string, unknown> = {}

    const footerDoc = await PDFDocument.create()
    const expectedPages: ExpectedMergedPage[] = []
    const qpdfPagePlans: Array<{
      geometry: NormalizedA4PageGeometry
      lines: string[]
      mergedPageNumber: number
    }> = []

    for (let pageIdx = 0; pageIdx < qpdfJson.pages.length; pageIdx += 1) {
      const pageEntry = qpdfJson.pages[pageIdx]!
      const pageKey = `obj:${pageEntry.object}`
      const rawPageVal = objects[pageKey]?.value
      if (!rawPageVal || typeof rawPageVal !== 'object' || Array.isArray(rawPageVal)) {
        throw new Error(`Missing page dictionary for ${pageKey}`)
      }
      const pageVal = cloneJson(rawPageVal as Record<string, unknown>)

      const mediaBox = parseQpdfBox(resolveInheritedQpdfPageKey(objects, pageVal, '/MediaBox')) ?? [0, 0, 595.28, 841.89]
      const cropBox = parseQpdfBox(resolveInheritedQpdfPageKey(objects, pageVal, '/CropBox'))
      const rawRotateVal = resolveInheritedQpdfPageKey(objects, pageVal, '/Rotate')
      const rawRotate = typeof rawRotateVal === 'number' ? rawRotateVal : 0
      const rawUserUnitVal = resolveQpdfValue(objects, pageVal['/UserUnit'])
      const rawUserUnit = typeof rawUserUnitVal === 'number' ? rawUserUnitVal : 1

      const { geometry, lines } = computeNormalizedA4PageGeometry(
        mediaBox,
        cropBox,
        rawRotate,
        rawUserUnit,
        ctx.layoutForWidth,
      )

      // Normalize page boxes to standard A4 with upright orientation and unit scale
      pageVal['/MediaBox'] = geometry.targetBox
      pageVal['/CropBox'] = geometry.targetBox
      pageVal['/Rotate'] = 0
      delete pageVal['/UserUnit']
      for (const optBoxKey of ['/TrimBox', '/BleedBox', '/ArtBox']) {
        if (optBoxKey in pageVal) {
          pageVal[optBoxKey] = geometry.targetBox
        }
      }

      // Wrap original content streams with proportional A4 CTM + clip without touching original stream bytes
      const existingContents = Array.isArray(pageEntry.contents) ? pageEntry.contents : []
      if (existingContents.length > 0) {
        const preRef = `${nextObjId++} 0 R`
        const postRef = `${nextObjId++} 0 R`
        const prefixCmd = buildContentTransformPrefix(geometry)
        patchObjects[`obj:${preRef}`] = {
          stream: { data: Buffer.from(prefixCmd, 'ascii').toString('base64'), dict: {} },
        }
        patchObjects[`obj:${postRef}`] = {
          stream: { data: Buffer.from('\nQ\n', 'ascii').toString('base64'), dict: {} },
        }
        pageVal['/Contents'] = [preRef, ...existingContents, postRef]
      }

      // Sync /Annots /Rect to the A4 CTM and ensure visible /Annots (e.g. red electronic invoice seals) have Print bit (4)
      const resolvedAnnots = resolveQpdfValue(objects, pageVal['/Annots'])
      if (Array.isArray(resolvedAnnots)) {
        let mutatedInline = false
        for (let annotIdx = 0; annotIdx < resolvedAnnots.length; annotIdx += 1) {
          const item = resolvedAnnots[annotIdx]
          const updateAnnotDict = (annotDict: Record<string, unknown>): boolean => {
            const flags = typeof annotDict['/F'] === 'number' ? annotDict['/F'] : 0
            const visible = (flags & (1 | 2 | 32)) === 0
            if (visible && geometry.rotate !== 0) {
              throw new Error('Rotated page with visible annotations requires Tier 3 vector distillation')
            }
            let changed = false
            if (visible && (flags & 4) === 0) {
              annotDict['/F'] = flags | 4
              changed = true
            }
            const rectBox = parseQpdfBox(resolveQpdfValue(objects, annotDict['/Rect']))
            if (rectBox) {
              annotDict['/Rect'] = transformBoxByCtm(rectBox, geometry.contentCtm)
              changed = true
            }
            return changed
          }

          if (isQpdfRef(item)) {
            const annotKey = `obj:${item}`
            const existingAnnot = (patchObjects[annotKey] as { value?: Record<string, unknown> } | undefined)?.value
              ?? objects[annotKey]?.value
            if (existingAnnot && typeof existingAnnot === 'object' && !Array.isArray(existingAnnot)) {
              const annotDict = cloneJson(existingAnnot as Record<string, unknown>)
              if (updateAnnotDict(annotDict)) {
                patchObjects[annotKey] = { value: annotDict }
              }
            }
          } else if (item && typeof item === 'object' && !Array.isArray(item)) {
            const annotDict = item as Record<string, unknown>
            if (updateAnnotDict(annotDict)) {
              mutatedInline = true
            }
          }
        }
        if (mutatedInline) {
          pageVal['/Annots'] = resolvedAnnots
        }
      }

      patchObjects[pageKey] = { value: pageVal }

      const mergedPageNumber = ctx.startPageNumber + pageIdx
      qpdfPagePlans.push({ geometry, lines, mergedPageNumber })

      const baseline = ctx.baselines[pageIdx]
      if (!baseline) {
        throw new Error(`Missing baseline for page ${pageIdx + 1}`)
      }
      expectedPages.push({
        mergedPageNumber,
        totalPages: ctx.totalPages,
        invoiceIndex: ctx.invoiceIndex,
        filename: ctx.filename,
        kind: ctx.kind,
        sourceMediaType: 'application/pdf',
        sourcePageIndex: pageIdx,
        sourcePageCount: qpdfJson.pages.length,
        visualWidthPt: geometry.pageWidthPt,
        bodyHeightPt: geometry.bodyHeightPt,
        infoHeightPt: geometry.infoHeightPt,
        bodyRectPt: geometry.bodyRectPt,
        contentScale: geometry.scale,
        baseline,
      })
    }

    const footerFont = await embedSubsettedAnnotationFont(footerDoc, ctx.annotationFontBytes, [
      ctx.title,
      ' · 第 / 页0123456789',
      ...qpdfPagePlans.flatMap((plan) => plan.lines),
    ])
    for (const plan of qpdfPagePlans) {
      const footerPage = footerDoc.addPage([
        plan.geometry.pageWidthPt,
        plan.geometry.pageHeightPt,
      ])
      ctx.drawFooterBand(footerPage, footerFont, plan.geometry.infoHeightPt, plan.lines, {
        title: ctx.title,
        pageNumber: plan.mergedPageNumber,
        totalPages: ctx.totalPages,
        pageWidth: plan.geometry.pageWidthPt,
      })
    }

    const patchPath = join(dir, 'patch.json')
    const expandedPath = join(dir, 'expanded.pdf')
    const footerPath = join(dir, 'footer.pdf')
    const segmentPath = join(dir, 'segment.pdf')

    await writeFile(patchPath, JSON.stringify({ qpdf: [{ jsonversion: 2 }, patchObjects] }), { mode: 0o600 })
    await runPdfSubprocess(
      ctx.bins.qpdfBin,
      ['--password=', '--decrypt', `--update-from-json=${patchPath}`, unpackedPath, expandedPath],
      { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
    )

    await writeFile(footerPath, await footerDoc.save(), { mode: 0o600 })
    await runPdfSubprocess(
      ctx.bins.qpdfBin,
      [expandedPath, '--overlay', footerPath, '--', segmentPath],
      { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
    )

    return {
      segmentBytes: await readFile(segmentPath),
      expectedPages,
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function calibratePdfLibAnnotationsPrintFlag(doc: PDFDocument, mode: 'ensure-visible-print' | 'strict-poppler'): void {
  for (const page of doc.getPages()) {
    const annots = page.node.Annots()
    if (!annots) continue
    for (let i = 0; i < annots.size(); i += 1) {
      const annot = doc.context.lookup(annots.get(i))
      if (!(annot instanceof PDFDict)) continue
      const flags = annot.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() ?? 0
      const visible = (flags & (1 | 2 | 32)) === 0
      if (visible) {
        if ((flags & 4) === 0) annot.set(PDFName.of('F'), PDFNumber.of(flags | 4))
      } else if (mode === 'strict-poppler') {
        annot.set(PDFName.of('F'), PDFNumber.of(flags & ~4))
      }
    }
  }
}

function transformPdfLibPageAnnotations(page: PDFPage, geometry: NormalizedA4PageGeometry): void {
  const annots = page.node.Annots()
  if (!annots) return
  for (let i = 0; i < annots.size(); i += 1) {
    const annot = page.doc.context.lookup(annots.get(i))
    if (!(annot instanceof PDFDict)) continue
    const flags = annot.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() ?? 0
    const visible = (flags & (1 | 2 | 32)) === 0
    if (visible && geometry.rotate !== 0) {
      throw new Error('Rotated page with visible annotations requires Tier 3 vector distillation')
    }
    const rectArr = annot.lookupMaybe(PDFName.of('Rect'), PDFArray)
    if (rectArr && rectArr.size() === 4) {
      const nums: number[] = []
      for (let k = 0; k < 4; k += 1) {
        const entry = page.doc.context.lookup(rectArr.get(k))
        if (entry instanceof PDFNumber) nums.push(entry.asNumber())
      }
      if (nums.length === 4) {
        const transformed = transformBoxByCtm([nums[0]!, nums[1]!, nums[2]!, nums[3]!], geometry.contentCtm)
        annot.set(PDFName.of('Rect'), page.doc.context.obj(transformed))
      }
    }
  }
}

function readPdfLibUserUnit(page: PDFPage): number {
  const value = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber()
  return value && Number.isFinite(value) && value > 0 ? value : 1
}

function setPdfLibBox(page: PDFPage, name: string, box: PdfBox): void {
  page.node.set(
    PDFName.of(name),
    page.doc.context.obj([box[0], box[1], box[2], box[3]]),
  )
}

function wrapPdfLibPageContentsWithA4Transform(page: PDFPage, geometry: NormalizedA4PageGeometry): void {
  const existing = page.node.Contents()
  if (!existing) return
  const preStream = page.doc.context.flateStream(buildContentTransformPrefix(geometry))
  const postStream = page.doc.context.flateStream('\nQ\n')
  const preRef = page.doc.context.register(preStream)
  const postRef = page.doc.context.register(postStream)

  const contentsRefOrObj = page.node.get(PDFName.of('Contents'))
  const arr = PDFArray.withContext(page.doc.context)
  arr.push(preRef)
  if (existing instanceof PDFArray) {
    for (let i = 0; i < existing.size(); i += 1) {
      arr.push(existing.get(i))
    }
  } else if (contentsRefOrObj instanceof PDFRef) {
    arr.push(contentsRefOrObj)
  } else if (contentsRefOrObj) {
    arr.push(page.doc.context.register(contentsRefOrObj))
  }
  arr.push(postRef)
  page.node.set(PDFName.of('Contents'), arr)
}

/**
 * Tier 2: Pure TypeScript pdf-lib copyPages (no embedPage) + in-memory lexical
 * boundary adaptation + proportional A4 normalization via CTM & /Annots /Rect sync.
 * Preserves original PDFRawStream and /Annots intact.
 */
async function buildSegmentWithPdfLibCopyPages(ctx: BuildSegmentContext): Promise<BuiltSegment> {
  const adapted = adaptPdfLexicalBoundariesForPdfLib(ctx.sourceData)
  const sourcePdf = await PDFDocument.load(adapted)
  const pageCount = sourcePdf.getPageCount()
  if (pageCount === 0) throw new Error('pdf-lib loaded 0 pages')

  const segmentDoc = await PDFDocument.create()
  const copiedPages = await segmentDoc.copyPages(sourcePdf, sourcePdf.getPageIndices())
  const expectedPages: ExpectedMergedPage[] = []
  const copyPagePlans: Array<{
    page: PDFPage
    geometry: NormalizedA4PageGeometry
    lines: string[]
    mergedPageNumber: number
  }> = []

  for (let pageIdx = 0; pageIdx < copiedPages.length; pageIdx += 1) {
    const page = copiedPages[pageIdx]!
    segmentDoc.addPage(page)

    const rawMedia = page.getMediaBox()
    const mediaBox: PdfBox = [rawMedia.x, rawMedia.y, rawMedia.x + rawMedia.width, rawMedia.y + rawMedia.height]
    const rawCrop = page.node.CropBox() ? page.getCropBox() : undefined
    const cropBox: PdfBox | undefined = rawCrop
      ? [rawCrop.x, rawCrop.y, rawCrop.x + rawCrop.width, rawCrop.y + rawCrop.height]
      : undefined
    const rawRotate = page.getRotation().angle
    const rawUserUnit = readPdfLibUserUnit(page)

    const { geometry, lines } = computeNormalizedA4PageGeometry(
      mediaBox,
      cropBox,
      rawRotate,
      rawUserUnit,
      ctx.layoutForWidth,
    )

    transformPdfLibPageAnnotations(page, geometry)
    wrapPdfLibPageContentsWithA4Transform(page, geometry)
    setPdfLibBox(page, 'MediaBox', geometry.targetBox)
    setPdfLibBox(page, 'CropBox', geometry.targetBox)
    page.node.set(PDFName.of('Rotate'), PDFNumber.of(0))
    page.node.delete(PDFName.of('UserUnit'))
    for (const optBoxKey of ['TrimBox', 'BleedBox', 'ArtBox']) {
      if (page.node.has(PDFName.of(optBoxKey))) {
        setPdfLibBox(page, optBoxKey, geometry.targetBox)
      }
    }

    const mergedPageNumber = ctx.startPageNumber + pageIdx
    copyPagePlans.push({ page, geometry, lines, mergedPageNumber })

    const baseline = ctx.baselines[pageIdx]
    if (!baseline) {
      throw new Error(`Missing baseline for page ${pageIdx + 1}`)
    }
    expectedPages.push({
      mergedPageNumber,
      totalPages: ctx.totalPages,
      invoiceIndex: ctx.invoiceIndex,
      filename: ctx.filename,
      kind: ctx.kind,
      sourceMediaType: 'application/pdf',
      sourcePageIndex: pageIdx,
      sourcePageCount: copiedPages.length,
      visualWidthPt: geometry.pageWidthPt,
      bodyHeightPt: geometry.bodyHeightPt,
      infoHeightPt: geometry.infoHeightPt,
      bodyRectPt: geometry.bodyRectPt,
      contentScale: geometry.scale,
      baseline,
    })
  }

  const footerFont = await embedSubsettedAnnotationFont(segmentDoc, ctx.annotationFontBytes, [
    ctx.title,
    ' · 第 / 页0123456789',
    ...copyPagePlans.flatMap((plan) => plan.lines),
  ])
  for (const plan of copyPagePlans) {
    plan.page.pushOperators(pushGraphicsState())
    ctx.drawFooterBand(plan.page, footerFont, plan.geometry.infoHeightPt, plan.lines, {
      title: ctx.title,
      pageNumber: plan.mergedPageNumber,
      totalPages: ctx.totalPages,
      pageWidth: plan.geometry.pageWidthPt,
    })
    plan.page.pushOperators(popGraphicsState())
  }

  calibratePdfLibAnnotationsPrintFlag(segmentDoc, 'ensure-visible-print')
  return {
    segmentBytes: Buffer.from(await segmentDoc.save({ updateFieldAppearances: false })),
    expectedPages,
  }
}

/**
 * Tier 3: Poppler pdftocairo -pdf -origpagesizes pure vector re-distillation
 * (with visible /Annots Print flag calibrated beforehand).
 * Zero bitmap rasterization: output stays pure vector graphics & selectable text.
 */
async function buildSegmentWithPopplerDistill(
  ctx: BuildSegmentContext,
  allowQpdfPostProcess: boolean,
): Promise<BuiltSegment> {
  const dir = await mkdtemp(join(tmpdir(), 'expenses-poppler-seg-'))
  try {
    const inputPath = join(dir, 'input.pdf')
    const distilledPath = join(dir, 'distilled.pdf')

    // Calibrate visible /Annots Print flags on an in-memory copy before pdftocairo
    // so electronic stamps with F=0 are printed into the vector stream.
    let preparedBytes = ctx.sourceData
    try {
      const adapted = adaptPdfLexicalBoundariesForPdfLib(ctx.sourceData)
      const doc = await PDFDocument.load(adapted)
      if (doc.getPages().some((page) => (page.node.Annots()?.size() ?? 0) > 0)) {
        calibratePdfLibAnnotationsPrintFlag(doc, 'strict-poppler')
        preparedBytes = Buffer.from(await doc.save({ updateFieldAppearances: false }))
      }
    } catch {
      // If pdf-lib cannot load the damaged/encrypted PDF, feed original read-only bytes directly to Poppler.
    }

    await writeFile(inputPath, preparedBytes, { mode: 0o400 })
    await runPdfSubprocess(
      ctx.bins.pdftocairoBin,
      ['-pdf', '-origpagesizes', inputPath, distilledPath],
      { timeoutMs: 30_000 },
    )
    const info = await stat(distilledPath)
    if (info.size <= 0 || info.size > MAX_DISTILLED_PDF_BYTES) {
      throw new Error(`pdftocairo output size out of bounds: ${info.size}`)
    }
    const distilledBytes = await readFile(distilledPath)
    const distilledCtx: BuildSegmentContext = { ...ctx, sourceData: distilledBytes }

    if (allowQpdfPostProcess) {
      try {
        return await buildSegmentWithQpdf(distilledCtx)
      } catch {
        // Fall through to pdf-lib copyPages on the clean distilled vector PDF.
      }
    }
    return await buildSegmentWithPdfLibCopyPages(distilledCtx)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface LosslessSegmentResult {
  segmentBytes: Buffer
  tier: LosslessMergeTier
  expectedPages: ExpectedMergedPage[]
}

/**
 * Three-tier heterogeneous lossless PDF segment builder with immediate per-source
 * fidelity verification and automatic per-source fallback (Tier 1 -> Tier 2 -> Tier 3).
 * Never modifies the original source file and never rasterizes PDFs to bitmaps.
 */
export async function buildLosslessPdfSegment(
  params: Omit<BuildSegmentContext, 'bins'>,
  options: PdfMergeEngineOptions = {},
): Promise<LosslessSegmentResult> {
  const bins = mergeBins(options.bins)
  const disabled = new Set(options.disableTiers ?? [])
  const ctx: BuildSegmentContext = { ...params, bins }
  if (options.inMemoryOnly) {
    try {
      const built = await buildSegmentWithPdfLibCopyPages(ctx)
      options.onTierUsed?.({
        filename: params.filename,
        invoiceIndex: params.invoiceIndex,
        tier: 2,
        fallbackReasons: ['in-memory-only'],
      })
      return {
        segmentBytes: built.segmentBytes,
        tier: 2,
        expectedPages: built.expectedPages,
      }
    } catch (error) {
      if (isPasswordLockedError(error)) {
        throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${params.filename}`)
      }
      throw new HttpError(422, formatFinalGateErrorMessage({
        pageNumber: params.startPageNumber,
        invoiceIndex: params.invoiceIndex,
        filename: params.filename,
        gate: 'gate1_structure',
        reason: `纯内存引擎处理失败：${extractErrorText(error).slice(0, 120)}`,
      }))
    }
  }
  const fallbackReasons: string[] = []
  let lastFailure: FidelityFailure | null = null

  const tiers: Array<{ tier: LosslessMergeTier; run: () => Promise<BuiltSegment> }> = [
    { tier: 1, run: () => buildSegmentWithQpdf(ctx) },
    { tier: 2, run: () => buildSegmentWithPdfLibCopyPages(ctx) },
    { tier: 3, run: () => buildSegmentWithPopplerDistill(ctx, !disabled.has(1)) },
  ]

  for (const { tier, run } of tiers) {
    if (disabled.has(tier)) {
      fallbackReasons.push(`tier${tier}:disabled`)
      continue
    }
    try {
      const built = await run()
      const check = await verifySegmentFidelity(built.segmentBytes, built.expectedPages, { bins })
      if (check.ok) {
        if (tier > 1) {
          console.warn('[expenses:pdf-merge] fallback tier succeeded', {
            invoiceIndex: params.invoiceIndex + 1,
            tier,
            fallbackReasons,
          })
        }
        options.onTierUsed?.({
          filename: params.filename,
          invoiceIndex: params.invoiceIndex,
          tier,
          fallbackReasons,
        })
        return {
          segmentBytes: built.segmentBytes,
          tier,
          expectedPages: built.expectedPages,
        }
      }
      lastFailure = check.failure
      fallbackReasons.push(`tier${tier}:${check.failure.gate}`)
    } catch (error) {
      if (isPasswordLockedError(error)) {
        throw new HttpError(400, `PDF 文件已设置打开密码，无法读取：${params.filename}`)
      }
      fallbackReasons.push(`tier${tier}:error`)
      lastFailure = {
        pageNumber: params.startPageNumber,
        invoiceIndex: params.invoiceIndex,
        filename: params.filename,
        gate: 'gate1_structure',
        reason: `引擎异常：${extractErrorText(error).slice(0, 120)}`,
      }
    }
  }

  throw new HttpError(422, formatFinalGateErrorMessage(lastFailure ?? {
    pageNumber: params.startPageNumber,
    invoiceIndex: params.invoiceIndex,
    filename: params.filename,
    gate: 'gate1_structure',
    reason: '三级无损引擎均未能生成有效页面',
  }))
}

/**
 * Lossless assembly of all PDF and image segments into one final PDF document.
 * Prefers qpdf --empty --pages (C++ native); falls back to pdf-lib copyPages.
 */
export async function assemblePdfSegmentsLossless(
  segments: Buffer[],
  options: PdfMergeEngineOptions = {},
): Promise<Buffer> {
  if (segments.length === 0) {
    return Buffer.from(await (await PDFDocument.create()).save())
  }
  if (segments.length === 1) {
    return segments[0]!
  }

  const bins = mergeBins(options.bins)
  const disabled = new Set(options.disableTiers ?? [])
  if (!options.inMemoryOnly && !disabled.has(1)) {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-qpdf-asm-'))
    try {
      const paths: string[] = []
      for (let i = 0; i < segments.length; i += 1) {
        const segPath = join(dir, `seg-${String(i).padStart(4, '0')}.pdf`)
        await writeFile(segPath, segments[i]!, { mode: 0o600 })
        paths.push(segPath)
      }
      const outPath = join(dir, 'merged.pdf')
      await runPdfSubprocess(
        bins.qpdfBin,
        ['--empty', '--pages', ...paths, '--', outPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      return await readFile(outPath)
    } catch {
      // Fall back to pdf-lib copyPages assembly when qpdf is unavailable.
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const output = await PDFDocument.create()
  for (const segment of segments) {
    const doc = await PDFDocument.load(segment)
    const copied = await output.copyPages(doc, doc.getPageIndices())
    for (const page of copied) output.addPage(page)
  }
  return Buffer.from(await output.save({ updateFieldAppearances: false }))
}

/**
 * Fallback normalizer for legacy archived merged PDFs when original source invoices are
 * unavailable: proportionally maximizes and centers every page onto standard A4 without
 * overlaying a duplicate footer band (preserving vectors and /Annots losslessly).
 */
export async function normalizeLegacyPdfBufferToA4(
  data: Buffer,
  options: PdfMergeEngineOptions = {},
): Promise<Buffer> {
  const zeroFooterLayout = () => ({ height: 0, lines: [] as string[] })
  const bins = mergeBins(options.bins)
  const disabled = new Set(options.disableTiers ?? [])

  if (!options.inMemoryOnly && !disabled.has(1)) {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-qpdf-legacy-a4-'))
    try {
      const sourcePath = join(dir, 'source.pdf')
      const unpackedPath = join(dir, 'unpacked.pdf')
      const patchPath = join(dir, 'patch.json')
      const outPath = join(dir, 'normalized.pdf')
      await writeFile(sourcePath, data, { mode: 0o400 })
      await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--decrypt', '--object-streams=disable', sourcePath, unpackedPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      const { stdout: jsonBuf } = await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--json', '--json-stream-data=none', unpackedPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      const qpdfJson = JSON.parse(jsonBuf.toString('utf8')) as QpdfJsonDocument
      if (!Array.isArray(qpdfJson.pages) || qpdfJson.pages.length === 0) {
        throw new Error('qpdf JSON returned 0 pages')
      }

      const objects = qpdfJson.qpdf[1]
      let nextObjId = (qpdfJson.qpdf[0]?.maxobjectid ?? 0) + 1
      const patchObjects: Record<string, unknown> = {}

      for (const pageEntry of qpdfJson.pages) {
        const pageKey = `obj:${pageEntry.object}`
        const rawPageVal = objects[pageKey]?.value
        if (!rawPageVal || typeof rawPageVal !== 'object' || Array.isArray(rawPageVal)) {
          throw new Error(`Missing page dictionary for ${pageKey}`)
        }
        const pageVal = cloneJson(rawPageVal as Record<string, unknown>)
        const mediaBox = parseQpdfBox(resolveInheritedQpdfPageKey(objects, pageVal, '/MediaBox')) ?? [0, 0, A4_PORTRAIT_PT.width, A4_PORTRAIT_PT.height]
        const cropBox = parseQpdfBox(resolveInheritedQpdfPageKey(objects, pageVal, '/CropBox'))
        const rawRotateVal = resolveInheritedQpdfPageKey(objects, pageVal, '/Rotate')
        const rawRotate = typeof rawRotateVal === 'number' ? rawRotateVal : 0
        const rawUserUnitVal = resolveQpdfValue(objects, pageVal['/UserUnit'])
        const rawUserUnit = typeof rawUserUnitVal === 'number' ? rawUserUnitVal : 1

        const { geometry } = computeNormalizedA4PageGeometry(mediaBox, cropBox, rawRotate, rawUserUnit, zeroFooterLayout)
        pageVal['/MediaBox'] = geometry.targetBox
        pageVal['/CropBox'] = geometry.targetBox
        pageVal['/Rotate'] = 0
        delete pageVal['/UserUnit']
        for (const optBoxKey of ['/TrimBox', '/BleedBox', '/ArtBox']) {
          if (optBoxKey in pageVal) pageVal[optBoxKey] = geometry.targetBox
        }

        const existingContents = Array.isArray(pageEntry.contents) ? pageEntry.contents : []
        if (existingContents.length > 0) {
          const preRef = `${nextObjId++} 0 R`
          const postRef = `${nextObjId++} 0 R`
          patchObjects[`obj:${preRef}`] = {
            stream: { data: Buffer.from(buildContentTransformPrefix(geometry), 'ascii').toString('base64'), dict: {} },
          }
          patchObjects[`obj:${postRef}`] = {
            stream: { data: Buffer.from('\nQ\n', 'ascii').toString('base64'), dict: {} },
          }
          pageVal['/Contents'] = [preRef, ...existingContents, postRef]
        }

        const resolvedAnnots = resolveQpdfValue(objects, pageVal['/Annots'])
        if (Array.isArray(resolvedAnnots)) {
          let mutatedInline = false
          for (const item of resolvedAnnots) {
            const updateAnnot = (annotDict: Record<string, unknown>): boolean => {
              const flags = typeof annotDict['/F'] === 'number' ? annotDict['/F'] : 0
              const visible = (flags & (1 | 2 | 32)) === 0
              let changed = false
              if (visible && (flags & 4) === 0) {
                annotDict['/F'] = flags | 4
                changed = true
              }
              const rectBox = parseQpdfBox(resolveQpdfValue(objects, annotDict['/Rect']))
              if (rectBox) {
                annotDict['/Rect'] = transformBoxByCtm(rectBox, geometry.contentCtm)
                changed = true
              }
              return changed
            }
            if (isQpdfRef(item)) {
              const annotKey = `obj:${item}`
              const existingAnnot = (patchObjects[annotKey] as { value?: Record<string, unknown> } | undefined)?.value
                ?? objects[annotKey]?.value
              if (existingAnnot && typeof existingAnnot === 'object' && !Array.isArray(existingAnnot)) {
                const annotDict = cloneJson(existingAnnot as Record<string, unknown>)
                if (updateAnnot(annotDict)) patchObjects[annotKey] = { value: annotDict }
              }
            } else if (item && typeof item === 'object' && !Array.isArray(item)) {
              if (updateAnnot(item as Record<string, unknown>)) mutatedInline = true
            }
          }
          if (mutatedInline) pageVal['/Annots'] = resolvedAnnots
        }
        patchObjects[pageKey] = { value: pageVal }
      }

      await writeFile(patchPath, JSON.stringify({ qpdf: [{ jsonversion: 2 }, patchObjects] }), { mode: 0o600 })
      await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--decrypt', `--update-from-json=${patchPath}`, unpackedPath, outPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      return await readFile(outPath)
    } catch {
      // Fall back to pure in-memory pdf-lib normalization below.
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const adapted = adaptPdfLexicalBoundariesForPdfLib(data)
  const sourcePdf = await PDFDocument.load(adapted, { ignoreEncryption: true })
  const output = await PDFDocument.create()
  const copiedPages = await output.copyPages(sourcePdf, sourcePdf.getPageIndices())
  for (const page of copiedPages) {
    output.addPage(page)
    const rawMedia = page.getMediaBox()
    const mediaBox: PdfBox = [rawMedia.x, rawMedia.y, rawMedia.x + rawMedia.width, rawMedia.y + rawMedia.height]
    const rawCrop = page.node.CropBox() ? page.getCropBox() : undefined
    const cropBox: PdfBox | undefined = rawCrop
      ? [rawCrop.x, rawCrop.y, rawCrop.x + rawCrop.width, rawCrop.y + rawCrop.height]
      : undefined
    const rawRotate = page.getRotation().angle
    const rawUserUnit = readPdfLibUserUnit(page)
    const { geometry } = computeNormalizedA4PageGeometry(mediaBox, cropBox, rawRotate, rawUserUnit, zeroFooterLayout)
    transformPdfLibPageAnnotations(page, geometry)
    wrapPdfLibPageContentsWithA4Transform(page, geometry)
    setPdfLibBox(page, 'MediaBox', geometry.targetBox)
    setPdfLibBox(page, 'CropBox', geometry.targetBox)
    page.node.set(PDFName.of('Rotate'), PDFNumber.of(0))
    page.node.delete(PDFName.of('UserUnit'))
    for (const optBoxKey of ['TrimBox', 'BleedBox', 'ArtBox']) {
      if (page.node.has(PDFName.of(optBoxKey))) setPdfLibBox(page, optBoxKey, geometry.targetBox)
    }
  }
  calibratePdfLibAnnotationsPrintFlag(output, 'ensure-visible-print')
  return Buffer.from(await output.save({ updateFieldAppearances: false }))
}

/**
 * Stamp PDF ViewerPreferences (/PrintScaling /AppDefault + /PickTrayByPDFSize true)
 * losslessly onto the root catalog so PDF viewers & print drivers default to fitting
 * printable areas and selecting paper matching each page's standard A4 dimensions.
 */
export async function applyPrintViewerPreferences(
  data: Buffer,
  options: { inMemoryOnly?: boolean; bins?: Partial<PdfToolBins> } = {},
): Promise<Buffer> {
  if (!data || data.byteLength === 0) return data
  const bins = mergeBins(options.bins)
  if (!options.inMemoryOnly) {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-qpdf-vpref-'))
    try {
      const srcPath = join(dir, 'in.pdf')
      const unpackedPath = join(dir, 'unpacked.pdf')
      const patchPath = join(dir, 'patch.json')
      const outPath = join(dir, 'out.pdf')
      await writeFile(srcPath, data, { mode: 0o400 })
      await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--decrypt', '--object-streams=disable', srcPath, unpackedPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      const { stdout: jsonBuf } = await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--json', '--json-stream-data=none', unpackedPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      const qpdfJson = JSON.parse(jsonBuf.toString('utf8')) as QpdfJsonDocument
      const objects = qpdfJson.qpdf[1]
      const trailer = objects['trailer']?.value as Record<string, unknown> | undefined
      const rootRef = trailer?.['/Root']
      if (!isQpdfRef(rootRef)) return data
      const rootKey = `obj:${rootRef}`
      const rawRoot = objects[rootKey]?.value
      if (!rawRoot || typeof rawRoot !== 'object' || Array.isArray(rawRoot)) return data
      const rootDict = cloneJson(rawRoot as Record<string, unknown>)
      const existingPrefs = resolveQpdfValue(objects, rootDict['/ViewerPreferences'])
      const prefsDict = existingPrefs && typeof existingPrefs === 'object' && !Array.isArray(existingPrefs)
        ? cloneJson(existingPrefs as Record<string, unknown>)
        : {}
      prefsDict['/PrintScaling'] = '/AppDefault'
      prefsDict['/PickTrayByPDFSize'] = true
      rootDict['/ViewerPreferences'] = prefsDict
      await writeFile(
        patchPath,
        JSON.stringify({ qpdf: [{ jsonversion: 2 }, { [rootKey]: { value: rootDict } }] }),
        { mode: 0o600 },
      )
      await runPdfSubprocess(
        bins.qpdfBin,
        ['--password=', '--decrypt', `--update-from-json=${patchPath}`, unpackedPath, outPath],
        { allowedExitCodes: QPDF_SUCCESS_EXIT_CODES },
      )
      return await readFile(outPath)
    } catch {
      return data
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  try {
    const doc = await PDFDocument.load(adaptPdfLexicalBoundariesForPdfLib(data), { ignoreEncryption: true })
    const existing = doc.catalog.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict)
    const prefs = existing ?? doc.context.obj({})
    prefs.set(PDFName.of('PrintScaling'), PDFName.of('AppDefault'))
    prefs.set(PDFName.of('PickTrayByPDFSize'), PDFBool.True)
    doc.catalog.set(PDFName.of('ViewerPreferences'), prefs)
    return Buffer.from(await doc.save({ updateFieldAppearances: false }))
  } catch {
    return data
  }
}
