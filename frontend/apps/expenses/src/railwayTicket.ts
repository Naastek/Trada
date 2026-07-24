export function isRailwayInvoiceFilename(filename: string) {
  const normalized = filename.normalize('NFKC')
  return normalized.includes('电子发票') && /(?:^|\D)\d{20}(?:\D|$)/u.test(normalized)
}
