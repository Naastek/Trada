import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { normalizeInvoiceHanCharacters, normalizeInvoiceText } from './invoiceTextNormalizer.js'

const execFileAsync = promisify(execFile)
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_WORDS = 10_000

export interface InvoiceLayoutEvidence {
  totalText: string | null
  multipleTotals: boolean
  invoiceNumber: string | null
  conflictingInvoiceNumbers: boolean
}
interface Word { text: string; x: number; y: number; width: number; height: number }

function normalize(text: string) {
  return normalizeInvoiceText(text).replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '').trim()
}

/** Poppler TSV positions are page-local. This adapter deliberately accepts one page only. */
export function locateInvoiceFields(tsv: string): InvoiceLayoutEvidence {
  const words: Word[] = []
  for (const line of tsv.split('\n')) {
    const fields = line.split('\t')
    if (fields[0] !== '5' || fields[1] !== '1' || fields.length < 12) continue
    const [x, y, width, height] = fields.slice(6, 10).map(Number)
    if (![x, y, width, height].every((n) => Number.isFinite(n)) || width! <= 0 || height! <= 0) continue
    words.push({ text: normalize(fields.slice(11).join('\t')), x: x!, y: y!, width: width!, height: height! })
    if (words.length > MAX_WORDS) throw new Error('PDF layout word limit exceeded')
  }
  const rows: Array<{ center: number; height: number; words: Word[] }> = []
  for (const word of words.sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2) || a.x - b.x)) {
    const center = word.y + word.height / 2
    // Use the smaller font's height so a tall label cannot absorb a neighboring total/subtotal.
    const row = rows.at(-1)
    if (row && Math.abs(center - row.center) <= Math.min(row.height, word.height) * 0.55) row.words.push(word)
    else rows.push({ center, height: word.height, words: [word] })
  }
  const rowTexts = rows.map((row) => row.words.sort((a, b) => a.x - b.x).map((word) => word.text).join('').replace(/\s+/gu, ''))
  const totals = rowTexts.filter((text) => text.includes('价税合计'))
  const totalCount = rowTexts.reduce((count, text) => count + [...text.matchAll(/价税合计/gu)].length, 0)
  const numberRows = rows.map((row) => row.words.map((word, index) => {
    const previous = row.words[index - 1]
    const separator = previous && word.x - (previous.x + previous.width) > Math.min(previous.height, word.height) * 12 ? '|' : ''
    return separator + word.text
  }).join('').replace(/\s+/gu, ''))
  const numbers = [...new Set(numberRows.flatMap((text) => [...text.matchAll(/发票号码[:：]?([0-9]{20})(?![0-9])/gu)].map((match) => match[1]!)))]
  return {
    totalText: totals.length === 1 && totals[0]!.includes('大写') && totals[0]!.includes('小写') ? totals[0]! : null,
    multipleTotals: totalCount > 1,
    invoiceNumber: numbers.length === 1 ? numbers[0]! : null,
    conflictingInvoiceNumbers: numbers.length > 1 || rowTexts.some((text) => /发票号码[:：]?\d+[^\p{L}\d]+\d+/u.test(text)),
  }
}

/** Optional text-layer recovery, serialized by the existing Expenses extraction queue. No OCR model. */
export async function extractPdfLayoutText(data: Buffer): Promise<{ text: string; layout: InvoiceLayoutEvidence } | null> {
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'expenses-pdf-layout-'))
    const source = join(directory, 'source.pdf')
    await writeFile(source, data, { mode: 0o600 })
    const options = { timeout: 5_000, maxBuffer: MAX_TEXT_BYTES, encoding: 'utf8' as const }
    const { stdout } = await execFileAsync('pdftotext', ['-layout', '-enc', 'UTF-8', '-f', '1', '-l', '1', source, '-'], options)
    const text = normalizeInvoiceHanCharacters(stdout).replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '').trim()
    if (!text) return null
    const positions = await execFileAsync('pdftotext', ['-tsv', '-r', '72', '-enc', 'UTF-8', '-f', '1', '-l', '1', source, '-'], options)
    return { text, layout: locateInvoiceFields(positions.stdout) }
  } catch {
    // Missing Poppler, unsupported TSV, timeout, or output limits retain the established PDF/OCR path.
    return null
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}
