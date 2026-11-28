import type { ProductRecord } from './documentTypes.js'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Strips a trailing specification suffix from a product display name when it duplicates
 * the dedicated specification column (e.g. "紫维艺起酥油 16KG/箱" + "16 kg/箱" -> "紫维艺起酥油").
 */
export function stripDuplicateSpecificationSuffix(
  name: string,
  specification?: string | null,
): string {
  const trimmedName = name.trim()
  const trimmedSpec = specification?.trim() ?? ''
  if (!trimmedName || !trimmedSpec) {
    return trimmedName
  }

  const normalizedSpec = trimmedSpec.normalize('NFKC').replace(/\s+/g, '')
  if (!normalizedSpec) {
    return trimmedName
  }

  // Split specification into compact tokens (numbers, ASCII letters, or single punctuation/CJK chars)
  // so variations in whitespace and casing (e.g. "16 kg/箱" vs "16KG/箱") match reliably.
  const tokens = normalizedSpec.match(/\d+(?:\.\d+)?|[A-Za-z]+|./g) ?? []
  if (tokens.length === 0) {
    return trimmedName
  }

  const flexibleSpecPattern = tokens.map(escapeRegExp).join('\\s*')
  const suffixRegex = new RegExp(
    `(?:\\s+|[（(\\[【\\-_/])\\s*${flexibleSpecPattern}\\s*[）)\\]】]*$`,
    'i',
  )
  const stripped = trimmedName.replace(suffixRegex, '').trim()
  return stripped || trimmedName
}

export function getProductFormalName(product: ProductRecord | null | undefined): string {
  const raw = product?.officialName.trim() || product?.aliasName.trim() || ''
  if (!raw) {
    return ''
  }
  return stripDuplicateSpecificationSuffix(raw, product?.specification)
}

export function getProductInternalName(product: ProductRecord | null | undefined): string {
  if (!product) {
    return ''
  }

  const alias = product.aliasName.trim()
  const official = getProductFormalName(product)

  if (alias && official && alias !== official) {
    return `${alias}（${official}）`
  }

  return alias || official
}
