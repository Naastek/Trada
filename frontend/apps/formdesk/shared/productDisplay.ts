import type { ProductRecord } from './types.js'

export function getProductFormalName(product: ProductRecord | null | undefined): string {
  return product?.officialName.trim() || product?.aliasName.trim() || ''
}

export function getProductInternalName(product: ProductRecord | null | undefined): string {
  if (!product) {
    return ''
  }

  const alias = product.aliasName.trim()
  const official = product.officialName.trim()

  if (alias && official && alias !== official) {
    return `${alias}（${official}）`
  }

  return alias || official
}
