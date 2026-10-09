import { extractInvoiceIdentity } from './invoiceIdentity.js'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { extname, join } from 'node:path'

import { HttpError } from './httpError.js'
import { extractInvoiceDate } from './invoiceDate.js'
import { recognizeInvoiceTax, type InvoiceType } from './invoiceTax.js'
import { INITIAL_EXPENSES_ITEM_TYPE_OVERRIDES } from './data/initialRuleSnapshot.js'
import { isRailwayElectronicTicketText } from './railwayTicket.js'
import { builtInItemTypeSet, builtInRuleSet, canonicalCategoryName, classify, effectiveItemTypes, effectiveRules, legacyCategoryAliases, RESERVED_CATEGORY_NAMES, REVIEW_DIR, UNREADABLE_DIR, type CustomCategory, type CustomItemType, type RuleSet } from './ruleEngine.js'

export interface AuditActor { authUserId: string; displayName: string }
export interface AuditEntry { id: string; actorAuthUserId: string; actorDisplayName: string; action: string; categoryName: string | null; summary: string; createdAt: string }
export interface RuleBackupSummary { id: string; reason: string; actorAuthUserId: string; actorDisplayName: string; createdAt: string }
export interface RuleBackup extends RuleBackupSummary { snapshot: { categories: CustomCategory[]; item_types: CustomItemType[]; effective_rules: RuleSet } }
export type PdfCornerField = 'sequence' | 'reimbursement_person' | 'category' | 'amount' | 'filename' | 'note' | 'none'
export interface PdfCornerConfig { top_left: PdfCornerField; top_right: PdfCornerField; bottom_left: PdfCornerField; bottom_right: PdfCornerField }
export const DEFAULT_PDF_CORNER_CONFIG: PdfCornerConfig = { top_left: 'sequence', top_right: 'reimbursement_person', bottom_left: 'category', bottom_right: 'amount' }
export type PdfExportField = Exclude<PdfCornerField, 'none' | 'reimbursement_person'> | 'reimbursement_date'
export type PdfCornerSeparator = '/' | '-'
export interface PdfExportSettings { separator: PdfCornerSeparator; fields: PdfExportField[] }
export const DEFAULT_PDF_EXPORT_SETTINGS: PdfExportSettings = {
  separator: '/',
  fields: ['sequence', 'filename', 'category', 'amount'],
}
export interface FeishuBatchRevision {
  sourceSubmissionId: string
  connectionId: string
  serialNumber: string
  returnReason: string
}
export interface Batch { id: string; owner_auth_user_id: string; title: string; status: string; pdf_corner_config: PdfCornerConfig; feishuRevision?: FeishuBatchRevision; created_at: string; updated_at: string }
export interface BatchSummary extends Batch { item_count: number; attachment_count: number }
export interface BatchDeletion { storedPaths: string[] }
export interface WorkbenchDeletion extends BatchDeletion { batchIds: string[] }
export interface BatchItemDeletion { storedPaths: string[] }
export interface BatchRevisionCopy { sourcePath: string; destinationPath: string }
export interface DuplicateWarning { duplicate_of_item_id: string; reason: '文件内容完全相同' | '发票代码和号码相同' | '发票号码相同' }
export type AmountVerificationStatus = 'verified' | 'uppercase_verified' | 'missing' | 'mismatch' | 'manual'
export type RecognitionMethod = 'pdf_text' | 'ocr' | 'none'
export interface BatchItem { id: string; batch_id: string; kind: 'invoice' | 'itinerary'; original_filename: string; stored_size_bytes: number; extracted_text_excerpt: string; matched_item_type_keys: string[]; classification_category: string | null; classification_status: 'auto' | 'confirmed' | 'exception' | 'deleting'; amount_cents: number | null; amount_verification_status: AmountVerificationStatus; invoice_type: InvoiceType; invoice_date?: string | null; tax_amount_cents: number | null; information_confirmed: boolean; media_type: 'application/pdf' | 'image/jpeg' | 'image/png'; recognition_method: RecognitionMethod; requires_manual_review: boolean; note: string; paired_item_id: string | null; sort_order: number; upload_sequence: number; duplicate_warning: DuplicateWarning | null; created_at: string; updated_at: string }
/** Internal-only item shape for reading stored PDFs during server-side export. */
export interface BatchItemForExport extends BatchItem { stored_path: string; reimbursement_person: string; media_type: 'application/pdf' | 'image/jpeg' | 'image/png' }
export interface BatchAttachment { id: string; batch_id: string; kind: 'itinerary'; original_filename: string; stored_size_bytes: number; media_type: 'application/pdf' | 'image/jpeg' | 'image/png'; content_sha256: string; status: 'active' | 'deleting'; created_at: string; updated_at: string }
/** Internal-only attachment shape for file serving and Feishu submission. */
export interface BatchAttachmentForExport extends BatchAttachment { stored_path: string }
export interface BatchException { id: string; batch_id: string; batch_item_id: string; reason: string; candidates: string[]; matched_keywords: string[]; item_type_candidates: Array<{ key: string; default_category: string }>; status: 'open' | 'resolved' | 'dismissed'; resolved_category: string | null; apply_as_default: boolean | null; resolved_by: string | null; resolved_at: string | null; created_at: string }
export interface UploadBatchItem { id: string; kind: 'invoice' | 'itinerary'; originalFilename: string; storedPath: string; storedSizeBytes: number; mediaType: 'application/pdf' | 'image/jpeg' | 'image/png'; recognitionMethod?: RecognitionMethod; contentSha256: string; invoiceIdentity: string | null; extractedText?: string; extractedTextExcerpt: string; matchedItemTypeKeys?: string[]; classificationCategory: string; classificationStatus: 'auto' | 'confirmed' | 'exception'; amountCents?: number | null; amountVerificationStatus?: AmountVerificationStatus; invoiceType?: InvoiceType; taxAmountCents?: number | null; /** Accepted from legacy internal callers but intentionally ignored. */ reimbursementPerson?: string; exception?: { reason: string; candidates: string[]; matchedKeywords: string[] } }
export interface UploadBatchAttachment { id: string; kind: 'itinerary'; originalFilename: string; storedPath: string; storedSizeBytes: number; mediaType: 'application/pdf' | 'image/jpeg' | 'image/png'; contentSha256: string }
export interface Repository {
  close(): void; checkHealth(): void; checkMutableBatch(batchId: string, ownerAuthUserId: string): void; customCategories(): CustomCategory[]; itemTypes(): CustomItemType[]; effectiveRules(): RuleSet; effectiveItemTypes(): RuleSet['item_types']; saveCategory(input: unknown, actor: AuditActor): CustomCategory; deleteCategory(name: string, actor: AuditActor): void; replaceCustomRules(input: unknown, actor: AuditActor): { categories: CustomCategory[]; item_types: CustomItemType[] }; saveItemType(input: unknown, actor: AuditActor): CustomItemType; deleteItemType(key: string, actor: AuditActor): void; listRuleBackups(): RuleBackupSummary[]; getRuleBackup(id: string): RuleBackup | undefined; listAudit(actions?: ReadonlySet<string>): AuditEntry[]
  reclassifyRuleAffectedInvoices(actor: AuditActor, trigger?: 'rule-change' | 'startup'): number
  recalculateOpenBatchAmounts(recognize: (text: string) => { amountCents: number | null; status: Exclude<AmountVerificationStatus, 'manual'> }, actor: AuditActor): number
  getPdfExportSettings(): PdfExportSettings; updatePdfExportSettings(input: unknown, actor: AuditActor): PdfExportSettings
  refreshBatchItemRecognition(batchId: string, itemId: string, input: { recognitionMethod: RecognitionMethod; extractedText: string; invoiceIdentity?: string | null; amountCents: number | null; amountVerificationStatus: Exclude<AmountVerificationStatus, 'manual'>; invoiceType: InvoiceType; taxAmountCents: number | null }, actor: AuditActor): void
  rerecognizeBatchItem(batchId: string, itemId: string, input: { recognitionMethod: RecognitionMethod; extractedText: string; invoiceIdentity?: string | null; matchedItemTypeKeys: string[]; classificationCategory: string; amountCents: number | null; amountVerificationStatus: Exclude<AmountVerificationStatus, 'manual'>; invoiceType: InvoiceType; taxAmountCents: number | null }, actor: AuditActor): BatchItem
  createBatch(title: unknown, actor: AuditActor): Batch; updateBatchPdfCorners(batchId: string, input: unknown, actor: AuditActor): Batch; listBatches(ownerAuthUserId: string): BatchSummary[]; getBatch(id: string, ownerAuthUserId: string): Batch | undefined; getBatchDetail(id: string, ownerAuthUserId: string): { batch: BatchSummary; items: BatchItem[]; attachments: BatchAttachment[]; exceptions: BatchException[] } | undefined; getBatchExportDetail(id: string, ownerAuthUserId: string): { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] } | undefined; beginBatchExport(batchId: string, ownerAuthUserId: string): { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] }; releaseBatchExport(batchId: string, ownerAuthUserId: string): void; markBatchSubmitted(batchId: string, ownerAuthUserId: string): void; beginWorkbenchDeletion(actor: AuditActor): WorkbenchDeletion; deleteMarkedWorkbench(batchIds: string[], actor: AuditActor): void; beginBatchDeletion(batchId: string, actor: AuditActor): BatchDeletion; deleteMarkedBatch(batchId: string, actor: AuditActor): void; deleteBatch(batchId: string, actor: AuditActor): { storedPaths: string[] }; beginBatchItemDeletion(batchId: string, itemId: string, actor: AuditActor): BatchItemDeletion; deleteMarkedBatchItem(batchId: string, itemId: string, actor: AuditActor): void; addBatchUpload(batchId: string, ownerAuthUserId: string, items: UploadBatchItem[], attachments: UploadBatchAttachment[], actor: AuditActor): { items: BatchItem[]; attachments: BatchAttachment[]; exceptions: BatchException[] }; addBatchItems(batchId: string, ownerAuthUserId: string, items: UploadBatchItem[], actor: AuditActor): { items: BatchItem[]; exceptions: BatchException[] }; addBatchAttachments(batchId: string, ownerAuthUserId: string, attachments: UploadBatchAttachment[], actor: AuditActor): BatchAttachment[]; beginBatchAttachmentDeletion(batchId: string, attachmentId: string, actor: AuditActor): BatchAttachmentForExport; deleteMarkedBatchAttachment(batchId: string, attachmentId: string, actor: AuditActor): void; updateBatchItem(batchId: string, itemId: string, input: unknown, actor: AuditActor): { item: BatchItem; resolvedException: BatchException | null }; reclassifyBatchItems(batchId: string, input: unknown, actor: AuditActor): { batch: Batch; items: BatchItem[]; exceptions: BatchException[] }; reorderBatchItems(batchId: string, order: unknown, actor: AuditActor): BatchItem[]; resolveBatchException(batchId: string, exceptionId: string, input: unknown, actor: AuditActor): { item: BatchItem; exception: BatchException }; recordBatchExport(batchId: string, ownerAuthUserId: string, type: 'xlsx' | 'pdf', actor: AuditActor): void; recordBatchFeishuSubmission(batchId: string, ownerAuthUserId: string, instanceCode: string, actor: AuditActor, connectionId?: string): void
  prepareBatchRevision(sourceBatchId: string, revisionBatchId: string, destinationDirectory: string, revision: FeishuBatchRevision, actor: AuditActor): { batchId: string; copies: BatchRevisionCopy[] }
  finalizeBatchRevision(batchId: string, actor: AuditActor): Batch
  abortBatchRevision(batchId: string, actor: AuditActor): void
  recordBatchFeishuResubmission(batchId: string, ownerAuthUserId: string, sourceSubmissionId: string, instanceCode: string, taskId: string, actor: AuditActor, connectionId: string): void
  markBatchSubmissionUnknown(batchId: string, ownerAuthUserId: string): void
  releaseBatchSubmissionUnknown(batchId: string, ownerAuthUserId: string): void
  markBatchResubmissionUnknown(batchId: string, ownerAuthUserId: string, actor: AuditActor): void
}

interface CustomCategoryRow { name: string; original_name: string | null; form: string; keywords_json: string; required_attachments_json: string; note: string; updated_at: string }
interface CustomItemTypeRow { key: string; original_key: string | null; default_category: string; keywords_json: string; context_sensitive: number; context_categories_json: string; note: string; updated_at: string }
interface AuditRow { id: string; actor_auth_user_id: string; actor_display_name: string; action: string; category_name: string | null; summary: string; created_at: string }
interface BatchRow { id: string; owner_auth_user_id: string; title: string; status: string; pdf_corner_config_json: string; last_upload_sequence: number; revision_source_submission_id: string; revision_connection_id: string; revision_serial_number: string; revision_return_reason: string; created_at: string; updated_at: string }
interface BatchSummaryRow extends BatchRow { item_count: number; attachment_count: number }
interface BatchItemRow extends Omit<BatchItemForExport, 'duplicate_warning' | 'matched_item_type_keys' | 'invoice_type'> { invoice_type: InvoiceType | null; extracted_text: string; matched_item_type_keys_json: string; content_sha256: string; invoice_identity: string | null }
type BatchAttachmentRow = BatchAttachmentForExport
interface BatchExceptionRow { id: string; batch_id: string; batch_item_id: string; reason: string; candidates_json: string; matched_keywords_json: string; status: 'open' | 'resolved' | 'dismissed'; resolved_category: string | null; apply_as_default: number | null; resolved_by: string | null; resolved_at: string | null; created_at: string }
const forbiddenName = /[\\/:]/
const baseRules = builtInRuleSet()
const baseByName = new Map(baseRules.categories.map((category) => [category.name, category]))
const baseItemTypes = builtInItemTypeSet()
const baseItemTypeByKey = new Map(baseItemTypes.map((itemType) => [itemType.key, itemType]))
export const MAX_BATCH_ITEM_COUNT = 100
export const MAX_BATCH_ATTACHMENT_COUNT = 20
export const MAX_BATCH_STORED_BYTES = 80 * 1024 * 1024
export const MAX_USER_BATCH_COUNT = 3
export const MAX_CUSTOM_CATEGORY_COUNT = 500
export const MAX_USER_STORED_BYTES = MAX_BATCH_STORED_BYTES * 6
export const DELETED_ITEM_TYPE_NOTE = '用户删除：停用制度开票项目'
const RULE_RECLASSIFICATION_PENDING_KEY = 'rule_reclassification_pending'

