import type { InvoiceLayoutEvidence } from './pdfLayoutText.js'
import { hasTollInvoiceTable, isTollInvoiceText } from './pdfTextExtractor.js'
import { extractRailwayTicketFareCents } from './railwayTicket.js'
import type { AmountVerificationStatus } from './repository.js'

export interface InvoiceAmountRecognition { amountCents: number | null; status: Exclude<AmountVerificationStatus, 'manual'> }
const FINANCIAL_DIGITS: Record<string, number> = { 零: 0, 〇: 0, 壹: 1, 一: 1, 贰: 2, 貳: 2, 二: 2, 叁: 3, 參: 3, 三: 3, 肆: 4, 四: 4, 伍: 5, 五: 5, 陆: 6, 陸: 6, 六: 6, 柒: 7, 七: 7, 捌: 8, 八: 8, 玖: 9, 九: 9 }
const SMALL_FINANCIAL_UNITS: Record<string, number> = { 拾: 10, 十: 10, 佰: 100, 百: 100, 仟: 1000, 千: 1000 }
const LARGE_FINANCIAL_UNITS: Record<string, number> = { 万: 10_000, 萬: 10_000, 亿: 100_000_000, 億: 100_000_000 }
function parseFinancialInteger(text: string) {
  let total = 0; let section = 0; let digit = 0; let found = false
  for (const character of text) {
    if (character in FINANCIAL_DIGITS) { digit = FINANCIAL_DIGITS[character]!; found = true; continue }
    if (character in SMALL_FINANCIAL_UNITS) { section += (digit || 1) * SMALL_FINANCIAL_UNITS[character]!; digit = 0; found = true; continue }
    if (character in LARGE_FINANCIAL_UNITS) { section += digit; total += section * LARGE_FINANCIAL_UNITS[character]!; section = 0; digit = 0; found = true }
  }
  return found ? total + section + digit : null
}
function parseFinancialAmountCents(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, '')
  const unitIndex = normalized.search(/[元圆圓]/u)
  if (unitIndex < 0) {
    const fractional = normalized.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])角(?:([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分)?/u)
    if (fractional) return FINANCIAL_DIGITS[fractional[1]!]! * 10 + (fractional[2] ? FINANCIAL_DIGITS[fractional[2]!]! : 0)
    const fenOnly = normalized.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分/u)
    return fenOnly ? FINANCIAL_DIGITS[fenOnly[1]!]! : null
  }
  const integer = parseFinancialInteger(normalized.slice(0, unitIndex))
  if (integer === null) return null
  const remainder = normalized.slice(unitIndex + 1)
  const jiao = remainder.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])角/u)
  const fen = remainder.match(/([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九])分/u)
  return integer * 100 + (jiao ? FINANCIAL_DIGITS[jiao[1]!]! * 10 : 0) + (fen ? FINANCIAL_DIGITS[fen[1]!]! : 0)
}
const MAX_INVOICE_AMOUNT_CENTS = 100_000_000 * 100
const uppercaseAmountPattern = /([零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九拾十佰百仟千万萬亿億]+[元圆圓](?:[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]*(?:角|分)|整|正)*|[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]角(?:[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]分)?(?:整|正)?|[零〇壹一贰貳二叁參三肆四伍五陆陸六柒七捌八玖九]分(?:整|正)?)/gu
function uppercaseAmountCandidates(text: string) {
  return [...text.matchAll(uppercaseAmountPattern)]
    .map((match) => parseFinancialAmountCents(match[1]!))
    .filter((value): value is number => value !== null && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS)
}
function recognizeCrossCheckedCurrencyAmount(text: string): InvoiceAmountRecognition {
  const lowercaseCandidates = [
    ...text.matchAll(/[¥￥](\d+(?:\.\d{1,2})?|\.\d{1,2})/gu),
    ...text.matchAll(/(\d+(?:\.\d{1,2})?|\.\d{1,2})[¥￥]/gu),
  ]
    .map((candidate) => Number(candidate[1]))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100_000_000)
    .map((value) => Math.round(value * 100))
  const uppercaseCandidates = uppercaseAmountCandidates(text)
  const verifiedCandidates = [...new Set(uppercaseCandidates.filter((value) => lowercaseCandidates.includes(value)))]
  if (verifiedCandidates.length === 1) return { amountCents: verifiedCandidates[0]!, status: 'verified' }
  return { amountCents: null, status: uppercaseCandidates.length > 0 && lowercaseCandidates.length > 0 ? 'mismatch' : 'missing' }
}
function tollOcrDecimalCandidates(line: string) {
  const normalized = line.normalize('NFKC').replace(/(\d)\s*[.．]\s*(\d{1,2})(?!\d)/gu, '$1.$2')
  return [...new Set([...normalized.matchAll(/(?:^|[^\d])(\d{1,8}\.\d{1,2})(?!\d)/gu)]
    .map((match) => Math.round(Number(match[1]) * 100))
    .filter((value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_INVOICE_AMOUNT_CENTS))]
}
function recognizeTollOcrAmountCents(text: string) {
  if (!isTollInvoiceText(text)) return null
  const lines = text.split(/\r?\n/gu)
  const taxExemptDetails = lines.filter((line) => line.includes('通行费') && /不\s*征\s*税/u.test(line) && !line.includes('项目名称'))
  if (taxExemptDetails.length > 0) {
    if (taxExemptDetails.length !== 1) return null
    const candidates = tollOcrDecimalCandidates(taxExemptDetails[0]!)
    return candidates.length === 1 ? candidates[0]! : null
  }
  const totalCandidates = lines
    .filter((line) => /合\s*计/u.test(line) && !line.includes('价税合计'))
    .map(tollOcrDecimalCandidates)
    .filter((candidates) => candidates.length > 0)
  if (totalCandidates.length !== 1) return null
  const candidates = totalCandidates[0]!
  if (candidates.length !== 2) return null
  const [subtotal, tax] = candidates
  if (tax! <= 0 || tax! > subtotal! * 0.2 + 1) return null
  const total = subtotal! + tax!
  return total <= MAX_INVOICE_AMOUNT_CENTS ? total : null
}
function recognizeTextInvoiceAmount(text: string): InvoiceAmountRecognition {
  const normalized = text.normalize('NFKC').replace(/[，,]/gu, '').replace(/\s+/gu, '')
  const railwayFareCents = extractRailwayTicketFareCents(text)
  if (railwayFareCents !== null) return { amountCents: railwayFareCents, status: 'verified' }
  const totalIndex = normalized.indexOf('价税合计')
  if (totalIndex < 0) {
    const tollOcrAmountCents = recognizeTollOcrAmountCents(text)
    if (tollOcrAmountCents !== null) return { amountCents: tollOcrAmountCents, status: 'verified' }
    return normalized.includes('chinatax.gov.cn/') ? recognizeCrossCheckedCurrencyAmount(normalized) : { amountCents: null, status: 'missing' }
  }
  const totalLine = normalized.slice(totalIndex, totalIndex + 600)
  const uppercaseLabel = totalLine.indexOf('大写')
  const lowercaseLabel = totalLine.indexOf('小写', Math.max(uppercaseLabel + 2, 0))
  if (uppercaseLabel < 0 || lowercaseLabel < 0 || lowercaseLabel <= uppercaseLabel) return { amountCents: null, status: 'missing' }
  const uppercaseText = totalLine.slice(uppercaseLabel + 2, lowercaseLabel)
  const uppercaseCents = parseFinancialAmountCents(uppercaseText)
  const lowercaseRegion = totalLine.slice(lowercaseLabel + 2).split(/税额|备注|销售方|购买方|开票人|收款人|复核人/u)[0]!
  const lowercaseMatch = lowercaseRegion.match(/^[)）:：]*[¥￥]?([\d.]+)/u)
  // Consume the entire numeric token before validating cents; never accept a valid prefix.
  const validLowercase = lowercaseMatch && /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(lowercaseMatch[1]!)
  if (uppercaseCents !== null && lowercaseMatch && (!validLowercase || /\d/u.test(lowercaseRegion.slice(lowercaseMatch[0].length).split(/\p{L}/u)[0]!))) {
    return { amountCents: null, status: 'mismatch' }
  }
  const lowercaseValue = validLowercase ? Number(lowercaseMatch[1]) : Number.NaN
  if (uppercaseCents !== null && Number.isFinite(lowercaseValue) && lowercaseValue >= 0 && lowercaseValue <= 100_000_000) {
    const lowercaseCents = Math.round(lowercaseValue * 100)
    return uppercaseCents === lowercaseCents ? { amountCents: lowercaseCents, status: 'verified' } : { amountCents: null, status: 'mismatch' }
  }

  // Some electronic invoices expose both labels first, then emit the visible
  // values later in PDF object order. The currency value can appear before or
  // after its uppercase counterpart, so compare only currency-marked candidates
  // against complete financial-uppercase amounts from the same total region.
  const valuesAfterLabels = totalLine.slice(lowercaseLabel + 2)
  const crossChecked = recognizeCrossCheckedCurrencyAmount(valuesAfterLabels)
  if (crossChecked.amountCents !== null || crossChecked.status === 'mismatch') return crossChecked
  const tollInvoiceStructure = hasTollInvoiceTable(normalized)
  const uppercaseCandidates = uppercaseAmountCandidates(valuesAfterLabels)
  if (tollInvoiceStructure && uppercaseCandidates.length === 1) return { amountCents: uppercaseCandidates[0]!, status: 'uppercase_verified' }
  const tollOcrAmountCents = recognizeTollOcrAmountCents(text)
  if (tollOcrAmountCents !== null) return { amountCents: tollOcrAmountCents, status: 'verified' }
  return crossChecked
}
export function extractInvoiceAmountCents(text: string): number | null { return recognizeInvoiceAmount(text).amountCents }
export function recognizeInvoiceAmount(text: string, layout?: InvoiceLayoutEvidence): InvoiceAmountRecognition {
  if (layout?.multipleTotals || layout?.conflictingInvoiceNumbers) return { amountCents: null, status: 'mismatch' }
  const fromText = recognizeTextInvoiceAmount(text)
  if (!layout?.totalText) return fromText
  const fromPosition = recognizeTextInvoiceAmount(layout.totalText)
  // Coordinates locate evidence; they never override a conflict or manufacture a total.
  if (fromText.status === 'mismatch' || fromPosition.status === 'mismatch'
    || (fromText.amountCents !== null && fromPosition.amountCents !== null && fromText.amountCents !== fromPosition.amountCents)) {
    return { amountCents: null, status: 'mismatch' }
  }
  return fromText.amountCents !== null ? fromText : fromPosition
}
