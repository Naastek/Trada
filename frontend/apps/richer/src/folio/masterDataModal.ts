const MASTER_DATA_MODAL_KINDS = new Set([
  'party',
  'partyEdit',
  'customerGroup',
  'customerGroupEdit',
  'ownEntity',
  'ownEntityEdit',
  'category',
  'categoryEdit',
  'product',
  'productEdit',
])

export function isMasterDataModalKind(kind: string | null | undefined): boolean {
  return kind != null && MASTER_DATA_MODAL_KINDS.has(kind)
}
