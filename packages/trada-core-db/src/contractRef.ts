export type OriginalContractMergeCategory =
  | 'A_empty_orig'
  | 'A_already_contained'
  | 'B_appended'
  | 'C_conflict'
  | 'D_empty_title'

export interface MergeOriginalContractTitleResult {
  category: OriginalContractMergeCategory
  mergedTitle: string
  changed: boolean
}

export type ContractRefMatchTier = 'code' | 'title_exact' | 'title_token'

export interface ContractRefMatchResult<T extends { code: string; title: string }> {
  status: 'empty' | 'matched' | 'ambiguous' | 'unmatched'
  match: T | null
  candidates: T[]
  tier?: ContractRefMatchTier
}

const MAX_CONTRACT_TITLE_LENGTH = 200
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

/**
 * Extracts candidate contract-number tokens from a title while excluding
 * calendar dates (e.g. `2026-12-02`, `2026/12`), standalone years (`2026年`),
 * and unit/spec tokens (`10kg`).
 */
export function extractContractNumberTokens(
  title: string | null | undefined,
): Array<{ token: string; score: number }> {
  const trimmed = (title ?? '').trim()
  if (!trimmed) return []
  const normalized = trimmed.normalize('NFKC')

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

  return candidates
}

export function normalizeContractRefForCompare(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .replace(/[\s()（）]+/g, '')
    .toLowerCase()
}

export function containsNormalizedContractRef(
  title: string | null | undefined,
  ref: string | null | undefined,
): boolean {
  const normRef = normalizeContractRefForCompare(ref)
  if (!normRef) return true
  const normTitle = normalizeContractRefForCompare(title)
  if (!normTitle) return false
  return normTitle.includes(normRef)
}

export function hasConflictingContractNumber(
  title: string | null | undefined,
  orig: string | null | undefined,
): boolean {
  const trimmedTitle = (title ?? '').trim()
  const trimmedOrig = (orig ?? '').trim()
  if (!trimmedTitle || !trimmedOrig) return false
  if (containsNormalizedContractRef(trimmedTitle, trimmedOrig)) return false
  return extractContractNumberTokens(trimmedTitle).length > 0
}

function joinTitleAndOrig(title: string, orig: string): string {
  const combined = `${title} ${orig}`
  if (combined.length <= MAX_CONTRACT_TITLE_LENGTH) return combined
  const availablePrefixLen = MAX_CONTRACT_TITLE_LENGTH - orig.length - 1
  if (availablePrefixLen <= 0) return orig.slice(0, MAX_CONTRACT_TITLE_LENGTH)
  return `${title.slice(0, availablePrefixLen).trimEnd()} ${orig}`
}

export function mergeOriginalContractNumberIntoTitle(
  title: string | null | undefined,
  originalContractNumber: string | null | undefined,
  code: string,
  options?: { keepTitleOnConflict?: boolean },
): MergeOriginalContractTitleResult {
  const rawTitle = title ?? ''
  const trimmedTitle = rawTitle.trim()
  const trimmedOrig = (originalContractNumber ?? '').trim()
  const fallbackCode = code.trim()

  if (!trimmedOrig) {
    const mergedTitle = trimmedTitle || fallbackCode
    return {
      category: 'A_empty_orig',
      mergedTitle,
      changed: mergedTitle !== rawTitle,
    }
  }

  if (!trimmedTitle) {
    const mergedTitle = trimmedOrig.slice(0, MAX_CONTRACT_TITLE_LENGTH)
    return {
      category: 'D_empty_title',
      mergedTitle,
      changed: mergedTitle !== rawTitle,
    }
  }

  if (containsNormalizedContractRef(trimmedTitle, trimmedOrig)) {
    return {
      category: 'A_already_contained',
      mergedTitle: trimmedTitle,
      changed: trimmedTitle !== rawTitle,
    }
  }

  if (hasConflictingContractNumber(trimmedTitle, trimmedOrig)) {
    const keepTitle = options?.keepTitleOnConflict !== false
    const mergedTitle = keepTitle ? trimmedTitle : joinTitleAndOrig(trimmedTitle, trimmedOrig)
    return {
      category: 'C_conflict',
      mergedTitle,
      changed: mergedTitle !== rawTitle,
    }
  }

  const mergedTitle = joinTitleAndOrig(trimmedTitle, trimmedOrig)
  return {
    category: 'B_appended',
    mergedTitle,
    changed: mergedTitle !== rawTitle,
  }
}

/**
 * Extracts a clean printable contract reference from a contract title for paper
 * documents (e.g. Pickup Authorization / Delivery Note).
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

  const candidates = extractContractNumberTokens(trimmed)
  if (candidates.length === 0) {
    return trimmed
  }

  candidates.sort((a, b) => b.score - a.score)
  return candidates[0].token
}

export function normalizeContractRefForMatch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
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
 * Deterministic 3-tier contract reference matcher:
 * 1. Exact Folio code match (`code`)
 * 2. Exact contract title match (`title_exact`)
 * 3. Unique complete-token match inside contract title (`title_token`, min length 4)
 *
 * A tier is accepted only when it hits exactly 1 contract; >1 hits return `ambiguous`.
 */
export function matchContractByRef<T extends { code: string; title: string }>(
  candidates: readonly T[],
  rawRef: string | null | undefined,
): ContractRefMatchResult<T> {
  const norm = normalizeContractRefForMatch(rawRef)
  if (!norm) {
    return { status: 'empty', match: null, candidates: [] }
  }

  const byCode = candidates.filter((c) => normalizeContractRefForMatch(c.code) === norm)
  if (byCode.length === 1) {
    return { status: 'matched', match: byCode[0], candidates: byCode, tier: 'code' }
  }
  if (byCode.length > 1) {
    return { status: 'ambiguous', match: null, candidates: byCode, tier: 'code' }
  }

  const byTitleExact = candidates.filter((c) => normalizeContractRefForMatch(c.title) === norm)
  if (byTitleExact.length === 1) {
    return { status: 'matched', match: byTitleExact[0], candidates: byTitleExact, tier: 'title_exact' }
  }
  if (byTitleExact.length > 1) {
    return { status: 'ambiguous', match: null, candidates: byTitleExact, tier: 'title_exact' }
  }

  if (norm.length >= 4) {
    const byTitleToken = candidates.filter((c) => titleContainsContractToken(c.title, rawRef))
    if (byTitleToken.length === 1) {
      return { status: 'matched', match: byTitleToken[0], candidates: byTitleToken, tier: 'title_token' }
    }
    if (byTitleToken.length > 1) {
      return { status: 'ambiguous', match: null, candidates: byTitleToken, tier: 'title_token' }
    }
  }

  return { status: 'unmatched', match: null, candidates: [] }
}
