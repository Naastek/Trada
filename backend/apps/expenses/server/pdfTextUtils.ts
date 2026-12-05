import fontkit from '@pdf-lib/fontkit'
import { readFile } from 'node:fs/promises'
import { PDFDocument, type PDFFont } from 'pdf-lib'
import { HttpError } from './httpError.js'

export interface PdfFontBundle {
  fontBytes: Buffer
  measureFont: PDFFont
  hasGlyph: (codePoint: number) => boolean
}

/**
 * Disable OpenType GSUB/GPOS layout features when embedding TrueType subsets with pdf-lib.
 * pdf-lib's CustomFontEmbedder only writes /W widths and /ToUnicode entries for cmap glyphs,
 * so any glyph substituted by GSUB (e.g. NotoSansSC alternate digits in Latin/CJK runs)
 * falls back to PDF default /DW=1000, causing wide spaced digits and cell overflow.
 */
export const PDF_SAFE_FONT_FEATURES = {
  liga: false,
  clig: false,
  calt: false,
  dlig: false,
  rlig: false,
  ccmp: false,
  locl: false,
  palt: false,
  halt: false,
  kern: false,
} as const

const defaultFontCache = new Map<string, Promise<PdfFontBundle>>()

async function buildFontBundle(fontBytes: Buffer): Promise<PdfFontBundle> {
  const fkFont = fontkit.create(fontBytes)
  const probeDoc = await PDFDocument.create()
  probeDoc.registerFontkit(fontkit)
  const measureFont = await probeDoc.embedFont(fontBytes, { subset: false, features: PDF_SAFE_FONT_FEATURES })
  return {
    fontBytes,
    measureFont,
    hasGlyph: (codePoint: number) => {
      try {
        return fkFont.hasGlyphForCodePoint(codePoint)
      } catch {
        return false
      }
    },
  }
}

export async function loadPdfFontBundle(
  pdfFontPath: string,
  readPdfFile?: (path: string) => Promise<Buffer>,
): Promise<PdfFontBundle> {
  if (!readPdfFile || readPdfFile === readFile) {
    const cached = defaultFontCache.get(pdfFontPath)
    if (cached) return cached
    const pending = readFile(pdfFontPath)
      .then((fontBytes) => buildFontBundle(fontBytes))
      .catch(() => {
        defaultFontCache.delete(pdfFontPath)
        throw new HttpError(503, 'PDF 中文字体不可用，请检查 Expenses 字体资源。')
      })
    defaultFontCache.set(pdfFontPath, pending)
    return pending
  }

  try {
    const fontBytes = await readPdfFile(pdfFontPath)
    return await buildFontBundle(fontBytes)
  } catch {
    throw new HttpError(503, 'PDF 中文字体不可用，请检查 Expenses 字体资源。')
  }
}

const EMOJI_REPLACEMENTS: Array<[RegExp, string]> = [
  [/⚠️|⚠/gu, '[!]'],
  [/❗️|❗/gu, '[!]'],
  [/✅/gu, '[√]'],
  [/❌/gu, '[×]'],
  [/🔔/gu, '[提示]'],
  [/📎/gu, '[附件]'],
]

export function sanitizePdfText(raw: string, hasGlyph: (codePoint: number) => boolean): string {
  let text = String(raw ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/\t/gu, '  ')
    .replace(/\u200b|\u200c|\u200d|\u200e|\u200f|\ufeff|\ufe0e|\ufe0f/gu, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, '')

  for (const [pattern, replacement] of EMOJI_REPLACEMENTS) {
    text = text.replace(pattern, replacement)
  }

  let output = ''
  for (const ch of text) {
    if (ch === '\n') {
      output += '\n'
      continue
    }
    const cp = ch.codePointAt(0)
    if (cp === undefined) continue
    if (hasGlyph(cp)) {
      output += ch
    } else if (cp > 0x20 && cp <= 0x7e) {
      output += ch
    } else if (cp >= 0x2000) {
      // Drop unsupported emojis / symbols rather than crashing subset-font/pdf-lib.
      output += ' '
    }
  }
  return output
}

export function wrapPdfMultilineText(
  raw: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
  hasGlyph: (codePoint: number) => boolean,
): string[] {
  const safe = sanitizePdfText(raw, hasGlyph)
  const paragraphs = safe.split('\n')
  const lines: string[] = []
  const safeMaxWidth = Math.max(fontSize, maxWidth - 0.5)

  for (const paragraph of paragraphs) {
    const trimmedRight = paragraph.replace(/\s+$/gu, '')
    if (!trimmedRight) {
      lines.push('')
      continue
    }
    let current = ''
    for (const ch of trimmedRight) {
      const candidate = current + ch
      if (current && font.widthOfTextAtSize(candidate, fontSize) > safeMaxWidth) {
        lines.push(current)
        current = ch === ' ' ? '' : ch
      } else {
        current = candidate
      }
    }
    if (current) lines.push(current)
  }
  return lines.length ? lines : ['']
}

export function formatShanghaiDateTime(input: string | number | Date | undefined | null, includeTime = true): string {
  if (input === undefined || input === null || input === '') return '—'
  let date: Date
  if (input instanceof Date) {
    date = input
  } else if (typeof input === 'number' || /^\d+$/u.test(String(input).trim())) {
    const num = Number(input)
    if (!Number.isFinite(num) || num <= 0) return '—'
    date = new Date(num < 1e12 ? num * 1000 : num)
  } else {
    date = new Date(String(input))
  }
  if (Number.isNaN(date.getTime())) return String(input)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const ymd = `${get('year')}-${get('month')}-${get('day')}`
  if (!includeTime) return ymd
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${ymd} ${hour}:${get('minute')}`
}
