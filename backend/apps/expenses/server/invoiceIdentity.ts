import type { InvoiceLayoutEvidence } from './pdfLayoutText.js'

/** Retain legacy code:number identities; a labeled 20-digit digital number has its own namespace. */
export function extractInvoiceIdentity(text: string, layout?: InvoiceLayoutEvidence): string | null {
  if (layout?.conflictingInvoiceNumbers) return null
  const lines = text.normalize('NFKC').split(/\r?\n/u).map((line) => line.replace(/[ \t]/gu, ''))
  let ambiguous = false
  const candidatesFor = (label: RegExp, lengths: readonly number[]) => {
    const found = new Set<string>()
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!
      for (const match of line.matchAll(new RegExp(label.source, 'gu'))) {
        const tail = line.slice(match.index + match[0].length).replace(/^[:：_“”"'-]+/u, '')
        // A value must immediately follow its label, or occupy the next line by itself.
        const value = tail.match(/^(\d+)(?!\d)/u)?.[1]
          ?? (!tail ? lines[index + 1]?.match(/^[:：]?(\d+)$/u)?.[1] : undefined)
        if (/^\d+[^\p{L}\d]+\d+/u.test(tail)) ambiguous = true
        if (value && lengths.includes(value.length)) found.add(value)
      }
    }
    return found
  }
  const numbers = candidatesFor(/发票号码/u, [8, 20])
  const codes = candidatesFor(/发票代码/u, [10, 12])
  // Preserve the existing OCR-tolerant legacy code/number labels, without scanning unrelated digits.
  if (!codes.size) for (const value of candidatesFor(/发[^\d]{0,5}代[^\d:：_“”"']*/u, [10, 12])) codes.add(value)
  if (!numbers.size) for (const value of candidatesFor(/发[^\d]{0,5}号[^\d:：_“”"']*/u, [8])) numbers.add(value)
  if (layout?.invoiceNumber) numbers.add(layout.invoiceNumber)
  if (ambiguous || numbers.size !== 1 || codes.size > 1) return null
  const number = [...numbers][0]!
  const code = [...codes][0]
  if (code) return `${code}:${number}`
  return number.length === 20 && (!layout || layout.invoiceNumber === number) ? `digital:${number}` : null
}
