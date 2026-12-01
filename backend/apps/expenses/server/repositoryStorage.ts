import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { ensureColumn } from './repositorySchema.js'
import { migrateBatchFeishuTargets } from './batchFeishuTarget.js'
import { INITIAL_EXPENSES_ITEM_TYPE_OVERRIDES } from './data/initialRuleSnapshot.js'
import type { BatchItem, PdfCornerConfig, PdfExportSettings } from './repositoryTypes.js'

export function initializeRepositoryStorage(db: DatabaseSync, DEFAULT_PDF_CORNER_CONFIG: PdfCornerConfig, DEFAULT_PDF_EXPORT_SETTINGS: PdfExportSettings, now: () => string) {
  db.exec(`
    pragma journal_mode = WAL;
    create table if not exists custom_rule_categories (name text primary key, original_name text, form text not null, keywords_json text not null, required_attachments_json text not null, note text not null, updated_at text not null);
    create unique index if not exists idx_custom_rule_categories_original on custom_rule_categories(original_name) where original_name is not null;
    create table if not exists custom_item_types (key text primary key, original_key text, default_category text not null, keywords_json text not null, context_sensitive integer not null default 0, context_categories_json text not null default '[]', note text not null, updated_at text not null);
    create unique index if not exists idx_custom_item_types_original on custom_item_types(original_key) where original_key is not null;
    create table if not exists expenses_category_keyword_backfills (category_name text primary key, item_type_key text not null);
    create table if not exists expenses_item_type_suppression_backfills (item_type_key text primary key, category_name text not null);
    create table if not exists expenses_audit_logs (id text primary key, actor_auth_user_id text not null, actor_display_name text not null, action text not null, category_name text, summary text not null, created_at text not null);
    create index if not exists idx_expenses_audit_logs_created on expenses_audit_logs(created_at desc, id desc);
    create table if not exists expenses_rule_backups (id text primary key, reason text not null, actor_auth_user_id text not null, actor_display_name text not null, snapshot_json text not null, created_at text not null);
    create index if not exists idx_expenses_rule_backups_created on expenses_rule_backups(created_at desc, id desc);
    create table if not exists expenses_settings (key text primary key, value_json text not null, updated_at text not null, updated_by_auth_user_id text not null);
    create table if not exists expenses_initial_rule_snapshots (version text primary key, applied_at text not null);
    create table if not exists expenses_batches (id text primary key, owner_auth_user_id text not null, title text not null, status text not null default 'draft', created_at text not null, updated_at text not null);
    create index if not exists idx_expenses_batches_owner on expenses_batches(owner_auth_user_id, created_at desc);
    create table if not exists expenses_batch_items (id text primary key, batch_id text not null references expenses_batches(id), kind text not null, original_filename text not null, stored_path text not null, stored_size_bytes integer not null default 0, extracted_text text not null default '', extracted_text_excerpt text not null, matched_item_type_keys_json text not null default '[]', classification_category text, classification_status text not null, paired_item_id text references expenses_batch_items(id), sort_order integer not null, created_at text not null, updated_at text not null);
    create index if not exists idx_expenses_batch_items_batch on expenses_batch_items(batch_id, sort_order);
    create table if not exists expenses_batch_attachments (
      id text primary key,
      batch_id text not null references expenses_batches(id),
      kind text not null check(kind = 'itinerary'),
      original_filename text not null,
      stored_path text not null,
      stored_size_bytes integer not null default 0,
      media_type text not null,
      content_sha256 text not null,
      status text not null default 'active' check(status in ('active', 'deleting')),
      created_at text not null,
      updated_at text not null
    );
    create index if not exists idx_expenses_batch_attachments_batch on expenses_batch_attachments(batch_id, created_at, id);
    create table if not exists expenses_exceptions (id text primary key, batch_id text not null references expenses_batches(id), batch_item_id text not null references expenses_batch_items(id), reason text not null, candidates_json text not null, matched_keywords_json text not null, status text not null default 'open', resolved_category text, apply_as_default integer, resolved_by text, resolved_at text, created_at text not null);
    create index if not exists idx_expenses_exceptions_batch on expenses_exceptions(batch_id, status);
  `)
  db.exec('begin immediate')
  try {
    ensureColumn(db, 'custom_item_types', 'context_categories_json', "context_categories_json text not null default '[]'")
    ensureColumn(db, 'expenses_batch_items', 'stored_size_bytes', 'stored_size_bytes integer not null default 0')
    ensureColumn(db, 'expenses_batch_items', 'extracted_text', "extracted_text text not null default ''")
    ensureColumn(db, 'expenses_batch_items', 'matched_item_type_keys_json', "matched_item_type_keys_json text not null default '[]'")
    ensureColumn(db, 'expenses_batch_items', 'amount_cents', 'amount_cents integer')
    ensureColumn(db, 'expenses_batch_items', 'reimbursement_person', "reimbursement_person text not null default ''")
    ensureColumn(db, 'expenses_batch_items', 'note', "note text not null default ''")
    ensureColumn(db, 'expenses_batch_items', 'media_type', "media_type text not null default 'application/pdf'")
    ensureColumn(db, 'expenses_batch_items', 'content_sha256', "content_sha256 text not null default ''")
    ensureColumn(db, 'expenses_batch_items', 'invoice_identity', 'invoice_identity text')
    ensureColumn(db, 'expenses_batch_items', 'amount_verification_status', "amount_verification_status text not null default 'missing'")
    ensureColumn(db, 'expenses_batch_items', 'invoice_type', 'invoice_type text')
    ensureColumn(db, 'expenses_batch_items', 'tax_amount_cents', 'tax_amount_cents integer')
    ensureColumn(db, 'expenses_batch_items', 'information_confirmed', 'information_confirmed integer not null default 0')
    ensureColumn(db, 'expenses_batch_items', 'recognition_method', "recognition_method text not null default 'none'")
    const uploadSequenceAdded = ensureColumn(db, 'expenses_batch_items', 'upload_sequence', 'upload_sequence integer not null default 1')
    ensureColumn(db, 'expenses_batches', 'pdf_corner_config_json', `pdf_corner_config_json text not null default '${JSON.stringify(DEFAULT_PDF_CORNER_CONFIG)}'`)
    ensureColumn(db, 'expenses_batches', 'last_upload_sequence', 'last_upload_sequence integer not null default 0')
    ensureColumn(db, 'expenses_batches', 'revision_source_submission_id', "revision_source_submission_id text not null default ''")
    ensureColumn(db, 'expenses_batches', 'revision_connection_id', "revision_connection_id text not null default ''")
    ensureColumn(db, 'expenses_batches', 'revision_serial_number', "revision_serial_number text not null default ''")
    ensureColumn(db, 'expenses_batches', 'revision_return_reason', "revision_return_reason text not null default ''")
    ensureColumn(db, 'expenses_batches', 'invoice_approval_groups_json', "invoice_approval_groups_json text not null default '[]'")
    ensureColumn(db, 'expenses_batch_attachments', 'batch_item_id', 'batch_item_id text')
    db.exec('create index if not exists idx_expenses_batch_attachments_item on expenses_batch_attachments(batch_id, batch_item_id, created_at, id)')
    migrateBatchFeishuTargets(db, ensureColumn)
    if (uploadSequenceAdded) {
      db.exec(`
        update expenses_batch_items as item
        set upload_sequence = (
          select count(distinct earlier.created_at)
          from expenses_batch_items as earlier
          where earlier.batch_id = item.batch_id and earlier.created_at <= item.created_at
        )
      `)
    }
    db.exec(`
      update expenses_batches
      set last_upload_sequence = coalesce((
        select max(item.upload_sequence)
        from expenses_batch_items as item
        where item.batch_id = expenses_batches.id
      ), 0)
      where last_upload_sequence < coalesce((
        select max(item.upload_sequence)
        from expenses_batch_items as item
        where item.batch_id = expenses_batches.id
      ), 0)
    `)
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
  db.exec('begin immediate')
  try {
    db.prepare('insert or ignore into expenses_settings (key, value_json, updated_at, updated_by_auth_user_id) values (?, ?, ?, ?)').run('pdf_export', JSON.stringify(DEFAULT_PDF_EXPORT_SETTINGS), now(), 'expenses-system')
    const snapshotVersion = 'expenses-production-2026-07-19'
    const snapshotApplied = db.prepare('select version from expenses_initial_rule_snapshots where version = ?').get(snapshotVersion)
    if (!snapshotApplied) {
      const insertInitialItemType = db.prepare('insert or ignore into custom_item_types (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
      for (const entry of INITIAL_EXPENSES_ITEM_TYPE_OVERRIDES) {
        insertInitialItemType.run(entry.key, entry.original_key ?? null, entry.default_category, JSON.stringify(entry.keywords), Number(entry.context_sensitive), JSON.stringify(entry.context_categories ?? []), entry.note ?? '', now())
      }
      db.prepare('insert into expenses_initial_rule_snapshots (version, applied_at) values (?, ?)').run(snapshotVersion, now())
    }
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
  // Ordinary interrupted exports are safe to release. Initial or returned approvals
  // may have reached Feishu before the process stopped; retain their reservations
  // until the integration reconciles the original submission.
  const hasRevisionTable = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_revisions'").get())
  const hasSubmissionTable = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_submissions'").get())
  const protectedBatches = [
    ...(hasRevisionTable ? ["select batch_id from expenses_feishu_revisions where status in ('processing','unknown','submitted')"] : []),
    ...(hasSubmissionTable ? ["select batch_id from expenses_feishu_submissions where status in ('processing','unknown','submitted')"] : []),
  ]
  db.prepare(`update expenses_batches set status='draft' where status='exporting' ${protectedBatches.length ? `and id not in (${protectedBatches.join(' union ')})` : ''}`).run()
  db.exec('begin immediate')
  try {
    const historicalItineraries = db.prepare(`
      select i.id, i.batch_id, i.paired_item_id, i.classification_status from expenses_batch_items i
      join expenses_batches b on b.id = i.batch_id
      where i.kind = 'itinerary' and i.classification_status <> 'deleting' and b.status = 'draft'
    `).all() as Array<{ id: string; batch_id: string; paired_item_id: string | null; classification_status: BatchItem['classification_status'] }>
    const updateItineraryStatus = db.prepare('update expenses_batch_items set classification_status = ?, updated_at = ? where id = ?')
    const hasOpenException = db.prepare("select id from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' limit 1")
    const retireLegacyUnpairedException = db.prepare("update expenses_exceptions set reason = ?, candidates_json = '[]', matched_keywords_json = '[\"行程单\"]' where batch_id = ? and batch_item_id = ? and status = 'open' and reason in ('找不到唯一匹配的发票，请手动关联', '找不到同名或同金额发票，请手动关联', '关联发票已删除，请重新关联')")
    const insertRetiredItinerary = db.prepare('insert into expenses_exceptions (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    for (const itinerary of historicalItineraries) {
      if (itinerary.paired_item_id) continue
      const updatedAt = now()
      if (itinerary.classification_status !== 'exception') updateItineraryStatus.run('exception', updatedAt, itinerary.id)
      retireLegacyUnpairedException.run('行程单合并功能已停用，请从当前批次删除该行程单', itinerary.batch_id, itinerary.id)
      if (!hasOpenException.get(itinerary.batch_id, itinerary.id)) insertRetiredItinerary.run(randomUUID(), itinerary.batch_id, itinerary.id, '行程单合并功能已停用，请从当前批次删除该行程单', '[]', '["行程单"]', 'open', updatedAt)
    }
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
}
