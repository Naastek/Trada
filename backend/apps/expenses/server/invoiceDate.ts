export function extractInvoiceDate(text: string): string | null {
  const normalized = text.normalize('NFKC')
  const match = normalized.match(/开\s*票\s*日\s*期\s*[:：]?\s*(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?/u)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function sortInvoicesByIssueDate<T extends {
  id: string
  invoice_date?: string | null
  sort_order: number
  upload_sequence: number
}>(items: T[]): T[] {
  return items.map((item, originalIndex) => ({ item, originalIndex })).sort((left, right) => {
    const leftDate = left.item.invoice_date
    const rightDate = right.item.invoice_date
    if (leftDate && rightDate && leftDate !== rightDate) return leftDate.localeCompare(rightDate)
    if (leftDate !== rightDate) return leftDate ? -1 : 1
    return left.item.sort_order - right.item.sort_order
      || left.item.upload_sequence - right.item.upload_sequence
      || left.originalIndex - right.originalIndex
  }).map(({ item }) => item)
}
