import { randomUUID } from 'node:crypto'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { initializeRepositoryStorage } from './repositoryStorage.js'

import { HttpError } from './httpError.js'
import { extractInvoiceDate } from './invoiceDate.js'
import { recognizeInvoiceTax,type InvoiceType } from './invoiceTax.js'
import type { AuditActor,Batch,BatchAttachment,BatchAttachmentForExport,BatchException,BatchItem,BatchItemForExport,BatchSummary,PdfCornerConfig,PdfCornerField,PdfExportField,PdfExportSettings,RuleBackupSummary,UploadBatchAttachment,UploadBatchItem } from './repositoryTypes.js'
import { builtInItemTypeSet,builtInRuleSet,canonicalCategoryName,effectiveItemTypes,effectiveRules,legacyCategoryAliases,RESERVED_CATEGORY_NAMES,type CustomCategory,type CustomItemType } from './ruleEngine.js'
export const DEFAULT_PDF_CORNER_CONFIG: PdfCornerConfig = { top_left: 'sequence', top_right: 'reimbursement_person', bottom_left: 'category', bottom_right: 'amount' }
export const DEFAULT_PDF_EXPORT_SETTINGS: PdfExportSettings = {
  separator: '/',
  fields: ['sequence', 'filename', 'category', 'amount'],
}

export interface CustomCategoryRow { name: string; original_name: string | null; form: string; keywords_json: string; required_attachments_json: string; note: string; updated_at: string }
interface CustomItemTypeRow { key: string; original_key: string | null; default_category: string; keywords_json: string; context_sensitive: number; context_categories_json: string; note: string; updated_at: string }
export interface AuditRow { id: string; actor_auth_user_id: string; actor_display_name: string; action: string; category_name: string | null; summary: string; created_at: string }
import { currentInvoiceGroups, type InvoiceApprovalGroup } from './invoiceApprovalGroups.js'

export interface BatchRow { invoice_approval_groups_json: string; id: string; owner_auth_user_id: string; title: string; status: string; pdf_corner_config_json: string; last_upload_sequence: number; revision_source_submission_id: string; revision_connection_id: string; revision_serial_number: string; revision_return_reason: string; feishu_target_connection_id: string; feishu_target_approval_code: string; created_at: string; updated_at: string }
export interface BatchSummaryRow extends BatchRow { item_count: number; attachment_count: number }
export interface BatchItemRow extends Omit<BatchItemForExport, 'duplicate_warning' | 'matched_item_type_keys' | 'invoice_type'> { invoice_type: InvoiceType | null; extracted_text: string; matched_item_type_keys_json: string; content_sha256: string; invoice_identity: string | null }
export type BatchAttachmentRow = BatchAttachmentForExport
export interface BatchExceptionRow { id: string; batch_id: string; batch_item_id: string; reason: string; candidates_json: string; matched_keywords_json: string; status: 'open' | 'resolved' | 'dismissed'; resolved_category: string | null; apply_as_default: number | null; resolved_by: string | null; resolved_at: string | null; created_at: string }
const forbiddenName = /[\\/:]/
const baseRules = builtInRuleSet()
export const baseByName = new Map(baseRules.categories.map((category) => [category.name, category]))
export const baseItemTypes = builtInItemTypeSet()
export const baseItemTypeByKey = new Map(baseItemTypes.map((itemType) => [itemType.key, itemType]))
export const MAX_BATCH_ITEM_COUNT = 100
export const MAX_BATCH_ATTACHMENT_COUNT = 20
export const MAX_INVOICE_ATTACHMENT_COUNT = 10
export const MAX_TOTAL_BATCH_ATTACHMENT_COUNT = 100
export const MAX_BATCH_STORED_BYTES = 80 * 1024 * 1024
export const MAX_USER_BATCH_COUNT = 6
export const MAX_CUSTOM_CATEGORY_COUNT = 500
export const MAX_USER_STORED_BYTES = MAX_BATCH_STORED_BYTES * 6
export const DELETED_ITEM_TYPE_NOTE = '用户删除：停用制度开票项目'
export const RULE_RECLASSIFICATION_PENDING_KEY = 'rule_reclassification_pending'

