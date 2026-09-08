import type { Queryable } from '../../server/shared/types.js'
import { upsertInventory } from '../../server/modules/inventory/inventoryService.js'

const fixtureSourceUrl = 'https://fixture.feishu.cn/sheets/sht_inventory_test'

/** Explicit test evidence for a confirmed Sheets batch. Does not bless any
 * stock/history rows unless their IDs are listed by the scenario. */
export async function installCurrentFeishuInventorySource(
  pool: Queryable,
  options: { snapshotId?: string; snapshotDate?: string; inventoryIds?: string[]; historyIds?: string[] } = {},
) {
  let snapshotId = options.snapshotId
  if (!snapshotId) snapshotId = (await pool.query('select id from shipment_schedule_snapshots where is_current = true order by id limit 1')).rows[0]?.id
  snapshotId ??= 'FEISHU-INVENTORY-TEST-BATCH'
  const date = options.snapshotDate ?? '2026-06-01'
  await pool.query(`insert into shipment_schedule_snapshots
    (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, source_document)
    values ($1,$2,2026,'INV-IMPORT-TPL-AASTAR','Feishu test batch','{}'::jsonb,'fixture-feishu',true,$3::jsonb)
    on conflict (id) do update set is_current=true, source_document=excluded.source_document`,
  [snapshotId, date, JSON.stringify({ kind: 'feishu_sheets', sourceUrl: fixtureSourceUrl })])
  await pool.query('update shipment_schedule_snapshots set is_current = false where id <> $1', [snapshotId])
  await pool.query(`insert into feishu_inventory_settings (id, source_url, source_rules, revision, last_snapshot_id)
    values ('default',$1,'{}'::jsonb,'fixture-feishu-revision',$2)
    on conflict (id) do update set source_url=excluded.source_url, last_snapshot_id=excluded.last_snapshot_id`, [fixtureSourceUrl, snapshotId])
  for (const id of options.inventoryIds ?? []) {
    await pool.query("update inventories set source_snapshot_id=$1, update_source='feishu_sheets' where id=$2", [snapshotId, id])
  }
  for (const id of options.historyIds ?? []) {
    await pool.query("update inventory_snapshots set source_snapshot_id=$1, source='feishu_sheets' where id=$2", [snapshotId, id])
  }
  return { snapshotId, sourceUrl: fixtureSourceUrl }
}

/** Prepare a source-owned balance through the same persistence primitive used
 * by the Sheets adapter, without invoking any retired HTTP writer. */
export async function createCurrentFeishuInventoryFixture(pool: Queryable, actorId: string | undefined, input: Record<string, unknown>) {
  const { snapshotId } = await installCurrentFeishuInventorySource(pool)
  return upsertInventory(pool, actorId, { ...input, updateSource: 'feishu_sheets', sourceSnapshotId: snapshotId })
}