function now() { return new Date().toISOString() }
function plainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function stableKeywords(value: unknown): string[] {
  const raw = typeof value === 'string' ? value.split(/[，,、\n]+/) : Array.isArray(value) ? value : []
  const result: string[] = []
  for (const word of raw) { if (typeof word === 'string' && word.trim() && !result.includes(word.trim())) result.push(word.trim()) }
  return result
}
function stringList(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [] }
function rowToCustom(row: CustomCategoryRow): CustomCategory { return { ...(row.original_name ? { original_name: row.original_name } : {}), name: row.name, form: row.form, required_attachments: JSON.parse(row.required_attachments_json) as string[], note: row.note } }
function rowToCustomItemType(row: CustomItemTypeRow): CustomItemType { return { ...(row.original_key ? { original_key: row.original_key } : {}), key: row.key, default_category: row.default_category, keywords: JSON.parse(row.keywords_json) as string[], context_sensitive: Boolean(row.context_sensitive), context_categories: stringList(JSON.parse(row.context_categories_json)), note: row.note } }
function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const columns = db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>
  if (columns.some((entry) => entry.name === column)) return false
  db.exec(`alter table ${table} add column ${definition}`)
  return true
}

export function createRepository({ sqlitePath }: { sqlitePath: string }): Repository {
  const db = new DatabaseSync(sqlitePath)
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
  const readCustom = () => (db.prepare('select * from custom_rule_categories order by rowid').all() as unknown as CustomCategoryRow[]).map(rowToCustom)
  const readItemTypes = () => (db.prepare('select * from custom_item_types order by rowid').all() as unknown as CustomItemTypeRow[]).map(rowToCustomItemType)
  const rowToRuleBackupSummary = (row: { id: string; reason: string; actor_auth_user_id: string; actor_display_name: string; created_at: string }): RuleBackupSummary => ({ id: row.id, reason: row.reason, actorAuthUserId: row.actor_auth_user_id, actorDisplayName: row.actor_display_name, createdAt: row.created_at })
  const readCategoryAliases = () => legacyCategoryAliases(readCustom())
  const readEffectiveRules = () => {
    const customCategories = readCustom()
    const categoryAliases = legacyCategoryAliases(customCategories)
    const renamedCategories = new Map(customCategories.filter((category) => Boolean(category.original_name && baseByName.has(category.original_name))).map((category) => [category.original_name!, category.name]))
    const rules = effectiveRules(customCategories)
    rules.item_types = effectiveItemTypes(readItemTypes(), categoryAliases).map((itemType) => ({ ...itemType, default_category: renamedCategories.get(itemType.default_category) ?? itemType.default_category, ...(itemType.context_categories ? { context_categories: itemType.context_categories.map((category) => renamedCategories.get(category) ?? category) } : {}) }))
    return rules
  }
  const writeAudit = (actor: AuditActor, action: string, categoryName: string | null, summary: string) => db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, action, categoryName, summary, now())
  const writeRuleBackup = (actor: AuditActor, reason: string): RuleBackupSummary => {
    const id = randomUUID()
    const createdAt = now()
    const snapshot = { categories: readCustom(), item_types: readItemTypes(), effective_rules: readEffectiveRules() }
    db.prepare('insert into expenses_rule_backups (id, reason, actor_auth_user_id, actor_display_name, snapshot_json, created_at) values (?, ?, ?, ?, ?, ?)').run(id, reason, actor.authUserId, actor.displayName, JSON.stringify(snapshot), createdAt)
    return { id, reason, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName, createdAt }
  }
  const markRuleReclassificationPending = (actor: AuditActor) => db.prepare(`
    insert into expenses_settings (key, value_json, updated_at, updated_by_auth_user_id)
    values (?, 'true', ?, ?)
    on conflict(key) do update set value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by_auth_user_id = excluded.updated_by_auth_user_id
  `).run(RULE_RECLASSIFICATION_PENDING_KEY, now(), actor.authUserId)
  const ruleReclassificationPending = () => Boolean(db.prepare('select 1 from expenses_settings where key = ? limit 1').get(RULE_RECLASSIFICATION_PENDING_KEY))
  const readPdfCornerConfig = (value: string): PdfCornerConfig => {
    try {
      const parsed = JSON.parse(value) as Partial<PdfCornerConfig>
      return { ...DEFAULT_PDF_CORNER_CONFIG, ...parsed }
    } catch { return { ...DEFAULT_PDF_CORNER_CONFIG } }
  }
  const rowToBatch = (row: BatchRow): Batch => {
    return {
      id: row.id,
      owner_auth_user_id: row.owner_auth_user_id,
      title: row.title,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      pdf_corner_config: readPdfCornerConfig(row.pdf_corner_config_json),
      ...(row.revision_source_submission_id ? {
        feishuRevision: {
          sourceSubmissionId: row.revision_source_submission_id,
          connectionId: row.revision_connection_id,
          serialNumber: row.revision_serial_number,
          returnReason: row.revision_return_reason,
        },
      } : {}),
    }
  }
  const rowToBatchSummary = (row: BatchSummaryRow): BatchSummary => ({ ...rowToBatch(row), item_count: row.item_count, attachment_count: row.attachment_count })
  const rowToBatchItem = (row: BatchItemRow): BatchItem => {
    const item = { ...row }
    const matchedItemTypeKeys = stringList(JSON.parse(item.matched_item_type_keys_json))
    const recognizedTax = !item.invoice_type || (item.invoice_type === '增值税专用发票' && item.tax_amount_cents === null)
      ? recognizeInvoiceTax(item.extracted_text, item.amount_cents)
      : null
    const invoiceType = item.invoice_type ?? recognizedTax!.invoiceType
    const taxAmountCents = invoiceType === '增值税专用发票' ? item.tax_amount_cents ?? recognizedTax?.taxAmountCents ?? null : null
    Reflect.deleteProperty(item, 'stored_path')
    Reflect.deleteProperty(item, 'extracted_text')
    Reflect.deleteProperty(item, 'matched_item_type_keys_json')
    Reflect.deleteProperty(item, 'content_sha256')
    Reflect.deleteProperty(item, 'invoice_identity')
    Reflect.deleteProperty(item, 'reimbursement_person')
    return { ...item, invoice_type: invoiceType, invoice_date: extractInvoiceDate(row.extracted_text), tax_amount_cents: taxAmountCents, matched_item_type_keys: matchedItemTypeKeys, information_confirmed: Boolean(item.information_confirmed), requires_manual_review: item.recognition_method !== 'pdf_text', duplicate_warning: null } as BatchItem
  }
  const withDuplicateWarnings = (rows: BatchItemRow[]): BatchItem[] => {
    const hashes = new Map<string, string>(); const identities = new Map<string, string>()
    return rows.map((row) => {
      const identity = row.invoice_identity
      const duplicateOfIdentity = row.kind === 'invoice' && identity ? identities.get(identity) : undefined
      const duplicateOfHash = row.kind === 'invoice' && row.content_sha256 ? hashes.get(row.content_sha256) : undefined
      const item = rowToBatchItem(row)
      if (row.kind === 'invoice' && row.content_sha256 && !hashes.has(row.content_sha256)) hashes.set(row.content_sha256, row.id)
      if (row.kind === 'invoice' && identity && !identities.has(identity)) identities.set(identity, row.id)
      return { ...item, duplicate_warning: duplicateOfIdentity ? { duplicate_of_item_id: duplicateOfIdentity, reason: identity?.startsWith('digital:') ? '发票号码相同' as const : '发票代码和号码相同' as const } : duplicateOfHash ? { duplicate_of_item_id: duplicateOfHash, reason: '文件内容完全相同' } : null }
    })
  }
  const withDuplicateWarningsForExport = (rows: BatchItemRow[]): BatchItemForExport[] => {
    const warningById = new Map(withDuplicateWarnings(rows).map((item) => [item.id, item.duplicate_warning]))
    return rows.map((row) => {
      const recognizedTax = !row.invoice_type || (row.invoice_type === '增值税专用发票' && row.tax_amount_cents === null)
        ? recognizeInvoiceTax(row.extracted_text, row.amount_cents)
        : null
      const invoiceType = row.invoice_type ?? recognizedTax!.invoiceType
      return { ...row, invoice_type: invoiceType, invoice_date: extractInvoiceDate(row.extracted_text), tax_amount_cents: invoiceType === '增值税专用发票' ? row.tax_amount_cents ?? recognizedTax?.taxAmountCents ?? null : null, matched_item_type_keys: stringList(JSON.parse(row.matched_item_type_keys_json)), information_confirmed: Boolean(row.information_confirmed), requires_manual_review: row.recognition_method !== 'pdf_text', duplicate_warning: warningById.get(row.id) ?? null }
    })
  }
  const matchedItemTypeCandidates = (item: BatchItemRow) => {
    const matchedKeys = new Set(stringList(JSON.parse(item.matched_item_type_keys_json)))
    return effectiveItemTypes(readItemTypes(), readCategoryAliases()).filter((itemType) => matchedKeys.has(itemType.key)).map((itemType) => ({ key: itemType.key, default_category: itemType.default_category }))
  }
  const rowToBatchException = (row: BatchExceptionRow, item?: BatchItemRow): BatchException => ({ id: row.id, batch_id: row.batch_id, batch_item_id: row.batch_item_id, reason: row.reason, candidates: stringList(JSON.parse(row.candidates_json)), matched_keywords: stringList(JSON.parse(row.matched_keywords_json)), item_type_candidates: item ? matchedItemTypeCandidates(item) : [], status: row.status, resolved_category: row.resolved_category, apply_as_default: row.apply_as_default === null ? null : Boolean(row.apply_as_default), resolved_by: row.resolved_by, resolved_at: row.resolved_at, created_at: row.created_at })
  const readBatch = (id: string, ownerAuthUserId: string) => db.prepare('select * from expenses_batches where id = ? and owner_auth_user_id = ?').get(id, ownerAuthUserId) as unknown as BatchRow | undefined
  const readBatchItems = (batchId: string) => (db.prepare('select * from expenses_batch_items where batch_id = ? order by sort_order, created_at, id').all(batchId) as unknown as BatchItemRow[])
  const readBatchAttachments = (batchId: string) => (db.prepare('select * from expenses_batch_attachments where batch_id = ? order by created_at, id').all(batchId) as unknown as BatchAttachmentRow[])
  const readBatchExceptions = (batchId: string) => (db.prepare("select * from expenses_exceptions where batch_id = ? and status in ('open', 'resolved') order by created_at, id").all(batchId) as unknown as BatchExceptionRow[])
  const publicAttachment = (row: BatchAttachmentRow): BatchAttachment => {
    const attachment = { ...row }
    Reflect.deleteProperty(attachment, 'stored_path')
    return attachment
  }

  db.exec('begin immediate')
  try {
    const legacyRows = db.prepare('select * from custom_rule_categories order by rowid').all() as unknown as CustomCategoryRow[]
    const existingKeys = new Set((db.prepare('select key from custom_item_types').all() as Array<{ key: string }>).map((row) => row.key))
    const backfillKey = db.prepare('select item_type_key from expenses_category_keyword_backfills where category_name = ?')
    const rememberBackfill = db.prepare('insert or ignore into expenses_category_keyword_backfills (category_name, item_type_key) values (?, ?)')
    const suppressionBackfillKey = db.prepare('select item_type_key from expenses_item_type_suppression_backfills where item_type_key = ?')
    const rememberSuppressionBackfill = db.prepare('insert or ignore into expenses_item_type_suppression_backfills (item_type_key, category_name) values (?, ?)')
    const insert = db.prepare('insert or ignore into custom_item_types (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    for (const row of legacyRows) {
      let keywords: string[] = []
      try { keywords = stableKeywords(JSON.parse(row.keywords_json)) } catch { keywords = stableKeywords(row.keywords_json) }
      const overriddenBuiltInCategory = baseByName.has(row.original_name ?? row.name) ? row.original_name ?? row.name : undefined
      if (overriddenBuiltInCategory) {
        for (const itemType of baseItemTypes.filter((entry) => entry.default_category === overriddenBuiltInCategory)) {
          // Legacy category keywords replaced the bundled category rule. Empty keyword overrides
          // deliberately suppress those bundled item types while the migrated entry below owns
          // the legacy keywords. Record completion even when an existing user adjustment wins,
          // so the one-time migration is never silently repeated on the next startup.
          if (!suppressionBackfillKey.get(itemType.key)) {
            insert.run(itemType.key, itemType.key, row.name, '[]', Number(itemType.context_sensitive), JSON.stringify(itemType.context_categories ?? []), '从旧版分类关键词迁移：替代原有关键词', now())
            rememberSuppressionBackfill.run(itemType.key, row.name)
          }
        }
      }
      if (!keywords.length) continue
      const known = backfillKey.get(row.name) as { item_type_key: string } | undefined
      if (known) continue
      let key = row.name
      if (baseItemTypeByKey.has(key) || existingKeys.has(key)) {
        key = `${row.name}-迁移关键词`
        for (let suffix = 2; baseItemTypeByKey.has(key) || existingKeys.has(key); suffix += 1) key = `${row.name}-迁移关键词-${suffix}`
      }
      insert.run(key, null, row.name, JSON.stringify(keywords), 0, '[]', '从旧版分类关键词迁移', now())
      rememberBackfill.run(row.name, key)
      existingKeys.add(key)
    }
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }

  function validateCategory(input: unknown, existing: CustomCategory[], forImport = false): CustomCategory {
    if (!plainObject(input)) throw new HttpError(400, '规则数据无效')
    const originalInput = typeof input.original_name === 'string' ? input.original_name.trim() : ''
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 60 || forbiddenName.test(name)) throw new HttpError(400, '分类名称不能为空、不能超过 60 字，也不能包含 / \\ :。')
    if (RESERVED_CATEGORY_NAMES.has(name)) throw new HttpError(400, '该名称是程序保留目录名，请使用其他分类名称。')
    if (!originalInput && canonicalCategoryName(name) !== name) throw new HttpError(400, `“${name}”是已停用的旧分类，请使用“${canonicalCategoryName(name)}”。`)
    const original = originalInput || name
    const currentEffective = effectiveRules(existing).categories.map((category) => category.name)
    if (currentEffective.includes(name) && name !== original) throw new HttpError(400, '分类名称已存在。')
    const base = baseByName.get(original)
    const form = typeof input.form === 'string' && input.form.trim() ? input.form.trim() : base?.form || '费用报销'
    const required = forImport ? stringList(input.required_attachments) : base?.required_attachments || []
    return { original_name: base || originalInput ? original : name, name, form, required_attachments: required, note: typeof input.note === 'string' ? input.note.trim() : '' }
  }

  function validateItemType(input: unknown, existing: CustomItemType[], categoryNames = new Set(effectiveRules(readCustom()).categories.map((category) => category.name)), allowBundledSuppression = false, categoryAliases = readCategoryAliases()): CustomItemType {
    if (!plainObject(input)) throw new HttpError(400, '开票项目数据无效')
    const originalInput = typeof input.original_key === 'string' ? input.original_key.trim() : ''
    const key = typeof input.key === 'string' ? input.key.trim() : ''
    const unchangedBundledKey = baseItemTypeByKey.has(originalInput || key) && key === (originalInput || key)
    if (!key || key.length > 60 || (forbiddenName.test(key) && !unchangedBundledKey)) throw new HttpError(400, '开票项目名称不能为空、不能超过 60 字，也不能包含 / \\ :。')
    if (originalInput && baseItemTypeByKey.has(originalInput) && key !== originalInput) throw new HttpError(400, '该开票项目名称不能修改；可以修改关键词或新建开票项目。')
    const original = originalInput || key
    const currentEffective = effectiveItemTypes(existing, categoryAliases).map((itemType) => itemType.key)
    if (currentEffective.includes(key) && key !== original) throw new HttpError(400, '开票项目名称已存在。')
    const defaultCategory = typeof input.default_category === 'string' ? canonicalCategoryName(input.default_category.trim(), categoryAliases) : ''
    if (!defaultCategory) throw new HttpError(400, '默认分类必须是当前有效费用类别。')
    const keywords = stableKeywords(input.keywords)
    if (!keywords.length && !(allowBundledSuppression && baseItemTypeByKey.has(original))) throw new HttpError(400, '请至少填写一个开票项目关键词。')
    if (input.context_sensitive !== undefined && typeof input.context_sensitive !== 'boolean') throw new HttpError(400, 'context_sensitive 必须是布尔值。')
    const existingEntry = existing.find((entry) => entry.key === original || (entry.original_key || entry.key) === original)
    const fallbackContexts = (baseItemTypeByKey.get(original)?.context_categories ?? existingEntry?.context_categories ?? []).map((category) => canonicalCategoryName(category, categoryAliases))
    if (input.context_categories !== undefined && (!Array.isArray(input.context_categories) || !input.context_categories.every((category) => typeof category === 'string'))) throw new HttpError(400, 'context_categories 必须是费用类别名称数组。')
    const contextCategories = input.context_categories === undefined
      ? fallbackContexts
      : [...new Set((input.context_categories as string[]).map((category) => canonicalCategoryName(category.trim(), categoryAliases)).filter(Boolean))]
    if (contextCategories.some((category) => !categoryNames.has(category))) throw new HttpError(400, 'context_categories 只能包含当前有效费用类别。')
    return { original_key: baseItemTypeByKey.has(original) || originalInput ? original : key, key, default_category: defaultCategory, keywords, context_sensitive: typeof input.context_sensitive === 'boolean' ? input.context_sensitive : false, context_categories: contextCategories, note: typeof input.note === 'string' ? input.note.trim() : '' }
  }

  function assertDefaultCategory(defaultCategory: string) {
    if (!effectiveRules(readCustom()).categories.some((category) => category.name === defaultCategory)) throw new HttpError(400, '默认分类必须是当前有效费用类别。')
  }
  function insertItemType(entry: CustomItemType) {
    db.prepare('delete from custom_item_types where key = ? or coalesce(original_key, key) = ?').run(entry.key, entry.original_key || entry.key)
    db.prepare('insert into custom_item_types (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(entry.key, entry.original_key ?? null, entry.default_category, JSON.stringify(entry.keywords), Number(entry.context_sensitive), JSON.stringify(entry.context_categories ?? []), entry.note ?? '', now())
  }
  function itemTypeMoveEntry(key: string, defaultCategory: string, current = readItemTypes(), contextCategories?: string[]): CustomItemType {
    const existing = effectiveItemTypes(current, readCategoryAliases()).find((itemType) => itemType.key === key)
    if (!existing) throw new HttpError(404, '未找到该开票项目。')
    const custom = current.find((itemType) => itemType.key === key || (itemType.original_key || itemType.key) === key)
    return { ...(custom?.original_key ? { original_key: custom.original_key } : baseItemTypeByKey.has(key) ? { original_key: key } : {}), key: existing.key, default_category: defaultCategory, keywords: existing.keywords, context_sensitive: existing.context_sensitive, context_categories: contextCategories ?? existing.context_categories ?? [], note: existing.note || '' }
  }
  function validateBatchTitle(input: unknown): string {
    if (input === undefined) return '未命名报销批次'
    if (typeof input !== 'string') throw new HttpError(400, 'title 必须是文本')
    const title = input.trim()
    if (!title || title.length > 120) throw new HttpError(400, '批次名称不能为空且不能超过 120 字')
    return title
  }
  function validateCategoryName(input: unknown): string {
    if (typeof input !== 'string') throw new HttpError(400, 'classification_category 必须是文本')
    const category = input.trim()
    if (!category || category.length > 60) throw new HttpError(400, '分类不能为空且不能超过 60 字')
    assertDefaultCategory(category)
    return category
  }
  function validatePdfCornerConfig(input: unknown): PdfCornerConfig {
    if (!plainObject(input)) throw new HttpError(400, 'PDF 四角信息配置无效')
    const allowed = new Set<PdfCornerField>(['sequence', 'reimbursement_person', 'category', 'amount', 'filename', 'note', 'none'])
    const result = {} as PdfCornerConfig
    for (const key of ['top_left', 'top_right', 'bottom_left', 'bottom_right'] as const) {
      const value = input[key]
      if (typeof value !== 'string' || !allowed.has(value as PdfCornerField)) throw new HttpError(400, 'PDF 四角信息只能选择序号、报销人、类目、金额、文件名、备注或不显示')
      result[key] = value as PdfCornerField
    }
    return result
  }
  function validatePdfExportSettings(input: unknown): PdfExportSettings {
    if (!plainObject(input)) throw new HttpError(400, 'PDF 导出设置无效')
    const allowed = new Set<PdfExportField>(['sequence', 'reimbursement_date', 'category', 'amount', 'filename', 'note'])
    const legacySeparator = plainObject(input.top_left) ? input.top_left.separator : undefined
    const separator = input.separator ?? legacySeparator
    if (separator !== '/' && separator !== '-') throw new HttpError(400, 'PDF 导出设置必须提供统一分隔符')
    const legacyFields = ['top_left', 'top_right', 'bottom_left', 'bottom_right'].flatMap((key) => {
      const selection = input[key]
      return plainObject(selection) && Array.isArray(selection.fields) ? selection.fields : []
    })
    const rawFields = Array.isArray(input.fields) ? input.fields : legacyFields
    if (rawFields.length > allowed.size) throw new HttpError(400, 'PDF 信息栏最多选择 6 项信息')
    const fields = rawFields.map((field) => {
      if (typeof field !== 'string' || !allowed.has(field as PdfExportField)) throw new HttpError(400, 'PDF 信息栏只能选择序号、报销日期、类目、金额、文件名或备注')
      return field as PdfExportField
    })
    const uniqueFields = [...new Set(fields)]
    if (uniqueFields.length !== fields.length && Array.isArray(input.fields)) throw new HttpError(400, 'PDF 信息栏不能重复选择相同信息')
    return { separator, fields: uniqueFields }
  }
  function requireOwnedBatch(batchId: string, ownerAuthUserId: string): BatchRow {
    const batch = readBatch(batchId, ownerAuthUserId)
    if (!batch) throw new HttpError(404, '未找到该批次')
    return batch
  }
  function requireMutableBatch(batchId: string, ownerAuthUserId: string): BatchRow {
    const batch = requireOwnedBatch(batchId, ownerAuthUserId)
    if (batch.status === 'deleting') throw new HttpError(409, '该报销批次正在删除，请稍后重试。')
    if (batch.status === 'submit_unknown') throw new HttpError(409, '飞书提交结果待确认，请核对回执。')
    if (batch.status === 'exporting') throw new HttpError(409, '该报销批次正在导出，请稍后重试。')
    if (batch.status === 'submitted') throw new HttpError(409, '该报销审批已提交，只能从审批进展中查看。')
    if (batch.status === 'copying') throw new HttpError(409, '退回审批修订正在准备，请稍后重试。')
    if (batch.status === 'resubmit_unknown') throw new HttpError(409, '退回审批的重提结果仍在确认中，当前修改稿已锁定。')
    const deletingItem = db.prepare("select id from expenses_batch_items where batch_id = ? and classification_status = 'deleting' limit 1").get(batchId)
    if (deletingItem) throw new HttpError(409, '该报销批次有发票正在删除，请稍后重试。')
    const deletingAttachment = db.prepare("select id from expenses_batch_attachments where batch_id = ? and status = 'deleting' limit 1").get(batchId)
    if (deletingAttachment) throw new HttpError(409, '该报销批次有行程单正在删除，请稍后重试。')
    return batch
  }
  function touchBatch(batchId: string) {
    const row = db.prepare('select updated_at from expenses_batches where id = ?').get(batchId) as { updated_at: string } | undefined
    const timestamp = now()
    const next = row && timestamp <= row.updated_at ? new Date(new Date(row.updated_at).getTime() + 1).toISOString() : timestamp
    db.prepare('update expenses_batches set updated_at = ? where id = ?').run(next, batchId)
  }
  function findDefaultableItemType(item: BatchItemRow, itemTypeKey?: string): string {
    const matches = matchedItemTypeCandidates(item).map((itemType) => itemType.key)
    if (itemTypeKey) {
      if (!matches.includes(itemTypeKey)) throw new HttpError(400, '所选开票项目未命中该票据，不能设为默认分类。')
      return itemTypeKey
    }
    if (!matches.length) throw new HttpError(400, '无法从该票据确定开票项目，不能设为默认分类。')
    if (matches.length > 1) throw new HttpError(400, '该票据同时命中多个开票项目，请明确指定 itemTypeKey 后再设为默认分类。')
    return matches[0]!
  }
  function saveExceptionResolution(exception: BatchExceptionRow, category: string | null, applyAsDefault: boolean, actor: AuditActor) {
    const resolvedAt = now()
    db.prepare("update expenses_exceptions set status = 'resolved', resolved_category = ?, apply_as_default = ?, resolved_by = ?, resolved_at = ? where id = ? and status = 'open'").run(category, Number(applyAsDefault), actor.authUserId, resolvedAt, exception.id)
    return db.prepare('select * from expenses_exceptions where id = ?').get(exception.id) as unknown as BatchExceptionRow
  }
  function saveBatchUpload(batchId: string, ownerAuthUserId: string, uploadItems: UploadBatchItem[], uploadAttachments: UploadBatchAttachment[], actor: AuditActor) {
    if (!uploadItems.length && !uploadAttachments.length) throw new HttpError(400, '请至少上传一个发票或行程单文件')
    if (uploadItems.length > MAX_BATCH_ITEM_COUNT) throw new HttpError(400, `请上传不超过 ${MAX_BATCH_ITEM_COUNT} 个发票文件`)
    if (uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `请上传不超过 ${MAX_BATCH_ATTACHMENT_COUNT} 个行程单文件`)
    if (uploadItems.some((item) => item.kind !== 'invoice')) throw new HttpError(400, '行程单不能进入发票队列')
    if (uploadAttachments.some((attachment) => attachment.kind !== 'itinerary')) throw new HttpError(400, '这里只能保存出租车票行程单附件')
    const allSizes = [...uploadItems.map((item) => item.storedSizeBytes), ...uploadAttachments.map((attachment) => attachment.storedSizeBytes)]
    if (allSizes.some((size) => !Number.isSafeInteger(size) || size < 0)) throw new HttpError(400, '上传文件大小无效')
    db.exec('begin immediate')
    try {
      const batch = requireMutableBatch(batchId, ownerAuthUserId)
      const existingItems = readBatchItems(batchId)
      const existingAttachments = readBatchAttachments(batchId)
      if (existingItems.length + uploadItems.length > MAX_BATCH_ITEM_COUNT) throw new HttpError(400, `该报销批次最多只能保存 ${MAX_BATCH_ITEM_COUNT} 个发票文件`)
      if (existingAttachments.length + uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_BATCH_ATTACHMENT_COUNT} 个行程单附件`)
      const addedBytes = allSizes.reduce((sum, size) => sum + size, 0)
      const batchBytes = existingItems.reduce((sum, item) => sum + item.stored_size_bytes, 0) + existingAttachments.reduce((sum, attachment) => sum + attachment.stored_size_bytes, 0)
      if (batchBytes + addedBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
      const userItemBytes = (db.prepare('select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
      const userAttachmentBytes = (db.prepare('select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
      if (userItemBytes + userAttachmentBytes + addedBytes > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请联系管理员清理历史批次后再上传。`)
      const createdAt = now()
      if (uploadItems.length) {
        const uploadSequence = batch.last_upload_sequence + 1
        const insertItem = db.prepare('insert into expenses_batch_items (id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, recognition_method, content_sha256, invoice_identity, extracted_text, extracted_text_excerpt, matched_item_type_keys_json, classification_category, classification_status, amount_cents, amount_verification_status, invoice_type, tax_amount_cents, information_confirmed, note, paired_item_id, sort_order, upload_sequence, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        for (const [offset, item] of uploadItems.entries()) {
          const recognitionMethod = item.recognitionMethod ?? (item.mediaType === 'application/pdf' ? 'pdf_text' : 'ocr')
          const extractedText = item.extractedText ?? item.extractedTextExcerpt
          const recognizedTax = !item.invoiceType || (item.invoiceType === '增值税专用发票' && item.taxAmountCents == null)
            ? recognizeInvoiceTax(extractedText, item.amountCents ?? null)
            : null
          const invoiceType = item.invoiceType ?? recognizedTax!.invoiceType
          const taxAmountCents = invoiceType === '增值税专用发票' ? item.taxAmountCents ?? recognizedTax?.taxAmountCents ?? null : null
          insertItem.run(item.id, batchId, item.kind, item.originalFilename, item.storedPath, item.storedSizeBytes, item.mediaType, recognitionMethod, item.contentSha256, item.invoiceIdentity, extractedText, item.extractedTextExcerpt, JSON.stringify(item.matchedItemTypeKeys ?? []), item.classificationCategory, item.classificationStatus, item.amountCents ?? null, item.amountVerificationStatus ?? 'missing', invoiceType, taxAmountCents, recognitionMethod === 'pdf_text' ? 1 : 0, '', null, existingItems.length + offset, uploadSequence, createdAt, createdAt)
        }
        db.prepare('update expenses_batches set last_upload_sequence = ? where id = ? and owner_auth_user_id = ?').run(uploadSequence, batchId, ownerAuthUserId)
        const insertException = db.prepare('insert into expenses_exceptions (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
        for (const item of uploadItems) if (item.exception) insertException.run(randomUUID(), batchId, item.id, item.exception.reason, JSON.stringify(item.exception.candidates), JSON.stringify(item.exception.matchedKeywords), 'open', createdAt)
      }
      if (uploadAttachments.length) {
        const insertAttachment = db.prepare(`insert into expenses_batch_attachments
          (id,batch_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at)
          values(?,?,?,?,?,?,?,?, 'active',?,?)`)
        for (const attachment of uploadAttachments) insertAttachment.run(attachment.id, batchId, attachment.kind, attachment.originalFilename, attachment.storedPath, attachment.storedSizeBytes, attachment.mediaType, attachment.contentSha256, createdAt, createdAt)
      }
      touchBatch(batchId)
      if (uploadItems.length) writeAudit(actor, 'batch_items_uploaded', null, `向报销批次 ${batchId} 上传 ${uploadItems.length} 个发票文件`)
      if (uploadAttachments.length) writeAudit(actor, 'batch_itineraries_attached', null, `向报销批次 ${batchId} 添加 ${uploadAttachments.length} 个行程单附件`)
      db.exec('commit')
    } catch (error) { db.exec('rollback'); throw error }
    const itemIds = new Set(uploadItems.map((item) => item.id))
    const attachmentIds = new Set(uploadAttachments.map((attachment) => attachment.id))
    const items = readBatchItems(batchId)
    const byId = new Map(items.map((item) => [item.id, item]))
    return {
      items: withDuplicateWarnings(items).filter((item) => itemIds.has(item.id)),
      attachments: readBatchAttachments(batchId).filter((attachment) => attachmentIds.has(attachment.id)).map(publicAttachment),
      exceptions: readBatchExceptions(batchId).filter((exception) => itemIds.has(exception.batch_item_id)).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))),
    }
  }

  return {
    close() { db.close() },
    checkHealth() { db.prepare('select 1').get() },
    checkMutableBatch(batchId, ownerAuthUserId) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, ownerAuthUserId)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    customCategories: readCustom,
    itemTypes: readItemTypes,
    effectiveRules: readEffectiveRules,
    effectiveItemTypes() { return effectiveItemTypes(readItemTypes(), readCategoryAliases()) },
    listRuleBackups() {
      return (db.prepare('select id, reason, actor_auth_user_id, actor_display_name, created_at from expenses_rule_backups order by created_at desc, rowid desc limit 200').all() as Array<{ id: string; reason: string; actor_auth_user_id: string; actor_display_name: string; created_at: string }>).map(rowToRuleBackupSummary)
    },
    getRuleBackup(id) {
      const row = db.prepare('select * from expenses_rule_backups where id = ?').get(id) as { id: string; reason: string; actor_auth_user_id: string; actor_display_name: string; snapshot_json: string; created_at: string } | undefined
      if (!row) return undefined
      return { ...rowToRuleBackupSummary(row), snapshot: JSON.parse(row.snapshot_json) as RuleBackup['snapshot'] }
    },
    saveCategory(input, actor) {
      const current = readCustom()
      const entry = validateCategory(input, current)
      const matchKey = plainObject(input) && typeof input.original_name === 'string' && input.original_name.trim() ? input.original_name.trim() : entry.name
      db.exec('begin immediate')
      try {
        const currentRow = db.prepare('select * from custom_rule_categories where name = ? or original_name = ? order by case when name = ? then 0 else 1 end limit 1').get(matchKey, matchKey, matchKey) as unknown as CustomCategoryRow | undefined
        if (!currentRow && current.length >= MAX_CUSTOM_CATEGORY_COUNT) throw new HttpError(400, `规则分类最多 ${MAX_CUSTOM_CATEGORY_COUNT} 个。`)
        const oldName = currentRow?.name ?? matchKey
        const savedEntry = { ...entry }
        if (currentRow?.original_name) savedEntry.original_name = currentRow.original_name
        else if (currentRow) delete savedEntry.original_name
        if (savedEntry.original_name && baseByName.has(savedEntry.original_name)) savedEntry.required_attachments = baseByName.get(savedEntry.original_name)?.required_attachments ?? savedEntry.required_attachments
        const currentItemTypes = readItemTypes()
        const renamedItemTypes = oldName === entry.name ? [] : effectiveItemTypes(currentItemTypes, readCategoryAliases()).filter((itemType) => itemType.default_category === oldName || itemType.context_categories?.includes(oldName))
        db.prepare('delete from custom_rule_categories where name = ? or original_name = ?').run(oldName, matchKey)
        db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run(savedEntry.name, savedEntry.original_name ?? null, savedEntry.form, '[]', JSON.stringify(savedEntry.required_attachments), savedEntry.note ?? '', now())
        for (const itemType of renamedItemTypes) insertItemType(itemTypeMoveEntry(itemType.key, itemType.default_category === oldName ? entry.name : itemType.default_category, currentItemTypes, itemType.context_categories?.map((category) => category === oldName ? entry.name : category)))
        markRuleReclassificationPending(actor)
        writeAudit(actor, 'category_saved', entry.name, `保存规则分类：${entry.name}`)
        writeRuleBackup(actor, `保存分类：${entry.name}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return entry
    },
    deleteCategory(name, actor) {
      if (baseByName.has(name)) throw new HttpError(400, '该分类不能删除；如需调整请直接编辑其规则。')
      db.exec('begin immediate')
      try {
        const itemTypes = effectiveItemTypes(readItemTypes(), readCategoryAliases())
        const defaultCount = itemTypes.filter((itemType) => itemType.default_category === name).length
        if (defaultCount) throw new HttpError(400, `该分类下还有 ${defaultCount} 个开票项目，请先将它们拖到其他分类后再删除。`)
        const contextCount = itemTypes.filter((itemType) => itemType.context_categories?.includes(name)).length
        if (contextCount) throw new HttpError(400, `该分类仍被 ${contextCount} 个开票项目作为业务用途分类，请先修改其用途分类后再删除。`)
        const result = db.prepare('delete from custom_rule_categories where name = ?').run(name)
        if (!result.changes) throw new HttpError(404, '未找到可删除的分类。')
        markRuleReclassificationPending(actor)
        writeAudit(actor, 'category_deleted', name, `删除规则分类：${name}`)
        writeRuleBackup(actor, `删除分类：${name}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    replaceCustomRules(input, actor) {
      if (!plainObject(input) || !Array.isArray(input.categories) || (input.item_types !== undefined && !Array.isArray(input.item_types))) throw new HttpError(400, '规则备份必须包含 categories 数组，item_types 必须是数组')
      if (input.categories.length > MAX_CUSTOM_CATEGORY_COUNT) throw new HttpError(400, `规则分类最多 ${MAX_CUSTOM_CATEGORY_COUNT} 个。`)
      const entries: CustomCategory[] = []
      for (const item of input.categories) entries.push(validateCategory(item, entries, true))
      const names = entries.map((entry) => entry.name)
      if (new Set(names).size !== names.length) throw new HttpError(400, '分类名称已存在。')
      const categoryNames = new Set(effectiveRules(entries).categories.map((category) => category.name))
      const categoryAliases = legacyCategoryAliases(entries)
      const itemTypes: CustomItemType[] = []
      for (const item of input.item_types ?? []) itemTypes.push(validateItemType(item, itemTypes, categoryNames, true, categoryAliases))
      const suppressionBackfills: Array<{ itemTypeKey: string; categoryName: string }> = []
      for (const [index, category] of entries.entries()) {
        const source = input.categories[index]
        const keywords = plainObject(source) ? stableKeywords(source.keywords) : []
        if (!keywords.length) continue
        const existingKeys = new Set([...baseItemTypeByKey.keys(), ...itemTypes.map((itemType) => itemType.key)])
        let key = category.name
        if (existingKeys.has(key)) {
          key = `${category.name}-迁移关键词`
          for (let suffix = 2; existingKeys.has(key); suffix += 1) key = `${category.name}-迁移关键词-${suffix}`
        }
        itemTypes.push(validateItemType({ key, default_category: category.name, keywords, context_sensitive: false, context_categories: [], note: '从旧版分类关键词导入' }, itemTypes, categoryNames))
        const overriddenBuiltInCategory = baseByName.has(category.original_name ?? category.name) ? category.original_name ?? category.name : undefined
        if (!overriddenBuiltInCategory) continue
        for (const builtInItemType of baseItemTypes.filter((entry) => entry.default_category === overriddenBuiltInCategory)) {
          if (!itemTypes.some((itemType) => (itemType.original_key ?? itemType.key) === builtInItemType.key)) {
            itemTypes.push({
              key: builtInItemType.key,
              original_key: builtInItemType.key,
              default_category: category.name,
              keywords: [],
              context_sensitive: builtInItemType.context_sensitive,
              context_categories: builtInItemType.context_categories ?? [],
              note: '从旧版分类关键词导入：替代原有关键词',
            })
          }
          suppressionBackfills.push({ itemTypeKey: builtInItemType.key, categoryName: category.name })
        }
      }
      const keys = itemTypes.map((entry) => entry.key)
      if (new Set(keys).size !== keys.length) throw new HttpError(400, '开票项目名称已存在。')
      const orphaned = effectiveItemTypes(itemTypes, categoryAliases).filter((itemType) => !categoryNames.has(itemType.default_category))
      if (orphaned.length) throw new HttpError(400, `导入后以下开票项目没有有效默认分类：${orphaned.map((itemType) => `${itemType.key}（${itemType.default_category}）`).join('、')}`)
      db.exec('begin immediate')
      try {
        writeRuleBackup(actor, '导入前自动备份')
        db.prepare('delete from custom_rule_categories').run()
        db.prepare('delete from custom_item_types').run()
        const insert = db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
        for (const entry of entries) insert.run(entry.name, entry.original_name ?? null, entry.form, '[]', JSON.stringify(entry.required_attachments), entry.note ?? '', now())
        for (const itemType of itemTypes) insertItemType(itemType)
        const rememberSuppressionBackfill = db.prepare('insert or ignore into expenses_item_type_suppression_backfills (item_type_key, category_name) values (?, ?)')
        for (const backfill of suppressionBackfills) rememberSuppressionBackfill.run(backfill.itemTypeKey, backfill.categoryName)
        markRuleReclassificationPending(actor)
        writeAudit(actor, 'rules_backup_imported', null, `导入规则备份：${entries.length} 条分类调整和 ${itemTypes.length} 条开票项目`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return { categories: entries, item_types: itemTypes }
    },
    saveItemType(input, actor) {
      const current = readItemTypes()
      const entry = validateItemType(input, current)
      const matchKey = plainObject(input) && typeof input.original_key === 'string' && input.original_key.trim() ? input.original_key.trim() : entry.key
      db.exec('begin immediate')
      try {
        assertDefaultCategory(entry.default_category)
        db.prepare('delete from custom_item_types where key = ? or coalesce(original_key, key) = ?').run(matchKey, matchKey)
        db.prepare('insert into custom_item_types (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(entry.key, entry.original_key ?? null, entry.default_category, JSON.stringify(entry.keywords), Number(entry.context_sensitive), JSON.stringify(entry.context_categories ?? []), entry.note ?? '', now())
        markRuleReclassificationPending(actor)
        writeAudit(actor, 'item_type_saved', entry.key, `保存开票项目：${entry.key}`)
        writeRuleBackup(actor, `保存开票项目：${entry.key}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return entry
    },
    deleteItemType(key, actor) {
      db.exec('begin immediate')
      try {
        const bundled = baseItemTypeByKey.get(key)
        if (bundled) {
          insertItemType({ ...bundled, original_key: key, keywords: [], note: DELETED_ITEM_TYPE_NOTE })
          writeAudit(actor, 'item_type_deleted', key, `停用开票项目：${key}`)
        } else {
          const result = db.prepare('delete from custom_item_types where key = ?').run(key)
          if (!result.changes) throw new HttpError(404, '未找到该开票项目。')
          writeAudit(actor, 'item_type_deleted', key, `删除开票项目：${key}`)
        }
        markRuleReclassificationPending(actor)
        writeRuleBackup(actor, `删除开票项目：${key}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    getPdfExportSettings() {
      const row = db.prepare('select value_json from expenses_settings where key = ?').get('pdf_export') as { value_json: string } | undefined
      if (!row) return structuredClone(DEFAULT_PDF_EXPORT_SETTINGS)
      try { return validatePdfExportSettings(JSON.parse(row.value_json)) }
      catch { return structuredClone(DEFAULT_PDF_EXPORT_SETTINGS) }
    },
    updatePdfExportSettings(input, actor) {
      const config = validatePdfExportSettings(input)
      db.exec('begin immediate')
      try {
        db.prepare('insert into expenses_settings (key, value_json, updated_at, updated_by_auth_user_id) values (?, ?, ?, ?) on conflict(key) do update set value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by_auth_user_id = excluded.updated_by_auth_user_id').run('pdf_export', JSON.stringify(config), now(), actor.authUserId)
        writeAudit(actor, 'pdf_export_settings_updated', null, '更新系统 PDF 导出设置')
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return config
    },
    createBatch(title, actor) {
      const cleanTitle = validateBatchTitle(title)
      const createdAt = now()
      const batch: Batch = { id: randomUUID(), owner_auth_user_id: actor.authUserId, title: cleanTitle, status: 'draft', pdf_corner_config: { ...DEFAULT_PDF_CORNER_CONFIG }, created_at: createdAt, updated_at: createdAt }
      db.exec('begin immediate')
      try {
        const existingBatchCount = (db.prepare("select count(*) as count from expenses_batches where owner_auth_user_id = ? and status <> 'submitted'").get(actor.authUserId) as { count: number }).count
        if (existingBatchCount >= MAX_USER_BATCH_COUNT) throw new HttpError(409, `每个账号最多保留 ${MAX_USER_BATCH_COUNT} 个报销批次。请在报销工作台左侧的“切换报销批次”中删除旧批次后再试。`)
        db.prepare('insert into expenses_batches (id, owner_auth_user_id, title, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)').run(batch.id, batch.owner_auth_user_id, batch.title, batch.status, batch.created_at, batch.updated_at)
        writeAudit(actor, 'batch_created', null, `创建报销批次：${batch.id}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return batch
    },
    prepareBatchRevision(sourceBatchId, revisionBatchId, destinationDirectory, revision, actor) {
      const copies: BatchRevisionCopy[] = []
      db.exec('begin immediate')
      try {
        const source = requireOwnedBatch(sourceBatchId, actor.authUserId)
        if (source.status !== 'submitted') throw new HttpError(409, '原报销批次尚未提交，不能创建退回修订。')
        if (db.prepare('select 1 from expenses_batches where id = ?').get(revisionBatchId)) throw new HttpError(409, '退回修订批次已存在。')
        const existingBatchCount = (db.prepare("select count(*) as count from expenses_batches where owner_auth_user_id = ? and status <> 'submitted'").get(actor.authUserId) as { count: number }).count
        if (existingBatchCount >= MAX_USER_BATCH_COUNT) throw new HttpError(409, `每个账号最多保留 ${MAX_USER_BATCH_COUNT} 个报销批次。请先删除不再需要的草稿。`)
        const sourceItems = readBatchItems(sourceBatchId)
        const sourceAttachments = readBatchAttachments(sourceBatchId).filter((attachment) => attachment.status === 'active')
        const copiedBytes = sourceItems.reduce((total, item) => total + item.stored_size_bytes, 0)
          + sourceAttachments.reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
        const userItemBytes = (db.prepare('select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ?').get(actor.authUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare('select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ?').get(actor.authUserId) as { total_stored_bytes: number }).total_stored_bytes
        if (userItemBytes + userAttachmentBytes + copiedBytes > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请联系管理员清理历史批次后再创建退回修订。`)
        const createdAt = now()
        db.prepare(`insert into expenses_batches(
          id,owner_auth_user_id,title,status,pdf_corner_config_json,last_upload_sequence,
          revision_source_submission_id,revision_connection_id,revision_serial_number,revision_return_reason,created_at,updated_at
        ) values(?,?,?,'copying',?,?,?,?,?,?,?,?)`).run(
          revisionBatchId,
          actor.authUserId,
          source.title,
          source.pdf_corner_config_json,
          source.last_upload_sequence,
          revision.sourceSubmissionId,
          revision.connectionId,
          revision.serialNumber,
          revision.returnReason,
          createdAt,
          createdAt,
        )
        const itemIds = new Map(sourceItems.map((item) => [item.id, randomUUID()]))
        const insertItem = db.prepare(`insert into expenses_batch_items(
          id,batch_id,kind,original_filename,stored_path,stored_size_bytes,extracted_text,extracted_text_excerpt,
          matched_item_type_keys_json,classification_category,classification_status,paired_item_id,sort_order,
          amount_cents,reimbursement_person,note,media_type,content_sha256,invoice_identity,
          amount_verification_status,invoice_type,tax_amount_cents,information_confirmed,recognition_method,
          upload_sequence,created_at,updated_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        for (const item of sourceItems) {
          const id = itemIds.get(item.id)!
          const destinationPath = join(destinationDirectory, `${id}${extname(item.stored_path)}`)
          copies.push({ sourcePath: item.stored_path, destinationPath })
          insertItem.run(
            id, revisionBatchId, item.kind, item.original_filename, destinationPath, item.stored_size_bytes,
            item.extracted_text, item.extracted_text_excerpt, item.matched_item_type_keys_json,
            item.classification_category, item.classification_status === 'deleting' ? 'confirmed' : item.classification_status,
            item.paired_item_id ? itemIds.get(item.paired_item_id) ?? null : null, item.sort_order,
            item.amount_cents, item.reimbursement_person, item.note, item.media_type, item.content_sha256,
            item.invoice_identity, item.amount_verification_status, item.invoice_type, item.tax_amount_cents,
            Number(item.information_confirmed), item.recognition_method, item.upload_sequence, createdAt, createdAt,
          )
        }
        const insertAttachment = db.prepare(`insert into expenses_batch_attachments(
          id,batch_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at
        ) values(?,?,?,?,?,?,?,?, 'active',?,?)`)
        for (const attachment of sourceAttachments) {
          const id = randomUUID()
          const destinationPath = join(destinationDirectory, `${id}${extname(attachment.stored_path)}`)
          copies.push({ sourcePath: attachment.stored_path, destinationPath })
          insertAttachment.run(id, revisionBatchId, attachment.kind, attachment.original_filename, destinationPath, attachment.stored_size_bytes, attachment.media_type, attachment.content_sha256, createdAt, createdAt)
        }
        const insertException = db.prepare(`insert into expenses_exceptions(
          id,batch_id,batch_item_id,reason,candidates_json,matched_keywords_json,status,resolved_category,
          apply_as_default,resolved_by,resolved_at,created_at
        ) values(?,?,?,?,?,?,?,?,?,?,?,?)`)
        const sourceExceptions = db.prepare('select * from expenses_exceptions where batch_id = ?').all(sourceBatchId) as unknown as BatchExceptionRow[]
        for (const exception of sourceExceptions) {
          const itemId = itemIds.get(exception.batch_item_id)
          if (!itemId) continue
          insertException.run(randomUUID(), revisionBatchId, itemId, exception.reason, exception.candidates_json, exception.matched_keywords_json, exception.status, exception.resolved_category, exception.apply_as_default, exception.resolved_by, exception.resolved_at, createdAt)
        }
        writeAudit(actor, 'batch_feishu_revision_prepared', null, `准备退回审批修订：${sourceBatchId} → ${revisionBatchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return { batchId: revisionBatchId, copies }
    },
    finalizeBatchRevision(batchId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status !== 'copying') throw new HttpError(409, '退回修订批次不在准备状态。')
        db.prepare("update expenses_batches set status='draft', updated_at=? where id=? and owner_auth_user_id=? and status='copying'").run(now(), batchId, actor.authUserId)
        writeAudit(actor, 'batch_feishu_revision_created', null, `创建退回审批修订：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return rowToBatch(requireOwnedBatch(batchId, actor.authUserId))
    },
    abortBatchRevision(batchId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status !== 'copying') throw new HttpError(409, '只能清理尚未完成的退回修订。')
        db.prepare('delete from expenses_exceptions where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_items where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_attachments where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batches where id = ? and owner_auth_user_id = ?').run(batchId, actor.authUserId)
        writeAudit(actor, 'batch_feishu_revision_aborted', null, `清理未完成的退回审批修订：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    updateBatchPdfCorners(batchId, input, actor) {
      const config = validatePdfCornerConfig(input)
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        db.prepare('update expenses_batches set pdf_corner_config_json = ?, updated_at = ? where id = ? and owner_auth_user_id = ?').run(JSON.stringify(config), now(), batchId, actor.authUserId)
        writeAudit(actor, 'batch_pdf_corners_updated', null, `更新报销批次 PDF 四角信息：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return rowToBatch(requireOwnedBatch(batchId, actor.authUserId))
    },
    listBatches(ownerAuthUserId) {
      return (db.prepare(`select b.*,
        (select count(*) from expenses_batch_items i where i.batch_id=b.id) as item_count,
        (select count(*) from expenses_batch_attachments a where a.batch_id=b.id) as attachment_count
        from expenses_batches b
        where b.owner_auth_user_id = ? and b.status <> 'submitted'
        order by b.updated_at desc, b.id desc`).all(ownerAuthUserId) as unknown as BatchSummaryRow[]).map(rowToBatchSummary)
    },
    getBatch(id, ownerAuthUserId) {
      const batch = readBatch(id, ownerAuthUserId)
      return batch ? rowToBatch(batch) : undefined
    },
    getBatchDetail(id, ownerAuthUserId) {
      const batch = readBatch(id, ownerAuthUserId)
      if (!batch) return undefined
      const items = readBatchItems(id)
      const attachments = readBatchAttachments(id)
      const byId = new Map(items.map((item) => [item.id, item]))
      return {
        batch: rowToBatchSummary({ ...batch, item_count: items.length, attachment_count: attachments.length }),
        items: withDuplicateWarnings(items),
        attachments: attachments.map(publicAttachment),
        exceptions: readBatchExceptions(id).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))),
      }
    },
    getBatchExportDetail(id, ownerAuthUserId) {
      const batch = readBatch(id, ownerAuthUserId)
      if (!batch) return undefined
      const items = readBatchItems(id)
      const byId = new Map(items.map((item) => [item.id, item]))
      return { batch: rowToBatch(batch), items: withDuplicateWarningsForExport(items), attachments: readBatchAttachments(id), exceptions: readBatchExceptions(id).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))) }
    },
    refreshBatchItemRecognition(batchId, itemId, input, actor) {
      requireMutableBatch(batchId, actor.authUserId)
      const item = db.prepare('select id, media_type, recognition_method, amount_cents, amount_verification_status from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as { id: string; media_type: string; recognition_method: RecognitionMethod; amount_cents: number | null; amount_verification_status: AmountVerificationStatus } | undefined
      if (!item) throw new HttpError(404, '未找到该发票')
      if (item.media_type !== 'application/pdf') throw new HttpError(400, '只有电子 PDF 可以自动重新识别')
      if (item.recognition_method !== 'none') return
      const preserveExistingAmount = item.amount_cents !== null || item.amount_verification_status === 'manual'
      const result = db.prepare("update expenses_batch_items set recognition_method = ?, extracted_text = ?, extracted_text_excerpt = ?, invoice_identity = ?, amount_cents = ?, amount_verification_status = ?, invoice_type = ?, tax_amount_cents = ?, information_confirmed = ?, updated_at = ? where id = ? and batch_id = ? and recognition_method = 'none'")
        .run(input.recognitionMethod, input.extractedText, input.extractedText.trim().slice(0, 2_000), input.invoiceIdentity === undefined ? extractInvoiceIdentity(input.extractedText) : input.invoiceIdentity, preserveExistingAmount ? item.amount_cents : input.amountCents, preserveExistingAmount ? item.amount_verification_status : input.amountVerificationStatus, input.invoiceType, input.invoiceType === '增值税专用发票' ? input.taxAmountCents : null, input.recognitionMethod === 'pdf_text' ? 1 : 0, now(), itemId, batchId)
      if (!result.changes) return
      touchBatch(batchId)
      writeAudit(actor, 'batch_item_recognized', null, `重新识别电子 PDF：${itemId}`)
    },
    rerecognizeBatchItem(batchId, itemId, input, actor) {
      const category = validateCategoryName(input.classificationCategory)
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        const item = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as unknown as BatchItemRow | undefined
        if (!item) throw new HttpError(404, '未找到该批次项目')
        if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以重新识别')
        if (input.recognitionMethod === 'none') throw new HttpError(422, '未能从该发票读取可识别内容')
        db.prepare(`update expenses_batch_items
          set recognition_method = ?, extracted_text = ?, extracted_text_excerpt = ?, invoice_identity = ?,
              matched_item_type_keys_json = ?, classification_category = ?, classification_status = 'confirmed',
              amount_cents = ?, amount_verification_status = ?, invoice_type = ?, tax_amount_cents = ?,
              information_confirmed = 1, updated_at = ?
          where id = ? and batch_id = ?`)
          .run(
            input.recognitionMethod,
            input.extractedText,
            input.extractedText.trim().slice(0, 2_000),
            input.invoiceIdentity === undefined ? extractInvoiceIdentity(input.extractedText) : input.invoiceIdentity,
            JSON.stringify(input.matchedItemTypeKeys),
            category,
            input.amountCents,
            input.amountVerificationStatus,
            input.invoiceType,
            input.invoiceType === '增值税专用发票' ? input.taxAmountCents : null,
            now(),
            itemId,
            batchId,
          )
        const exception = db.prepare("select * from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' order by created_at limit 1").get(batchId, itemId) as unknown as BatchExceptionRow | undefined
        if (exception) saveExceptionResolution(exception, category, false, actor)
        touchBatch(batchId)
        writeAudit(actor, 'batch_item_rerecognized', category, `按指定报销类目重新识别发票：${itemId} → ${category}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const updated = withDuplicateWarnings(readBatchItems(batchId)).find((item) => item.id === itemId)
      if (!updated) throw new HttpError(404, '未找到该报销项目')
      return updated
    },
    beginBatchExport(batchId, ownerAuthUserId) {
      let detail!: { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] }
      db.exec('begin immediate')
      try {
        const batch = requireMutableBatch(batchId, ownerAuthUserId)
        if (ruleReclassificationPending()) throw new HttpError(503, '规则变更后的批次自动重算尚未完成，请稍后重试。')
        const items = readBatchItems(batchId)
        const byId = new Map(items.map((item) => [item.id, item]))
        db.prepare("update expenses_batches set status = 'exporting' where id = ? and owner_auth_user_id = ?").run(batchId, ownerAuthUserId)
        const attachments = readBatchAttachments(batchId)
        if (attachments.some((attachment) => attachment.status !== 'active')) throw new HttpError(409, '该报销批次有行程单正在删除，请稍后重试。')
        detail = { batch: rowToBatch({ ...batch, status: 'exporting' }), items: withDuplicateWarningsForExport(items), attachments, exceptions: readBatchExceptions(batchId).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))) }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return detail
    },
    releaseBatchExport(batchId, ownerAuthUserId) {
      const submissionsExist = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_submissions'").get())
      if (submissionsExist && db.prepare("select 1 from expenses_feishu_submissions where batch_id=? and status in ('processing','unknown','submitted') limit 1").get(batchId)) return
      db.prepare("update expenses_batches set status = 'draft' where id = ? and owner_auth_user_id = ? and status = 'exporting'").run(batchId, ownerAuthUserId)
    },
    markBatchSubmissionUnknown(batchId, ownerAuthUserId) {
      const result = db.prepare("update expenses_batches set status='submit_unknown' where id=? and owner_auth_user_id=? and status in ('draft','exporting','submit_unknown')").run(batchId, ownerAuthUserId)
      if (result.changes !== 1) throw new HttpError(409, '该报销批次未处于飞书提交状态。')
    },
    releaseBatchSubmissionUnknown(batchId, ownerAuthUserId) {
      db.prepare("update expenses_batches set status='draft' where id=? and owner_auth_user_id=? and status='submit_unknown'").run(batchId, ownerAuthUserId)
    },
    markBatchSubmitted(batchId, ownerAuthUserId) {
      const result = db.prepare("update expenses_batches set status='submitted', updated_at=? where id=? and owner_auth_user_id=? and status in ('exporting','submit_unknown','submitted')").run(now(), batchId, ownerAuthUserId)
      if (result.changes !== 1) throw new HttpError(409, '该报销批次未处于飞书提交状态。')
    },
    beginWorkbenchDeletion(actor) {
      let deletion!: WorkbenchDeletion
      db.exec('begin immediate')
      try {
        const batches = db.prepare("select * from expenses_batches where owner_auth_user_id = ? and status <> 'submitted' order by created_at, id").all(actor.authUserId) as unknown as BatchRow[]
        if (batches.some((batch) => !['draft', 'deleting'].includes(batch.status))) throw new HttpError(409, '当前工作台有报销批次正在处理或等待重提确认，不能清空。')
        const batchIds = batches.map((batch) => batch.id)
        if (batchIds.length) {
          const deletingItem = db.prepare(`select id from expenses_batch_items where batch_id in (${batchIds.map(() => '?').join(',')}) and classification_status = 'deleting' limit 1`).get(...batchIds)
          if (deletingItem) throw new HttpError(409, '当前工作台有发票正在删除，请稍后重试。')
          const deletingAttachment = db.prepare(`select id from expenses_batch_attachments where batch_id in (${batchIds.map(() => '?').join(',')}) and status = 'deleting' limit 1`).get(...batchIds)
          if (deletingAttachment) throw new HttpError(409, '当前工作台有行程单正在删除，请稍后重试。')
          db.prepare("update expenses_batches set status = 'deleting', updated_at = ? where owner_auth_user_id = ? and status <> 'submitted'").run(now(), actor.authUserId)
        }
        const itemPaths = batchIds.length
          ? (db.prepare(`select stored_path from expenses_batch_items where batch_id in (${batchIds.map(() => '?').join(',')})`).all(...batchIds) as Array<{ stored_path: string }>).map((item) => item.stored_path)
          : []
        const attachmentPaths = batchIds.length
          ? (db.prepare(`select stored_path from expenses_batch_attachments where batch_id in (${batchIds.map(() => '?').join(',')})`).all(...batchIds) as Array<{ stored_path: string }>).map((attachment) => attachment.stored_path)
          : []
        deletion = { batchIds, storedPaths: [...itemPaths, ...attachmentPaths] }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return deletion
    },
    deleteMarkedWorkbench(batchIds, actor) {
      db.exec('begin immediate')
      try {
        const uniqueBatchIds = [...new Set(batchIds)]
        if (!uniqueBatchIds.length) { db.exec('commit'); return }
        const placeholders = uniqueBatchIds.map(() => '?').join(',')
        const marked = db.prepare(`select id from expenses_batches where owner_auth_user_id = ? and status = 'deleting' and id in (${placeholders})`).all(actor.authUserId, ...uniqueBatchIds) as Array<{ id: string }>
        if (marked.length !== uniqueBatchIds.length) throw new HttpError(409, '当前工作台未全部处于删除状态。')
        db.prepare(`delete from expenses_exceptions where batch_id in (${placeholders})`).run(...uniqueBatchIds)
        db.prepare(`delete from expenses_batch_items where batch_id in (${placeholders})`).run(...uniqueBatchIds)
        db.prepare(`delete from expenses_batch_attachments where batch_id in (${placeholders})`).run(...uniqueBatchIds)
        db.prepare(`delete from expenses_batches where owner_auth_user_id = ? and id in (${placeholders})`).run(actor.authUserId, ...uniqueBatchIds)
        writeAudit(actor, 'workbench_cleared', null, `清空报销工作台：${uniqueBatchIds.length} 个批次`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    beginBatchDeletion(batchId, actor) {
      let deletion!: BatchDeletion
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (!['draft', 'deleting'].includes(batch.status)) throw new HttpError(409, batch.status === 'submitted' ? '该报销审批已提交，必须保留原始批次。' : '该报销批次正在处理或等待重提确认，不能删除。')
        if (batch.status !== 'deleting') db.prepare("update expenses_batches set status = 'deleting', updated_at = ? where id = ? and owner_auth_user_id = ?").run(now(), batchId, actor.authUserId)
        deletion = { storedPaths: [...readBatchItems(batchId).map((item) => item.stored_path), ...readBatchAttachments(batchId).map((attachment) => attachment.stored_path)] }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return deletion
    },
    deleteMarkedBatch(batchId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status !== 'deleting') throw new HttpError(409, '该报销批次未处于删除状态。')
        db.prepare('delete from expenses_exceptions where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_items where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_attachments where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batches where id = ? and owner_auth_user_id = ?').run(batchId, actor.authUserId)
        writeAudit(actor, 'batch_deleted', null, `删除报销批次：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    deleteBatch(batchId, actor) {
      let storedPaths: string[] = []
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        storedPaths = [...readBatchItems(batchId).map((item) => item.stored_path), ...readBatchAttachments(batchId).map((attachment) => attachment.stored_path)]
        db.prepare('delete from expenses_exceptions where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_items where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batch_attachments where batch_id = ?').run(batchId)
        db.prepare('delete from expenses_batches where id = ? and owner_auth_user_id = ?').run(batchId, actor.authUserId)
        writeAudit(actor, 'batch_deleted', null, `删除报销批次：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return { storedPaths }
    },
    beginBatchItemDeletion(batchId, itemId, actor) {
      let deletion!: BatchItemDeletion
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status === 'deleting') throw new HttpError(409, '该报销批次正在删除，请稍后重试。')
        if (batch.status === 'submit_unknown') throw new HttpError(409, '飞书提交结果待确认，请核对回执。')
        if (batch.status === 'exporting') throw new HttpError(409, '该报销批次正在导出，请稍后重试。')
        if (batch.status === 'submitted') throw new HttpError(409, '该报销审批已提交，只能从审批进展中查看。')
        if (batch.status === 'copying' || batch.status === 'resubmit_unknown') throw new HttpError(409, '该报销批次正在准备或等待重提确认，不能删除发票。')
        const item = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as unknown as BatchItemRow | undefined
        if (!item) throw new HttpError(404, '未找到该发票')
        if (item.classification_status !== 'deleting') {
          const anotherDeletion = db.prepare("select id from expenses_batch_items where batch_id = ? and classification_status = 'deleting' and id <> ? limit 1").get(batchId, itemId)
          if (anotherDeletion) throw new HttpError(409, '该报销批次有其他发票正在删除，请稍后重试。')
          db.prepare("update expenses_batch_items set classification_status = 'deleting', updated_at = ? where id = ? and batch_id = ?").run(now(), itemId, batchId)
        }
        deletion = { storedPaths: [item.stored_path] }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return deletion
    },
    deleteMarkedBatchItem(batchId, itemId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status === 'submitted') throw new HttpError(409, '该报销审批已提交，只能从审批进展中查看。')
        if (batch.status !== 'draft') throw new HttpError(409, '该报销批次当前不能完成发票删除。')
        const item = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as unknown as BatchItemRow | undefined
        if (!item) throw new HttpError(404, '未找到该发票')
        if (item.classification_status !== 'deleting') throw new HttpError(409, '该发票未处于删除状态。')
        const updatedAt = now()
        const affectedItineraryIds = item.kind === 'invoice'
          ? new Set((db.prepare("select id from expenses_batch_items where batch_id = ? and kind = 'itinerary' and paired_item_id = ?").all(batchId, itemId) as Array<{ id: string }>).map((entry) => entry.id))
          : new Set<string>()
        db.prepare('delete from expenses_exceptions where batch_id = ? and batch_item_id = ?').run(batchId, itemId)
        if (affectedItineraryIds.size) db.prepare('update expenses_batch_items set paired_item_id = null, classification_category = ?, classification_status = ?, updated_at = ? where batch_id = ? and paired_item_id = ?').run(REVIEW_DIR, 'exception', updatedAt, batchId, itemId)
        db.prepare('delete from expenses_batch_items where id = ? and batch_id = ?').run(itemId, batchId)
        if (affectedItineraryIds.size) {
          const insertException = db.prepare('insert into expenses_exceptions (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
          for (const itineraryId of affectedItineraryIds) {
            db.prepare("update expenses_exceptions set status = 'dismissed' where batch_id = ? and batch_item_id = ? and status = 'open'").run(batchId, itineraryId)
            insertException.run(randomUUID(), batchId, itineraryId, '关联发票已删除；行程单合并功能已停用，请删除该行程单', '[]', '["行程单"]', 'open', updatedAt)
          }
        }
        const remaining = readBatchItems(batchId)
        const reorder = db.prepare('update expenses_batch_items set sort_order = ?, updated_at = ? where id = ? and batch_id = ?')
        remaining.forEach((entry, index) => reorder.run(index, updatedAt, entry.id, batchId))
        touchBatch(batchId)
        writeAudit(actor, 'batch_item_deleted', null, `删除报销项目：${itemId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    addBatchUpload(batchId, ownerAuthUserId, uploadItems, uploadAttachments, actor) {
      return saveBatchUpload(batchId, ownerAuthUserId, uploadItems, uploadAttachments, actor)
    },
    addBatchItems(batchId, ownerAuthUserId, uploadItems, actor) {
      if (!uploadItems.length || uploadItems.length > MAX_BATCH_ITEM_COUNT) throw new HttpError(400, `请上传 1 到 ${MAX_BATCH_ITEM_COUNT} 个文件`)
      if (uploadItems.some((item) => item.kind === 'itinerary')) throw new HttpError(400, '行程单不再进入报销队列，请仅上传发票文件')
      if (uploadItems.some((item) => !Number.isSafeInteger(item.storedSizeBytes) || item.storedSizeBytes < 0)) throw new HttpError(400, '上传文件大小无效')
      db.exec('begin immediate')
      try {
        const batch = requireMutableBatch(batchId, ownerAuthUserId)
        const existing = readBatchItems(batchId)
        const totalItemCount = existing.length + uploadItems.length
        if (totalItemCount > MAX_BATCH_ITEM_COUNT) throw new HttpError(400, `该报销批次最多只能保存 ${MAX_BATCH_ITEM_COUNT} 个文件，请新建批次或先移除已有文件。`)
        const totalStoredBytes = existing.reduce((total, item) => total + item.stored_size_bytes, 0)
          + readBatchAttachments(batchId).reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
          + uploadItems.reduce((total, item) => total + item.storedSizeBytes, 0)
        if (totalStoredBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
        const userItemBytes = (db.prepare('select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare('select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userStoredBytes = userItemBytes + userAttachmentBytes
        if (userStoredBytes + uploadItems.reduce((total, item) => total + item.storedSizeBytes, 0) > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请联系管理员清理历史批次后再上传。`)
        const uploadSequence = batch.last_upload_sequence + 1
        const insertItem = db.prepare('insert into expenses_batch_items (id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, recognition_method, content_sha256, invoice_identity, extracted_text, extracted_text_excerpt, matched_item_type_keys_json, classification_category, classification_status, amount_cents, amount_verification_status, information_confirmed, note, paired_item_id, sort_order, upload_sequence, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        const createdAt = now()
        for (const [offset, item] of uploadItems.entries()) {
          const recognitionMethod = item.recognitionMethod ?? (item.mediaType === 'application/pdf' ? 'pdf_text' : 'ocr')
          insertItem.run(item.id, batchId, item.kind, item.originalFilename, item.storedPath, item.storedSizeBytes, item.mediaType ?? 'application/pdf', recognitionMethod, item.contentSha256 ?? '', item.invoiceIdentity ?? null, item.extractedText ?? item.extractedTextExcerpt, item.extractedTextExcerpt, JSON.stringify(item.matchedItemTypeKeys ?? []), item.classificationCategory, item.classificationStatus, item.amountCents ?? null, item.amountVerificationStatus ?? 'missing', recognitionMethod === 'pdf_text' ? 1 : 0, '', null, existing.length + offset, uploadSequence, createdAt, createdAt)
        }
        db.prepare('update expenses_batches set last_upload_sequence = ? where id = ? and owner_auth_user_id = ?').run(uploadSequence, batchId, ownerAuthUserId)
        const insertException = db.prepare('insert into expenses_exceptions (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
        for (const uploadItem of uploadItems) {
          if (uploadItem.exception) {
            insertException.run(randomUUID(), batchId, uploadItem.id, uploadItem.exception.reason, JSON.stringify(uploadItem.exception.candidates), JSON.stringify(uploadItem.exception.matchedKeywords), 'open', now())
          }
        }
        touchBatch(batchId)
        writeAudit(actor, 'batch_items_uploaded', null, `向报销批次 ${batchId} 上传 ${uploadItems.length} 个文件`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const batch = readBatch(batchId, ownerAuthUserId)
      if (!batch) throw new HttpError(404, '未找到该批次')
      const internalItems = readBatchItems(batchId)
      const itemById = new Map(internalItems.map((item) => [item.id, item]))
      const detail = { batch: rowToBatch(batch), items: withDuplicateWarnings(internalItems), exceptions: readBatchExceptions(batchId).map((exception) => rowToBatchException(exception, itemById.get(exception.batch_item_id))) }
      const uploadedIds = new Set(uploadItems.map((item) => item.id))
      return { items: detail.items.filter((item) => uploadedIds.has(item.id)), exceptions: detail.exceptions.filter((exception) => uploadedIds.has(exception.batch_item_id)) }
    },
    addBatchAttachments(batchId, ownerAuthUserId, uploadAttachments, actor) {
      if (!uploadAttachments.length || uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `请上传 1 到 ${MAX_BATCH_ATTACHMENT_COUNT} 个行程单文件`)
      if (uploadAttachments.some((attachment) => attachment.kind !== 'itinerary')) throw new HttpError(400, '这里只能上传出租车票行程单')
      if (uploadAttachments.some((attachment) => !Number.isSafeInteger(attachment.storedSizeBytes) || attachment.storedSizeBytes < 0)) throw new HttpError(400, '上传文件大小无效')
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, ownerAuthUserId)
        const existingAttachments = readBatchAttachments(batchId)
        if (existingAttachments.length + uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_BATCH_ATTACHMENT_COUNT} 个行程单附件`)
        if (existingAttachments.some((attachment) => attachment.status !== 'active')) throw new HttpError(409, '该报销批次有行程单正在删除，请稍后重试。')
        const itemBytes = readBatchItems(batchId).reduce((total, item) => total + item.stored_size_bytes, 0)
        const attachmentBytes = existingAttachments.reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
          + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0)
        if (itemBytes + attachmentBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
        const userItemBytes = (db.prepare('select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare('select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ?').get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        if (userItemBytes + userAttachmentBytes + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0) > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请联系管理员清理历史批次后再上传。`)
        const insert = db.prepare(`insert into expenses_batch_attachments
          (id,batch_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at)
          values(?,?,?,?,?,?,?,?, 'active',?,?)`)
        const createdAt = now()
        for (const attachment of uploadAttachments) {
          insert.run(attachment.id, batchId, attachment.kind, attachment.originalFilename, attachment.storedPath, attachment.storedSizeBytes, attachment.mediaType, attachment.contentSha256, createdAt, createdAt)
        }
        touchBatch(batchId)
        writeAudit(actor, 'batch_itineraries_attached', null, `添加报销行程单附件：${uploadAttachments.length} 个`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const uploadedIds = new Set(uploadAttachments.map((attachment) => attachment.id))
      return readBatchAttachments(batchId).filter((attachment) => uploadedIds.has(attachment.id)).map(publicAttachment)
    },
    beginBatchAttachmentDeletion(batchId, attachmentId, actor) {
      let attachment!: BatchAttachmentRow
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status === 'deleting') throw new HttpError(409, '该报销批次正在删除，请稍后重试。')
        if (batch.status === 'submit_unknown') throw new HttpError(409, '飞书提交结果待确认，请核对回执。')
        if (batch.status === 'exporting') throw new HttpError(409, '该报销批次正在导出，请稍后重试。')
        if (batch.status === 'submitted') throw new HttpError(409, '该报销审批已提交，只能从审批进展中查看。')
        if (batch.status === 'copying' || batch.status === 'resubmit_unknown') throw new HttpError(409, '该报销批次正在准备或等待重提确认，不能删除行程单。')
        const row = db.prepare('select * from expenses_batch_attachments where id = ? and batch_id = ?').get(attachmentId, batchId) as unknown as BatchAttachmentRow | undefined
        if (!row) throw new HttpError(404, '未找到该行程单附件')
        if (row.status !== 'deleting') {
          const anotherDeletion = db.prepare("select id from expenses_batch_attachments where batch_id = ? and status = 'deleting' and id <> ? limit 1").get(batchId, attachmentId)
          if (anotherDeletion) throw new HttpError(409, '该报销批次有其他行程单正在删除，请稍后重试。')
          const updatedAt = now()
          db.prepare("update expenses_batch_attachments set status = 'deleting', updated_at = ? where id = ? and batch_id = ?").run(updatedAt, attachmentId, batchId)
          attachment = { ...row, status: 'deleting', updated_at: updatedAt }
        } else attachment = row
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return attachment
    },
    deleteMarkedBatchAttachment(batchId, attachmentId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, actor.authUserId)
        if (batch.status === 'submitted') throw new HttpError(409, '该报销审批已提交，只能从审批进展中查看。')
        if (batch.status !== 'draft') throw new HttpError(409, '该报销批次当前不能完成行程单删除。')
        const attachment = db.prepare('select * from expenses_batch_attachments where id = ? and batch_id = ?').get(attachmentId, batchId) as unknown as BatchAttachmentRow | undefined
        if (!attachment) throw new HttpError(404, '未找到该行程单附件')
        if (attachment.status !== 'deleting') throw new HttpError(409, '该行程单附件未处于删除状态。')
        db.prepare('delete from expenses_batch_attachments where id = ? and batch_id = ?').run(attachmentId, batchId)
        touchBatch(batchId)
        writeAudit(actor, 'batch_itinerary_deleted', null, `删除报销行程单附件：${attachmentId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    updateBatchItem(batchId, itemId, input, actor) {
      let resolvedException: BatchException | null = null
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!plainObject(input)) throw new HttpError(400, '发票信息无效')
        const item = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as unknown as BatchItemRow | undefined
        if (!item) throw new HttpError(404, '未找到该批次项目')
        const changes: string[] = []
        const params: Array<string | number | null> = []
        let category: string | undefined
        if (input.classification_category !== undefined) {
          category = validateCategoryName(input.classification_category)
          changes.push("classification_category = ?", "classification_status = 'confirmed'")
          params.push(category)
        }
        if (input.amount !== undefined) {
          if (input.amount !== null && (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount < 0 || input.amount > 100_000_000)) throw new HttpError(400, '金额必须是 0 到 100000000 之间的数字')
          if (input.amount !== null && Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 1e-8) throw new HttpError(400, '金额最多只能保留两位小数')
          const amountCents = input.amount === null ? null : Math.round(input.amount * 100)
          changes.push('amount_cents = ?')
          params.push(amountCents)
          if (amountCents !== item.amount_cents) changes.push("amount_verification_status = 'manual'")
        }
        let invoiceType: InvoiceType | undefined
        if (input.invoice_type !== undefined) {
          if (input.invoice_type !== '普通发票' && input.invoice_type !== '增值税专用发票') throw new HttpError(400, '发票类型只能是普通发票或增值税专用发票')
          invoiceType = input.invoice_type
          changes.push('invoice_type = ?')
          params.push(invoiceType)
          if (invoiceType === '普通发票') changes.push('tax_amount_cents = null')
        }
        if (input.tax_amount !== undefined) {
          if (input.tax_amount !== null && (typeof input.tax_amount !== 'number' || !Number.isFinite(input.tax_amount) || input.tax_amount < 0 || input.tax_amount > 100_000_000)) throw new HttpError(400, '税额必须是 0 到 100000000 之间的数字')
          if (input.tax_amount !== null && Math.abs(input.tax_amount * 100 - Math.round(input.tax_amount * 100)) > 1e-8) throw new HttpError(400, '税额最多只能保留两位小数')
          const nextInvoiceType = invoiceType ?? item.invoice_type ?? recognizeInvoiceTax(item.extracted_text, item.amount_cents).invoiceType
          if (nextInvoiceType === '普通发票' && input.tax_amount !== null) throw new HttpError(400, '普通发票不用填写税额')
          if (!(nextInvoiceType === '普通发票' && invoiceType === '普通发票')) {
            changes.push('tax_amount_cents = ?')
            params.push(input.tax_amount === null ? null : Math.round(input.tax_amount * 100))
          }
        }
        if (input.reimbursement_person !== undefined) throw new HttpError(400, '报销人由当前登录身份确定，不能在发票上修改')
        if (input.note !== undefined) {
          if (typeof input.note !== 'string' || input.note.trim().length > 500) throw new HttpError(400, '备注不能超过 500 字')
          changes.push('note = ?')
          params.push(input.note.trim())
        }
        const changesConfirmedInformation = input.classification_category !== undefined || input.amount !== undefined || input.invoice_type !== undefined || input.tax_amount !== undefined || input.note !== undefined
        if (changesConfirmedInformation && input.confirm_information === undefined) changes.push('information_confirmed = 0')
        if (input.confirm_information !== undefined) {
          if (input.confirm_information !== true) throw new HttpError(400, 'confirm_information 只能为 true')
          const nextAmount = input.amount === undefined ? item.amount_cents : input.amount === null ? null : Math.round((input.amount as number) * 100)
          const nextCategory = category ?? item.classification_category
          const nextInvoiceType = invoiceType ?? item.invoice_type ?? recognizeInvoiceTax(item.extracted_text, nextAmount).invoiceType
          const nextTaxAmount = nextInvoiceType === '普通发票'
            ? null
            : input.tax_amount === undefined
              ? item.tax_amount_cents ?? recognizeInvoiceTax(item.extracted_text, nextAmount).taxAmountCents
              : input.tax_amount === null
                ? null
                : Math.round((input.tax_amount as number) * 100)
          if (nextAmount === null) throw new HttpError(400, '请填写发票金额后再确认')
          if (!nextCategory || nextCategory === REVIEW_DIR || nextCategory === UNREADABLE_DIR) throw new HttpError(400, '请选择正确报销类目后再确认')
          if (nextInvoiceType === '增值税专用发票' && nextTaxAmount === null) throw new HttpError(400, '请填写增值税专用发票税额后再确认')
          changes.push('information_confirmed = 1')
        }
        if (!changes.length) throw new HttpError(400, '请至少提供一项要更新的发票信息')
        const updatedAt = now()
        changes.push('updated_at = ?')
        params.push(updatedAt, itemId, batchId)
        db.prepare(`update expenses_batch_items set ${changes.join(', ')} where id = ? and batch_id = ?`).run(...params)
        if (category) {
          const exception = db.prepare("select * from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' order by created_at limit 1").get(batchId, itemId) as unknown as BatchExceptionRow | undefined
          if (exception) resolvedException = rowToBatchException(saveExceptionResolution(exception, category, false, actor), item)
        }
        touchBatch(batchId)
        const inputKeys = Object.keys(input).sort()
        if (inputKeys.length === 1 && inputKeys[0] === 'classification_category' && category) writeAudit(actor, 'batch_item_reclassified', category, `手动调整报销项目分类：${item.id} → ${category}`)
        else writeAudit(actor, 'batch_item_updated', category ?? item.classification_category, `更新报销项目：${item.id}（字段：${inputKeys.join('、')}）`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const item = withDuplicateWarnings(readBatchItems(batchId)).find((entry) => entry.id === itemId)
      if (!item) throw new HttpError(404, '未找到该报销项目')
      return { item, resolvedException }
    },
    reclassifyBatchItems(batchId, input, actor) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!plainObject(input) || !Array.isArray(input.item_ids)) throw new HttpError(400, 'item_ids 必须是项目 ID 数组')
        const itemIds = input.item_ids.map((id) => typeof id === 'string' ? id.trim() : '')
        if (!itemIds.length || itemIds.length > MAX_BATCH_ITEM_COUNT || itemIds.some((id) => !id) || new Set(itemIds).size !== itemIds.length) throw new HttpError(400, `item_ids 必须包含 1 到 ${MAX_BATCH_ITEM_COUNT} 个不重复的项目 ID`)
        const category = validateCategoryName(input.category)
        const placeholders = itemIds.map(() => '?').join(', ')
        const selectedItems = db.prepare(`select * from expenses_batch_items where batch_id = ? and id in (${placeholders})`).all(batchId, ...itemIds) as unknown as BatchItemRow[]
        if (selectedItems.length !== itemIds.length) throw new HttpError(404, '部分所选发票不属于当前批次')
        if (selectedItems.some((item) => item.kind !== 'invoice')) throw new HttpError(400, '只能批量调整发票分类')
        const changedItems = selectedItems.filter((item) => item.classification_category !== category)
        const updatedAt = now()
        const updateItem = db.prepare("update expenses_batch_items set classification_category = ?, classification_status = 'confirmed', information_confirmed = 0, updated_at = ? where id = ? and batch_id = ?")
        const findException = db.prepare("select * from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' order by created_at limit 1")
        for (const item of changedItems) {
          updateItem.run(category, updatedAt, item.id, batchId)
          const exception = findException.get(batchId, item.id) as unknown as BatchExceptionRow | undefined
          if (exception) saveExceptionResolution(exception, category, false, actor)
        }
        if (changedItems.length) {
          touchBatch(batchId)
          writeAudit(actor, 'batch_items_reclassified', category, `批量调整报销批次 ${batchId} 的 ${changedItems.length} 张发票分类（项目：${changedItems.map((item) => item.id).join('、')}）→ ${category}`)
        }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const batch = readBatch(batchId, actor.authUserId)
      if (!batch) throw new HttpError(404, '未找到该批次')
      const itemRows = readBatchItems(batchId)
      const byId = new Map(itemRows.map((item) => [item.id, item]))
      return { batch: rowToBatch(batch), items: withDuplicateWarnings(itemRows), exceptions: readBatchExceptions(batchId).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))) }
    },
    reorderBatchItems(batchId, orderInput, actor) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!Array.isArray(orderInput) || !orderInput.every((id): id is string => typeof id === 'string' && Boolean(id.trim()))) throw new HttpError(400, 'order 必须是项目 ID 数组')
        const order = orderInput.map((id) => id.trim())
        if (new Set(order).size !== order.length) throw new HttpError(400, 'order 不能包含重复项目 ID')
        const items = readBatchItems(batchId)
        if (items.length !== order.length || items.some((item) => !order.includes(item.id))) throw new HttpError(400, 'order 必须且只能包含该批次的全部项目')
        const update = db.prepare('update expenses_batch_items set sort_order = ?, updated_at = ? where id = ? and batch_id = ?')
        const updatedAt = now()
        order.forEach((id, index) => update.run(index, updatedAt, id, batchId))
        touchBatch(batchId)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return withDuplicateWarnings(readBatchItems(batchId))
    },
    resolveBatchException(batchId, exceptionId, input, actor) {
      let item!: BatchItemRow; let exception!: BatchExceptionRow
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!plainObject(input)) throw new HttpError(400, '处理结果无效')
        const hasCategory = typeof input.category === 'string' && input.category.trim().length > 0
        const hasPair = typeof input.pairWithItemId === 'string' && input.pairWithItemId.trim().length > 0
        if (hasPair) throw new HttpError(400, '行程单合并功能已停用，请删除该行程单')
        if (hasCategory === hasPair) throw new HttpError(400, '必须且只能提供 category 或 pairWithItemId')
        if (input.applyAsDefault !== undefined && typeof input.applyAsDefault !== 'boolean') throw new HttpError(400, 'applyAsDefault 必须是布尔值')
        if (input.itemTypeKey !== undefined && (typeof input.itemTypeKey !== 'string' || !input.itemTypeKey.trim())) throw new HttpError(400, 'itemTypeKey 必须是非空文本')
        const foundException = db.prepare("select * from expenses_exceptions where id = ? and batch_id = ? and status = 'open'").get(exceptionId, batchId) as unknown as BatchExceptionRow | undefined
        if (!foundException) throw new HttpError(404, '未找到待处理异常')
        exception = foundException
        const foundItem = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(exception.batch_item_id, batchId) as unknown as BatchItemRow | undefined
        if (!foundItem) throw new HttpError(404, '未找到该批次项目')
        item = foundItem
        let resolvedCategory: string | null
        if (hasCategory) {
          resolvedCategory = validateCategoryName(input.category)
          const applyAsDefault = input.applyAsDefault === true
          if (applyAsDefault) {
            const itemTypeKey = findDefaultableItemType(item, typeof input.itemTypeKey === 'string' ? input.itemTypeKey.trim() : undefined)
            const itemType = itemTypeMoveEntry(itemTypeKey, resolvedCategory)
            insertItemType(itemType)
            markRuleReclassificationPending(actor)
            writeAudit(actor, 'item_type_moved', itemType.key, `异常处理设为默认分类：${itemType.key} → ${resolvedCategory}`)
            writeRuleBackup(actor, `从报销批次调整规则：${itemType.key} → ${resolvedCategory}`)
          }
          db.prepare("update expenses_batch_items set classification_category = ?, classification_status = 'confirmed', updated_at = ? where id = ?").run(resolvedCategory, now(), item.id)
          exception = saveExceptionResolution(exception, resolvedCategory, applyAsDefault, actor)
        } else throw new HttpError(400, '行程单合并功能已停用，请删除该行程单')
        touchBatch(batchId)
        writeAudit(actor, 'batch_exception_resolved', resolvedCategory, `处理报销异常：${item.id}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const updatedItem = withDuplicateWarnings(readBatchItems(batchId)).find((entry) => entry.id === item.id)
      if (!updatedItem) throw new HttpError(404, '未找到该报销项目')
      return { item: updatedItem, exception: rowToBatchException(exception, item) }
    },
    recordBatchExport(batchId, ownerAuthUserId, type, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, ownerAuthUserId)
        if (batch.status !== 'exporting') throw new HttpError(409, '该报销批次未处于导出状态。')
        writeAudit(actor, `batch_exported_${type}`, null, `导出报销批次${type.toUpperCase()}：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    recordBatchFeishuSubmission(batchId, ownerAuthUserId, instanceCode, actor, connectionId = 'primary') {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, ownerAuthUserId)
        if (!['exporting', 'submit_unknown', 'submitted'].includes(batch.status)) throw new HttpError(409, '该报销批次未处于飞书提交状态。')
        const auditKey = `${connectionId}:${instanceCode}`
        const existing = db.prepare("select 1 from expenses_audit_logs where action = 'batch_feishu_submitted' and category_name = ? limit 1").get(auditKey)
        if (!existing) writeAudit(actor, 'batch_feishu_submitted', auditKey, `提交飞书费用报销：${batchId}；连接：${connectionId}；附件：XLSX、PDF、行程单`)
        db.prepare("update expenses_batches set status='submitted', updated_at=? where id=? and owner_auth_user_id=?").run(now(), batchId, ownerAuthUserId)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    recordBatchFeishuResubmission(batchId, ownerAuthUserId, sourceSubmissionId, instanceCode, taskId, actor, connectionId) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, ownerAuthUserId)
        if (!['draft', 'exporting', 'resubmit_unknown', 'submitted'].includes(batch.status)) throw new HttpError(409, '该退回修订未处于可确认的飞书重提状态。')
        const auditKey = `${connectionId}:${instanceCode}:${taskId}`
        const existing = db.prepare("select 1 from expenses_audit_logs where action = 'batch_feishu_resubmitted' and category_name = ? limit 1").get(auditKey)
        if (!existing) writeAudit(actor, 'batch_feishu_resubmitted', auditKey, `重新提交退回费用报销：${batchId}；来源提交：${sourceSubmissionId}；连接：${connectionId}`)
        db.prepare("update expenses_batches set status='submitted', updated_at=? where id=? and owner_auth_user_id=?").run(now(), batchId, ownerAuthUserId)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    markBatchResubmissionUnknown(batchId, ownerAuthUserId, actor) {
      db.exec('begin immediate')
      try {
        const batch = requireOwnedBatch(batchId, ownerAuthUserId)
        if (!['draft', 'exporting', 'resubmit_unknown'].includes(batch.status)) throw new HttpError(409, '该退回修订不能进入重提待确认状态。')
        db.prepare("update expenses_batches set status='resubmit_unknown',updated_at=? where id=? and owner_auth_user_id=?").run(now(), batchId, ownerAuthUserId)
        const existing = db.prepare("select 1 from expenses_audit_logs where action='batch_feishu_resubmit_unknown' and category_name=? limit 1").get(batchId)
        if (!existing) writeAudit(actor, 'batch_feishu_resubmit_unknown', batchId, `锁定重提结果待确认的退回审批修订：${batchId}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    reclassifyRuleAffectedInvoices(actor, trigger = 'rule-change') {
      let reclassified = 0
      db.exec('begin immediate')
      try {
        const rules = effectiveRules(readCustom())
        rules.item_types = effectiveItemTypes(readItemTypes(), readCategoryAliases())
        const baseNames = new Set(builtInRuleSet().categories.map((category) => category.name))
        const folders = readCustom().filter((category) => !baseNames.has(category.original_name ?? category.name)).map((category) => category.name)
        const items = db.prepare(`
          select i.* from expenses_batch_items i
          join expenses_batches b on b.id = i.batch_id
          where i.kind = 'invoice' and b.status = 'draft' and (
            i.classification_status = 'auto'
            or (i.classification_status = 'exception' and exists (
              select 1 from expenses_exceptions e
              where e.batch_id = i.batch_id and e.batch_item_id = i.id and e.status = 'open'
                and e.reason not like '扫描 PDF 共%'
            ))
          )
        `).all() as unknown as BatchItemRow[]
        const updateItem = db.prepare('update expenses_batch_items set matched_item_type_keys_json = ?, classification_category = ?, classification_status = ?, updated_at = ? where id = ?')
        const updateException = db.prepare("update expenses_exceptions set reason = ?, candidates_json = ?, matched_keywords_json = ? where batch_id = ? and batch_item_id = ? and status = 'open'")
        const dismissException = db.prepare("update expenses_exceptions set status = 'dismissed', resolved_category = ?, resolved_by = ?, resolved_at = ? where batch_id = ? and batch_item_id = ? and status = 'open'")
        const findOpenException = db.prepare("select id from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' limit 1")
        const insertException = db.prepare('insert into expenses_exceptions (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
        const touchedBatches = new Set<string>()
        for (const item of items) {
          const result = classify(item.extracted_text || item.extracted_text_excerpt, item.original_filename, item.original_filename, rules, folders)
          const isException = result.category === REVIEW_DIR || result.category === UNREADABLE_DIR
          const nextStatus = isException ? 'exception' : 'auto'
          const matchedKeys = rules.item_types.filter((itemType) => itemType.keywords.some((keyword) => result.matched_keywords.includes(keyword))).map((itemType) => itemType.key)
          const updatedAt = now()
          updateItem.run(JSON.stringify(matchedKeys), result.category, nextStatus, updatedAt, item.id)
          if (isException) {
            if (findOpenException.get(item.batch_id, item.id)) updateException.run(result.reason, JSON.stringify(result.candidates), JSON.stringify(result.matched_keywords), item.batch_id, item.id)
            else insertException.run(randomUUID(), item.batch_id, item.id, result.reason, JSON.stringify(result.candidates), JSON.stringify(result.matched_keywords), 'open', updatedAt)
          }
          else {
            dismissException.run(result.category, actor.authUserId, updatedAt, item.batch_id, item.id)
          }
          if (item.classification_category !== result.category || item.classification_status !== nextStatus) {
            reclassified += 1
            touchedBatches.add(item.batch_id)
          }
        }
        for (const batchId of touchedBatches) {
          db.prepare('update expenses_batches set updated_at = ? where id = ?').run(now(), batchId)
        }
        if (reclassified) writeAudit(actor, 'pending_items_reclassified', null, `${trigger === 'startup' ? '服务启动后' : '规则变更后'}自动重新分类 ${reclassified} 个项目`)
        db.prepare('delete from expenses_settings where key = ?').run(RULE_RECLASSIFICATION_PENDING_KEY)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return reclassified
    },
    recalculateOpenBatchAmounts(recognize, actor) {
      let recognized = 0
      db.exec('begin immediate')
      try {
        const items = db.prepare(`
          select i.id, i.batch_id, i.recognition_method, i.extracted_text from expenses_batch_items i
          join expenses_batches b on b.id = i.batch_id
          where i.kind = 'invoice' and i.recognition_method in ('pdf_text', 'ocr') and b.status = 'draft' and i.amount_cents is null
            and i.amount_verification_status in ('missing', 'mismatch') and length(i.extracted_text) > 0
        `).all() as Array<{ id: string; batch_id: string; recognition_method: RecognitionMethod; extracted_text: string }>
        const updateItem = db.prepare("update expenses_batch_items set amount_cents = ?, amount_verification_status = ?, updated_at = ? where id = ? and amount_cents is null and amount_verification_status in ('missing', 'mismatch')")
        const touchedBatches = new Set<string>()
        for (const item of items) {
          if (item.recognition_method === 'ocr' && !isRailwayElectronicTicketText(item.extracted_text)) continue
          const result = recognize(item.extracted_text)
          if (!['verified', 'uppercase_verified'].includes(result.status) || result.amountCents === null) continue
          if (updateItem.run(result.amountCents, result.status, now(), item.id).changes) { recognized += 1; touchedBatches.add(item.batch_id) }
        }
        for (const batchId of touchedBatches) db.prepare('update expenses_batches set updated_at = ? where id = ?').run(now(), batchId)
        if (recognized) writeAudit(actor, 'pending_amounts_recognized', null, `服务启动后自动补齐 ${recognized} 张电子发票金额`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return recognized
    },
    listAudit(actions) {
      const query = actions?.size
        ? db.prepare(`select * from expenses_audit_logs where action in (${[...actions].map(() => '?').join(', ')}) order by created_at desc, id desc limit 200`)
        : db.prepare('select * from expenses_audit_logs order by created_at desc, id desc limit 200')
      return (query.all(...(actions?.size ? [...actions] : [])) as unknown as AuditRow[]).map((row) => ({ id: row.id, actorAuthUserId: row.actor_auth_user_id, actorDisplayName: row.actor_display_name, action: row.action, categoryName: row.category_name, summary: row.summary, createdAt: row.created_at }))
    },
  }
}