export function now() { return new Date().toISOString() }
export function plainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
export function stableKeywords(value: unknown): string[] {
  const raw = typeof value === 'string' ? value.split(/[，,、\n]+/) : Array.isArray(value) ? value : []
  const result: string[] = []
  for (const word of raw) { if (typeof word === 'string' && word.trim() && !result.includes(word.trim())) result.push(word.trim()) }
  return result
}
function stringList(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [] }
function rowToCustom(row: CustomCategoryRow): CustomCategory { return { ...(row.original_name ? { original_name: row.original_name } : {}), name: row.name, form: row.form, required_attachments: JSON.parse(row.required_attachments_json) as string[], note: row.note } }
function rowToCustomItemType(row: CustomItemTypeRow): CustomItemType { return { ...(row.original_key ? { original_key: row.original_key } : {}), key: row.key, default_category: row.default_category, keywords: JSON.parse(row.keywords_json) as string[], context_sensitive: Boolean(row.context_sensitive), context_categories: stringList(JSON.parse(row.context_categories_json)), note: row.note } }

export function createRepositoryContext({ sqlitePath }: { sqlitePath: string }) {
  const db = openTradaSqlite(sqlitePath)
  initializeRepositoryStorage(db, DEFAULT_PDF_CORNER_CONFIG, DEFAULT_PDF_EXPORT_SETTINGS, now)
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
    const groups = JSON.parse(row.invoice_approval_groups_json) as InvoiceApprovalGroup[]
    return {
      id: row.id,
      owner_auth_user_id: row.owner_auth_user_id,
      title: row.title,
      ...(groups.length ? { invoiceApprovalGroups: currentInvoiceGroups(groups, readBatchItems(row.id)) } : {}),
      status: row.status,
      feishu_target_connection_id: row.feishu_target_connection_id,
      feishu_target_approval_code: row.feishu_target_approval_code,
      created_at: row.created_at,
      updated_at: row.updated_at,
      pdf_corner_config: readPdfCornerConfig(row.pdf_corner_config_json),
      ...(row.revision_source_submission_id ? {
        feishuRevision: {
          sourceSubmissionId: row.revision_source_submission_id,
          connectionId: row.revision_connection_id,
          approvalCode: row.feishu_target_approval_code,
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
  const readBatchAttachments = (batchId: string) => (db.prepare('select * from expenses_batch_attachments where batch_id = ? order by created_at, rowid, id').all(batchId) as unknown as BatchAttachmentRow[]).map((row) => ({ ...row, batch_item_id: row.batch_item_id ?? null }))
  const readBatchExceptions = (batchId: string) => (db.prepare("select * from expenses_exceptions where batch_id = ? and status in ('open', 'resolved') order by created_at, id").all(batchId) as unknown as BatchExceptionRow[])
  const publicAttachment = (row: BatchAttachmentRow): BatchAttachment => {
    const attachment = { ...row, batch_item_id: row.batch_item_id ?? null }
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
  function validateCategoryName(input: unknown, allowedCategories?: ReadonlySet<string>, existingCategory?: string | null): string {
    if (typeof input !== 'string') throw new HttpError(400, 'classification_category 必须是文本')
    const category = input.trim()
    if (!category || category.length > 60) throw new HttpError(400, '分类不能为空且不能超过 60 字')
    if (RESERVED_CATEGORY_NAMES.has(category)) throw new HttpError(400, '请选择有效的报销类目')
    if (category === existingCategory) return category
    if (!allowedCategories) assertDefaultCategory(category)
    else if (!allowedCategories.has(category)) throw new HttpError(400, '请选择当前飞书表单中的费用类型')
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
    if (batch.status === 'pruning') throw new HttpError(409, '该报销批次正在归档清理中。')
    if (batch.status === 'copying') throw new HttpError(409, '退回审批修订正在准备，请稍后重试。')
    if (batch.status === 'resubmit_unknown') throw new HttpError(409, '退回审批的重提结果仍在确认中，当前修改稿已锁定。')
    const deletingItem = db.prepare("select id from expenses_batch_items where batch_id = ? and classification_status = 'deleting' limit 1").get(batchId)
    if (deletingItem) throw new HttpError(409, '该报销批次有发票正在删除，请稍后重试。')
    const deletingAttachment = db.prepare("select id from expenses_batch_attachments where batch_id = ? and status = 'deleting' limit 1").get(batchId)
    if (deletingAttachment) throw new HttpError(409, '该报销批次有行程单正在删除，请稍后重试。')
    return batch
  }
  function touchBatch(batchId: string) {
    const row = db.prepare('select updated_at, invoice_approval_groups_json from expenses_batches where id = ?').get(batchId) as Pick<BatchRow, 'updated_at' | 'invoice_approval_groups_json'> | undefined
    const timestamp = now()
    const next = row && timestamp <= row.updated_at ? new Date(new Date(row.updated_at).getTime() + 1).toISOString() : timestamp
    const groups = row?.invoice_approval_groups_json ?? '[]'
    const currentGroups = groups === '[]' ? groups : JSON.stringify(currentInvoiceGroups(JSON.parse(groups), readBatchItems(batchId)))
    db.prepare('update expenses_batches set updated_at = ?, invoice_approval_groups_json = ? where id = ?').run(next, currentGroups, batchId)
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
      const existingBatchLevelAttachments = existingAttachments.filter((attachment) => !attachment.batch_item_id)
      if (existingItems.length + uploadItems.length > MAX_BATCH_ITEM_COUNT) throw new HttpError(400, `该报销批次最多只能保存 ${MAX_BATCH_ITEM_COUNT} 个发票文件`)
      if (existingBatchLevelAttachments.length + uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_BATCH_ATTACHMENT_COUNT} 个整单附件`)
      if (existingAttachments.length + uploadAttachments.length > MAX_TOTAL_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_TOTAL_BATCH_ATTACHMENT_COUNT} 个附件`)
      const addedBytes = allSizes.reduce((sum, size) => sum + size, 0)
      const batchBytes = existingItems.reduce((sum, item) => sum + item.stored_size_bytes, 0) + existingAttachments.reduce((sum, attachment) => sum + attachment.stored_size_bytes, 0)
      if (batchBytes + addedBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
      const userItemBytes = (db.prepare("select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
      const userAttachmentBytes = (db.prepare("select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
      if (userItemBytes + userAttachmentBytes + addedBytes > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请清理不需要的草稿后再上传。`)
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
          (id,batch_id,batch_item_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at)
          values(?,?,?,?,?,?,?,?,?, 'active',?,?)`)
        for (const attachment of uploadAttachments) insertAttachment.run(attachment.id, batchId, attachment.batchItemId ?? null, attachment.kind, attachment.originalFilename, attachment.storedPath, attachment.storedSizeBytes, attachment.mediaType, attachment.contentSha256, createdAt, createdAt)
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

  return { db, readCustom, readItemTypes, rowToRuleBackupSummary, readCategoryAliases, readEffectiveRules, writeAudit, writeRuleBackup, markRuleReclassificationPending, ruleReclassificationPending, rowToBatch, rowToBatchSummary, withDuplicateWarnings, withDuplicateWarningsForExport, rowToBatchException, readBatch, readBatchItems, readBatchAttachments, readBatchExceptions, publicAttachment, validateCategory, validateItemType, assertDefaultCategory, insertItemType, itemTypeMoveEntry, validateBatchTitle, validateCategoryName, validatePdfCornerConfig, validatePdfExportSettings, requireOwnedBatch, requireMutableBatch, touchBatch, findDefaultableItemType, saveExceptionResolution, saveBatchUpload }
}
