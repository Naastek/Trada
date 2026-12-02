import type { ContractRecord } from './documentTypes.js'

const UNIT_OR_SPEC_TOKEN_RE = /^\d+(?:\.\d+)?(?:kg|g|mg|ml|l|t|mt|mm|cm|m|pcs)$/i
const PURE_YEAR_RE = /^(?:19|20)\d{2}$/
const ISO_DATE_TOKEN_RE = /^(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])$/
const YEAR_MONTH_TOKEN_RE = /^(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])$/
const STANDALONE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9\-_/.]{2,}$/
const CONTRACT_TOKEN_RE = /[A-Za-z0-9]+(?:[-_/.][A-Za-z0-9]+)*/g

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isDateLikeToken(token: string, nextChar: string): boolean {
  if (ISO_DATE_TOKEN_RE.test(token) || YEAR_MONTH_TOKEN_RE.test(token)) return true
  if (PURE_YEAR_RE.test(token) && (nextChar === '年' || nextChar === '' || /[\u4e00-\u9fff]/.test(nextChar))) {
    return true
  }
  return false
}

export function normalizeContractRefForMatch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
}

/**
 * Extracts a clean printable contract reference from a contract title for paper
 * documents (Pickup Authorization / Delivery Note).
 * - `"采购合同 2026112003"` -> `"2026112003"`
 * - `"购销协议 XS-2026-01"` -> `"XS-2026-01"`
 * - `"采购合同 2026-12-02 HT-001"` -> `"HT-001"` (excludes calendar dates)
 * - `"星双耀年度框架协议"` -> `"星双耀年度框架协议"`
 * - `""` -> `fallbackCode`
 */
export function resolvePrintableContractRef(
  title: string | null | undefined,
  fallbackCode?: string | null,
): string {
  const trimmed = (title ?? '').trim()
  const fallback = (fallbackCode ?? '').trim()
  if (!trimmed) return fallback

  const normalized = trimmed.normalize('NFKC')
  if (
    STANDALONE_REF_RE.test(normalized) &&
    !ISO_DATE_TOKEN_RE.test(normalized) &&
    !YEAR_MONTH_TOKEN_RE.test(normalized) &&
    (/\d/.test(normalized) || /[-_/]/.test(normalized))
  ) {
    return trimmed
  }

  const candidates: Array<{ token: string; score: number }> = []
  let match: RegExpExecArray | null
  CONTRACT_TOKEN_RE.lastIndex = 0
  while ((match = CONTRACT_TOKEN_RE.exec(normalized)) !== null) {
    const token = match[0]
    const endIndex = match.index + token.length
    const nextChar = normalized[endIndex] ?? ''

    const hasDigit = /\d/.test(token)
    const hasSeparator = /[-_/.]/.test(token)
    const isCodeLikeAlpha = hasSeparator && /^[A-Z]+(?:[-_/][A-Z]+)+$/.test(token) && token.length >= 5
    if (!hasDigit && !isCodeLikeAlpha) continue
    if (UNIT_OR_SPEC_TOKEN_RE.test(token)) continue
    if (isDateLikeToken(token, nextChar)) continue
    if (/^\d+$/.test(token) && token.length < 6) continue
    if (token.length < 5) continue

    const hasLetter = /[A-Za-z]/.test(token)
    const score = token.length + (hasSeparator ? 4 : 0) + (hasLetter ? 2 : 0)
    candidates.push({ token, score })
  }

  if (candidates.length === 0) {
    return trimmed
  }

  candidates.sort((a, b) => b.score - a.score)
  return candidates[0].token
}

/**
 * Checks whether `title` contains `rawRef` as a complete standalone contract-number token.
 * Hyphens/slashes/underscores/dots are treated as part of a token, so partial fragments
 * like `"2026"` or `"2026-01"` never match `"XS-2026-01"`.
 */
export function titleContainsContractToken(
  title: string | null | undefined,
  rawRef: string | null | undefined,
): boolean {
  const normalizedTitle = (title ?? '').normalize('NFKC')
  const trimmedRef = (rawRef ?? '').normalize('NFKC').trim()
  const compactRef = trimmedRef.replace(/\s+/g, '')
  if (!normalizedTitle || compactRef.length < 4) return false
  if (PURE_YEAR_RE.test(compactRef)) return false

  const patterns = new Set<string>([trimmedRef, compactRef])
  for (const token of patterns) {
    if (token.length < 4) continue
    const re = new RegExp(`(?<![A-Za-z0-9\\-_/.])${escapeRegExp(token)}(?![A-Za-z0-9\\-_/.])`, 'i')
    if (re.test(normalizedTitle)) return true
  }

  return false
}

/**
 * Finds a unique ContractRecord matching a raw contract reference (from dispatch text or user input):
 * 1. Exact `folioCode` match
 * 2. Exact `contractNumber` match
 * 3. Exact `description` (contract title) match
 * 4. Unique complete-token match inside `description` or `contractNumber` (min length 4)
 */
export function findContractRecordByRef(
  contracts: readonly ContractRecord[],
  rawRef: string | null | undefined,
): ContractRecord | null {
  const norm = normalizeContractRefForMatch(rawRef)
  if (!norm) return null

  const byCode = contracts.filter((c) => normalizeContractRefForMatch(c.folioCode) === norm)
  if (byCode.length === 1) return byCode[0]
  if (byCode.length > 1) return null

  const byNumber = contracts.filter((c) => normalizeContractRefForMatch(c.contractNumber) === norm)
  if (byNumber.length === 1) return byNumber[0]
  if (byNumber.length > 1) return null

  const byDescription = contracts.filter((c) => normalizeContractRefForMatch(c.description) === norm)
  if (byDescription.length === 1) return byDescription[0]
  if (byDescription.length > 1) return null

  if (norm.length >= 4) {
    const byToken = contracts.filter(
      (c) => titleContainsContractToken(c.description, rawRef) || titleContainsContractToken(c.contractNumber, rawRef),
    )
    if (byToken.length === 1) return byToken[0]
  }

  return null
}
