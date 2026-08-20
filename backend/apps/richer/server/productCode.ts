const PRODUCT_CODE_PREFIX = 'PRD'

export function nextProductCode(existingCodes: Iterable<string>) {
  let sequence = 0
  const pattern = new RegExp(`^${PRODUCT_CODE_PREFIX}-(\\d+)$`)
  for (const code of existingCodes) {
    const match = pattern.exec(code)
    if (match) sequence = Math.max(sequence, Number(match[1]))
  }
  return `${PRODUCT_CODE_PREFIX}-${String(sequence + 1).padStart(6, '0')}`
}
