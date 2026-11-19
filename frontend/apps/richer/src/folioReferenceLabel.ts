import type { FolioReferenceSnapshot } from './api'

/** `undefined` means legacy data has no pin; a pinned but missing label is explicit unknown. */
export function folioReferenceLabel(references: FolioReferenceSnapshot[] | undefined, sourceTable: FolioReferenceSnapshot['sourceTable'], sourceRecordId: string | null) {
  const reference = references?.find(item => item.sourceTable === sourceTable && item.sourceRecordId === sourceRecordId)
  const productName = sourceTable === 'products' && reference?.revisions?.length === 1 && reference.revisions[0]?.kind === 'products'
    ? reference.revisions[0].fields['产品全名'] : null
  if (typeof productName === 'string' && productName.trim()) return productName
  return reference ? reference.fields.name ?? '当时名称未记录' : undefined
}
