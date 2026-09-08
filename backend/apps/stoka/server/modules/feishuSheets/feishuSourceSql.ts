/** Stoka's only stock/arrival facts are the last confirmed batch of the
 * currently configured Feishu Sheets connection. Legacy rows are retained for
 * audit/backup, but cannot become a fallback when configuration or data is absent.
 * A new source/mapping clears last_snapshot_id and therefore fails closed until
 * its complete workbook has been confirmed. */
export function feishuShipmentSnapshotsSql(): string {
  return `(select batch.* from shipment_schedule_snapshots batch
    join feishu_inventory_settings settings on settings.last_snapshot_id = batch.id
    where batch.is_current = true
      and batch.source_document->>'kind' = 'feishu_sheets'
      and batch.source_document->>'sourceUrl' = settings.source_url)`
}

export function feishuInventoriesSql(includeAbsent = true): string {
  return `(select stock.* from inventories stock
    join ${feishuShipmentSnapshotsSql()} source_batch on source_batch.id = stock.source_snapshot_id
    where stock.status = 'normal' and stock.update_source in ('feishu_sheets'${includeAbsent ? ", 'feishu_sheets_absent'" : ''}))`
}

export function feishuInventorySnapshotsSql(): string {
  return `(select history.* from inventory_snapshots history
    join ${feishuShipmentSnapshotsSql()} source_batch on source_batch.id = history.source_snapshot_id
    where history.source in ('feishu_sheets', 'feishu_sheets_absent') and history.superseded_at is null)`
}
