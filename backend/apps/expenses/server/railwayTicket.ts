const MAX_RAILWAY_FARE_CENTS = 100_000_000 * 100

function compactRailwayTicketText(text: string) {
  return text.normalize('NFKC').toUpperCase().replace(/[，,]/gu, '').replace(/\s+/gu, '')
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
  const hasExplicitInvoiceFilename = compactFilename.includes('电子发票') && /(?:^|\D)\d{20}(?:\D|$)/u.test(compactFilename)
  const filenameFallback = hasExplicitInvoiceFilename && has12306 && hasTrainNumber
  return filenameFallback || (hasInvoiceIdentity && hasFareLabel && (
    (hasElectronicTicketNumber && structureCount >= 1)
    || (has12306 && structureCount >= 2)
  ))
}

export function extractRailwayTicketFareCents(text: string) {
  if (!isRailwayElectronicTicketText(text)) return null
  const compact = compactRailwayTicketText(text)
  const candidates = [...compact.matchAll(/票价[^\d]{0,12}(\d+(?:\.\d{1,2})?)/gu)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100_000_000)
    .map((value) => Math.round(value * 100))
    .filter((value) => value <= MAX_RAILWAY_FARE_CENTS)
  const uniqueCandidates = [...new Set(candidates)]
  return uniqueCandidates.length === 1 ? uniqueCandidates[0]! : null
}
