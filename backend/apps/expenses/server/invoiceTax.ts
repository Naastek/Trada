export type InvoiceType = '普通发票' | '增值税专用发票'

export interface InvoiceTaxRecognition {
  invoiceType: InvoiceType
  taxAmountCents: number | null
}

const MAX_INVOICE_AMOUNT_CENTS = 100_000_000 * 100

function normalizedInvoiceText(text: string) {
  return text.normalize('NFKC')
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '')
    .replace(/\s+/gu, ' ')
}

function decimalAmountCandidates(text: string) {
  return [...text.matchAll(/(?:[¥￥]\s*)?((?:\d[\d,，]*)?\.\d{1,2})/gu)]
    .map((match) => Number(match[1]!.replace(/[,，]/gu, '')))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS / 100)
    .map((value) => Math.round(value * 100))
}

function currencyAmountCandidates(text: string) {
  return [...text.matchAll(/[¥￥]\s*((?:\d[\d,，]*)?\.\d{1,2})|((?:\d[\d,，]*)?\.\d{1,2})\s*[¥￥]/gu)]
    .map((match) => Number((match[1] ?? match[2])!.replace(/[,，]/gu, '')))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS / 100)
    .map((value) => Math.round(value * 100))
}

function uniqueTaxFromTotalParts(candidates: number[], totalAmountCents: number) {
  const taxCandidates = new Set<number>()
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const left = candidates[leftIndex]!
      const right = candidates[rightIndex]!
      if (left + right !== totalAmountCents) continue
      taxCandidates.add(Math.min(left, right))
    }
  }
  return taxCandidates.size === 1 ? [...taxCandidates][0]! : null
}

function taxFromTotals(text: string, totalAmountCents: number | null) {
  if (totalAmountCents === null) return null
  const normalized = normalizedInvoiceText(text)
  const totalIndex = normalized.indexOf('价税合计')
  if (totalIndex < 0) return null
  const subtotalIndex = normalized.lastIndexOf('合计', totalIndex - 1)
  if (subtotalIndex >= 0) {
    const candidates = decimalAmountCandidates(normalized.slice(subtotalIndex + 2, totalIndex))
    if (candidates.length >= 2) {
      const amountBeforeTax = candidates.at(-2)!
      const taxAmount = candidates.at(-1)!
      if (amountBeforeTax + taxAmount === totalAmountCents) return taxAmount
    }
  }

  // Some PDF text layers emit the total labels before the visible summary
  // values, and may even emit the standalone subtotal label after 价税合计.
  // Currency markers remain attached to the subtotal, tax, and total, so
  // recover the only subtotal/tax pair that equals the verified total.
  return uniqueTaxFromTotalParts(
    currencyAmountCandidates(normalized.slice(subtotalIndex >= 0 ? subtotalIndex : totalIndex, totalIndex + 1_200)),
    totalAmountCents,
  )
}

export function recognizeInvoiceTax(text: string, totalAmountCents: number | null): InvoiceTaxRecognition {
  const normalized = normalizedInvoiceText(text)
  if (!normalized.includes('专用发票')) return { invoiceType: '普通发票', taxAmountCents: null }
  return {
    invoiceType: '增值税专用发票',
    taxAmountCents: taxFromTotals(text, totalAmountCents),
  }
}
