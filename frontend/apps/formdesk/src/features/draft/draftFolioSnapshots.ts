import type { DraftFormValues, FolioDocumentSnapshotReference } from "../../../shared/types"

export type CapturedFolioSnapshot = FolioDocumentSnapshotReference & { fields: Record<string, string> }

export function selectedFolioSourceKeys(values: DraftFormValues) {
  return new Set([
    ...(values.customerId ? [`customers:${values.customerId}`] : []),
    ...[values.serviceCompanyId, values.pickupServiceCompanyId, values.deliveryServiceCompanyId].filter(Boolean).map(id => `service_companies:${id}`),
    ...[values.productId, ...values.lineItems.map(item => item.productId)].filter(Boolean).map(id => `products:${id}`),
  ])
}

export function retainFolioSnapshots(snapshots: CapturedFolioSnapshot[], values: DraftFormValues) {
  const selected = selectedFolioSourceKeys(values)
  return snapshots.filter(snapshot => selected.has(`${snapshot.sourceTable}:${snapshot.sourceRecordId}`))
}
