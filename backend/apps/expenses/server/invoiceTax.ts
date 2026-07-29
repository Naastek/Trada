export type InvoiceType = '普通发票' | '增值税专用发票'

export interface InvoiceTaxRecognition {
  invoiceType: InvoiceType
  taxAmountCents: number | null
}

const MAX_INVOICE_AMOUNT_CENTS = 100_000_000 * 100

function decimalAmountCandidates(text: string) {
  return [...text.matchAll(/(?:[¥￥]\s*)?(\d[\d,，]*\.\d{1,2})/gu)]
    .map((match) => Number(match[1]!.replace(/[,，]/gu, '')))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS / 100)
    .map((value) => Math.round(value * 100))
}

function taxFromTotals(text: string, totalAmountCents: number | null) {
  if (totalAmountCents === null) return null
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '')
  const totalIndex = normalized.indexOf('价税合计')
  if (totalIndex < 0) return null
  const subtotalIndex = normalized.lastIndexOf('合计', totalIndex - 1)
  if (subtotalIndex < 0) return null
  const candidates = decimalAmountCandidates(normalized.slice(subtotalIndex + 2, totalIndex))
  if (candidates.length < 2) return null
  const amountBeforeTax = candidates.at(-2)!
  const taxAmount = candidates.at(-1)!
  if (amountBeforeTax + taxAmount !== totalAmountCents) return null
  return taxAmount
}

export function recognizeInvoiceTax(text: string, totalAmountCents: number | null): InvoiceTaxRecognition {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '')
  if (!normalized.includes('专用发票')) return { invoiceType: '普通发票', taxAmountCents: null }
  return {
    invoiceType: '增值税专用发票',
    taxAmountCents: taxFromTotals(text, totalAmountCents),
  }
}
