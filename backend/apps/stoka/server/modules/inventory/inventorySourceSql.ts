/**
 * Stoka's active stock and weekly arrival facts come from the single current
 * snapshot (`is_current = true`), written either by the web matrix editor
 * (`web_matrix`) or carried forward losslessly from the last confirmed Feishu
 * Sheets snapshot (`feishu_sheets`). Legacy pre-snapshot rows remain for audit
 * and backup, and never become a fallback when current data is absent.
 */
export function activeShipmentSnapshotsSql(): string {
  return `(select batch.* from shipment_schedule_snapshots batch
    where batch.is_current = true
      and batch.source_document->>'kind' in ('web_matrix', 'feishu_sheets'))`
}

export function activeInventoriesSql(includeAbsent = true): string {
  return `(select stock.* from inventories stock
    join ${activeShipmentSnapshotsSql()} source_batch on source_batch.id = stock.source_snapshot_id
    where stock.status = 'normal'
      and stock.update_source in ('web_matrix', 'feishu_sheets'${includeAbsent ? ", 'web_matrix_absent', 'feishu_sheets_absent'" : ''}))`
}

export function activeInventorySnapshotsSql(): string {
  return `(select history.* from inventory_snapshots history
    join ${activeShipmentSnapshotsSql()} source_batch on source_batch.id = history.source_snapshot_id
    where history.source in ('web_matrix', 'web_matrix_absent', 'feishu_sheets', 'feishu_sheets_absent')
      and history.superseded_at is null)`
}
