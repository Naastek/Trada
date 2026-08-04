const MAX_RAILWAY_FARE_CENTS = 100_000_000 * 100
const MAX_SPARSE_RAILWAY_FARE_CENTS = 20_000 * 100

function compactRailwayTicketText(text: string) {
  return text.normalize('NFKC').toUpperCase().replace(/[，,]/gu, '').replace(/\s+/gu, '')
}

export function isExplicitRailwayInvoiceFilename(filename: string) {
  const compactFilename = compactRailwayTicketText(filename)
  return compactFilename.includes('电子发票') && /(?:^|\D)\d{20}(?:\D|$)/u.test(compactFilename)
}

export function isLikelyRailwayInvoiceFilename(filename: string) {
  if (isExplicitRailwayInvoiceFilename(filename)) return true
  const basename = filename.normalize('NFKC').split(/[\\/]/u).at(-1)?.trim() ?? ''
  return /^\d{20}(?:\s+\d+)?(?:\.pdf)?$/iu.test(basename)
}

function hasStrongSparseRailwayContentEvidence(text: string) {
  const compactText = compactRailwayTicketText(text)
  return compactText.includes('12306')
    && compactText.includes('95306')
    && /[GCDZTKSLY]\d{1,4}/u.test(compactText)
    && /(?:^|\D)\d{20}(?:\D|$)/u.test(compactText)
}

export function hasSparseRailwayInvoiceEvidence(text: string, filename: string) {
  const compactText = compactRailwayTicketText(text)
  return hasStrongSparseRailwayContentEvidence(text)
    || (isExplicitRailwayInvoiceFilename(filename) && compactText.includes('12306') && /[GCDZTKSLY]\d{1,4}/u.test(compactText))
}

function sparseRailwayFareCandidates(text: string) {
  const separatedText = text.normalize('NFKC').toUpperCase().replace(/[，,]/gu, '')
  return [...new Set([...separatedText.matchAll(/(?<!\d)(\d{1,8}\.\d{2})(?!\d)/gu)]
    .filter((match) => /\.(?:00|50)$/u.test(match[1]!))
    .map((match) => Math.round(Number(match[1]) * 100))
    .filter((value) => Number.isSafeInteger(value) && value >= 100 && value <= MAX_SPARSE_RAILWAY_FARE_CENTS))]
}

export function shouldOcrRailwayInvoiceText(text: string, filename: string) {
  if (!hasSparseRailwayInvoiceEvidence(text, filename)) return false
  if (hasStrongSparseRailwayContentEvidence(text) && sparseRailwayFareCandidates(text).length === 1) return false
  const compactText = compactRailwayTicketText(text)
  return !compactText.includes('票价')
    || !compactText.includes('电子发票')
    || !compactText.includes('发票号码')
}

export function isRailwayElectronicTicketText(text: string, filename = '') {
  const compactText = compactRailwayTicketText(text)
  const compactFilename = compactRailwayTicketText(filename)
  const hasElectronicTicketNumber = compactText.includes('电子客票号')
  const has12306 = compactText.includes('12306')
  const hasInvoiceIdentity = compactText.includes('电子发票') || compactText.includes('发票号码')
  const hasFareLabel = compactText.includes('票价')
  const hasTrainNumber = /[GCDZTKSLY]\d{1,4}/u.test(compactText)
  const hasCoachAndSeat = /\d{1,2}(?:车|牛)\d{1,3}[A-F]?(?:号|座)?/u.test(compactText)
  const hasSeatClass = /(?:商务|特等|一等|二等|硬|软|无)座|(?:硬|软)卧/u.test(compactText)
  const structureCount = [hasTrainNumber, hasCoachAndSeat, hasSeatClass].filter(Boolean).length
  if (`${compactText}${compactFilename}`.includes('行程单')) return false
  const filenameFallback = hasSparseRailwayInvoiceEvidence(text, filename)
  return filenameFallback || (hasInvoiceIdentity && hasFareLabel && (
    (hasElectronicTicketNumber && structureCount >= 1)
    || (has12306 && structureCount >= 2)
  ))
}

export function extractRailwayTicketFareCents(text: string, filename = '') {
  if (!isRailwayElectronicTicketText(text, filename)) return null
  const compact = compactRailwayTicketText(text)
  const labeledCandidates = [...compact.matchAll(/票价[^\d]{0,12}(\d+(?:\.\d{1,2})?)/gu)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100_000_000)
    .map((value) => Math.round(value * 100))
    .filter((value) => value <= MAX_RAILWAY_FARE_CENTS)
  const uniqueLabeledCandidates = [...new Set(labeledCandidates)]
  if (compact.includes('票价')) {
    if (uniqueLabeledCandidates.length === 1) return uniqueLabeledCandidates[0]!
    const objectOrderCandidates = sparseRailwayFareCandidates(text)
    return hasSparseRailwayInvoiceEvidence(text, filename) && objectOrderCandidates.length === 1 ? objectOrderCandidates[0]! : null
  }
  if (!hasSparseRailwayInvoiceEvidence(text, filename)) return null

  // Some 12306 PDFs expose the visible fare as the only decimal token while
  // omitting the adjacent "票价" label from the PDF text layer. This fallback
  // is intentionally limited to strong railway evidence (or the legacy
  // explicit railway filename) and rejects more than one decimal amount.
  const uniqueCandidates = sparseRailwayFareCandidates(text)
  return uniqueCandidates.length === 1 ? uniqueCandidates[0]! : null
}
