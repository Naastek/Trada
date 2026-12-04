import { randomUUID } from 'node:crypto'
import { extname,join } from 'node:path'
import { createCapabilityPermissions } from './capabilityPermissions.js'
import { extractInvoiceIdentity } from './invoiceIdentity.js'

import { createTargetedBatch,setBatchFeishuTarget } from './batchFeishuTarget.js'
import { validateInvoiceGroups } from './invoiceApprovalGroups.js'
import { HttpError } from './httpError.js'
import { recognizeInvoiceTax,type InvoiceType } from './invoiceTax.js'
import { isRailwayElectronicTicketText } from './railwayTicket.js'
import { AuditRow,baseByName,baseItemTypeByKey,baseItemTypes,BatchAttachmentRow,BatchExceptionRow,BatchItemRow,BatchRow,BatchSummaryRow,createRepositoryContext,CustomCategoryRow,DEFAULT_PDF_CORNER_CONFIG,DEFAULT_PDF_EXPORT_SETTINGS,DELETED_ITEM_TYPE_NOTE,MAX_BATCH_ATTACHMENT_COUNT,MAX_BATCH_ITEM_COUNT,MAX_BATCH_STORED_BYTES,MAX_CUSTOM_CATEGORY_COUNT,MAX_INVOICE_ATTACHMENT_COUNT,MAX_TOTAL_BATCH_ATTACHMENT_COUNT,MAX_USER_BATCH_COUNT,MAX_USER_STORED_BYTES,now,plainObject,RULE_RECLASSIFICATION_PENDING_KEY,stableKeywords } from './repositoryContext.js'
import type { AmountVerificationStatus,Batch,BatchAttachmentForExport,BatchDeletion,BatchException,BatchItemDeletion,BatchItemForExport,BatchRevisionCopy,RecognitionMethod,Repository,RuleBackup,WorkbenchDeletion } from './repositoryTypes.js'
import { builtInRuleSet,classify,effectiveItemTypes,effectiveRules,legacyCategoryAliases,REVIEW_DIR,UNREADABLE_DIR,type CustomCategory,type CustomItemType,type ItemType } from './ruleEngine.js'
export { DEFAULT_PDF_CORNER_CONFIG,DEFAULT_PDF_EXPORT_SETTINGS,DELETED_ITEM_TYPE_NOTE,MAX_BATCH_ATTACHMENT_COUNT,MAX_BATCH_ITEM_COUNT,MAX_BATCH_STORED_BYTES,MAX_CUSTOM_CATEGORY_COUNT,MAX_INVOICE_ATTACHMENT_COUNT,MAX_TOTAL_BATCH_ATTACHMENT_COUNT,MAX_USER_BATCH_COUNT,MAX_USER_STORED_BYTES } from './repositoryContext.js'
export type { AmountVerificationStatus,AttachmentMediaType,AuditActor,AuditEntry,Batch,BatchAttachment,BatchAttachmentForExport,BatchDeletion,BatchException,BatchItem,BatchItemDeletion,BatchItemForExport,BatchRevisionCopy,BatchSummary,DuplicateWarning,FeishuBatchRevision,InvoiceMediaType,PdfCornerConfig,PdfCornerField,PdfCornerSeparator,PdfExportField,PdfExportSettings,RecognitionMethod,Repository,RuleBackup,RuleBackupSummary,UploadBatchAttachment,UploadBatchItem,WorkbenchDeletion } from './repositoryTypes.js'

const PRESERVED_DOCUMENT_ITEM_TYPE_KEYS = new Set(['铁路电子客票'])

function parseMatchedItemTypeKeys(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())).map((entry) => entry.trim())
      : []
  } catch { return [] }
}

function itemTypeMatchesCategory(itemType: ItemType, category: string): boolean {
  return itemType.key === category
    || itemType.default_category === category
    || Boolean(itemType.context_categories?.includes(category))
}

function retainCategoryCompatibleItemTypes(matchedKeysJson: string, category: string, itemTypes: readonly ItemType[]): string[] {
  const byKey = new Map(itemTypes.map((itemType) => [itemType.key, itemType]))
  return parseMatchedItemTypeKeys(matchedKeysJson).filter((key) => {
    if (PRESERVED_DOCUMENT_ITEM_TYPE_KEYS.has(key) || key === category) return true
    const itemType = byKey.get(key)
    return Boolean(itemType && itemTypeMatchesCategory(itemType, category))
  })
}


export function createRepository({ sqlitePath }: { sqlitePath: string }): Repository {
  const { db, readCustom, readItemTypes, rowToRuleBackupSummary, readCategoryAliases, readEffectiveRules, writeAudit, writeRuleBackup, markRuleReclassificationPending, ruleReclassificationPending, rowToBatch, rowToBatchSummary, withDuplicateWarnings, withDuplicateWarningsForExport, rowToBatchException, readBatch, readBatchItems, readBatchAttachments, readBatchExceptions, publicAttachment, validateCategory, validateItemType, assertDefaultCategory, insertItemType, itemTypeMoveEntry, validateBatchTitle, validateCategoryName, validatePdfCornerConfig, validatePdfExportSettings, requireOwnedBatch, requireMutableBatch, touchBatch, findDefaultableItemType, saveExceptionResolution, saveBatchUpload } = createRepositoryContext({ sqlitePath })

  return {
    sqliteDb: db,
    permissions: createCapabilityPermissions(db),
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
    createBatch(title, actor, target) {
      return createTargetedBatch(db, validateBatchTitle(title), actor, target, MAX_USER_BATCH_COUNT, DEFAULT_PDF_CORNER_CONFIG, { writeAudit })
    },
    renameBatch(batchId, title, actor) {
      if (typeof title !== 'string') throw new HttpError(400, 'title 必须是文本')
      const nextTitle = validateBatchTitle(title)
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        db.prepare('update expenses_batches set title = ? where id = ? and owner_auth_user_id = ?').run(nextTitle, batchId, actor.authUserId)
        touchBatch(batchId)
        writeAudit(actor, 'batch_renamed', null, `重命名报销批次：${batchId}`)
        const updated = rowToBatch(requireOwnedBatch(batchId, actor.authUserId))
        db.exec('commit')
        return updated
      } catch (error) { db.exec('rollback'); throw error }
    },
    setBatchFeishuTarget(batchId, target, expectedUpdatedAt, actor) {
      return setBatchFeishuTarget(db, batchId, target, expectedUpdatedAt, actor, { requireMutableBatch, touchBatch, writeAudit, readBatch: () => rowToBatch(requireOwnedBatch(batchId, actor.authUserId)) })
    },
    prepareBatchRevision(sourceBatchId, revisionBatchId, destinationDirectory, revision, actor) {
      const copies: BatchRevisionCopy[] = []
      db.exec('begin immediate')
      try {
        const source = requireOwnedBatch(sourceBatchId, actor.authUserId)
        if (source.status !== 'submitted') throw new HttpError(409, '原报销批次尚未提交，不能创建退回修订。')
        if (db.prepare('select 1 from expenses_batches where id = ?').get(revisionBatchId)) throw new HttpError(409, '退回修订批次已存在。')
        const existingBatchCount = (db.prepare("select count(*) as count from expenses_batches where owner_auth_user_id = ? and status not in ('submitted', 'pruning')").get(actor.authUserId) as { count: number }).count
        if (existingBatchCount >= MAX_USER_BATCH_COUNT) throw new HttpError(409, `每个账号最多保留 ${MAX_USER_BATCH_COUNT} 个报销批次。请先删除不再需要的草稿。`)
        const sourceItems = readBatchItems(sourceBatchId)
        const sourceAttachments = readBatchAttachments(sourceBatchId).filter((attachment) => attachment.status === 'active')
        const copiedBytes = sourceItems.reduce((total, item) => total + item.stored_size_bytes, 0)
          + sourceAttachments.reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
        const userItemBytes = (db.prepare("select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(actor.authUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare("select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(actor.authUserId) as { total_stored_bytes: number }).total_stored_bytes
        if (userItemBytes + userAttachmentBytes + copiedBytes > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请清理不需要的草稿后再创建退回修订。`)
        const createdAt = now()
        db.prepare(`insert into expenses_batches(
          id,owner_auth_user_id,title,status,pdf_corner_config_json,last_upload_sequence,
          revision_source_submission_id,revision_connection_id,revision_serial_number,revision_return_reason,
          feishu_target_connection_id,feishu_target_approval_code,created_at,updated_at
        ) values(?,?,?,'copying',?,?,?,?,?,?,?,?,?,?)`).run(
          revisionBatchId,
          actor.authUserId,
          source.title,
          source.pdf_corner_config_json,
          source.last_upload_sequence,
          revision.sourceSubmissionId,
          revision.connectionId,
          revision.serialNumber,
          revision.returnReason,
          revision.connectionId,
          revision.approvalCode,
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
        const groups = rowToBatch(source).invoiceApprovalGroups ?? []
        if (groups.length) {
          const copiedGroups = groups.map((group) => ({ ...group, itemIds: group.itemIds.flatMap((id) => { const mapped = itemIds.get(id); return mapped ? [mapped] : [] }) }))
          db.prepare('update expenses_batches set invoice_approval_groups_json = ? where id = ?').run(JSON.stringify(copiedGroups), revisionBatchId)
        }
        const insertAttachment = db.prepare(`insert into expenses_batch_attachments(
          id,batch_id,batch_item_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at
        ) values(?,?,?,?,?,?,?,?,?, 'active',?,?)`)
        for (const attachment of sourceAttachments) {
          const id = randomUUID()
          const destinationPath = join(destinationDirectory, `${id}${extname(attachment.stored_path)}`)
          copies.push({ sourcePath: attachment.stored_path, destinationPath })
          const copiedItemId = attachment.batch_item_id ? itemIds.get(attachment.batch_item_id) ?? null : null
          insertAttachment.run(id, revisionBatchId, copiedItemId, attachment.kind, attachment.original_filename, destinationPath, attachment.stored_size_bytes, attachment.media_type, attachment.content_sha256, createdAt, createdAt)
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
        where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')
        order by b.updated_at desc, b.id desc`).all(ownerAuthUserId) as unknown as BatchSummaryRow[]).map(rowToBatchSummary)
    },
    saveInvoiceApprovalGroups(batchId, expectedUpdatedAt, input, actor, selection, allowedCategories) {
      db.exec('begin immediate')
      try {
        const batch = requireMutableBatch(batchId, actor.authUserId)
        if (batch.updated_at !== expectedUpdatedAt) throw new HttpError(409, '报销批次已变化，请刷新后重试')
        const previous = rowToBatch(batch).invoiceApprovalGroups ?? []
        const validCategories = allowedCategories ?? new Set(readEffectiveRules().categories.map((category) => category.name))
        const groups = selection ? previous : validateInvoiceGroups(input, previous, readBatchItems(batchId), validCategories)
        if (selection) {
          const group = groups.find((entry) => entry.id === selection.groupId)
          if (!group) throw new HttpError(400, '未找到该发票组')
          if (selection.instanceCode) group.bindings = { [selection.widgetId]: { instanceCode: selection.instanceCode, label: selection.label } }
          else delete group.bindings[selection.widgetId]
        }
        db.prepare('update expenses_batches set invoice_approval_groups_json = ? where id = ?').run(JSON.stringify(groups), batchId)
        touchBatch(batchId)
        writeAudit(actor, selection ? 'batch_invoice_approval_selected' : 'batch_invoice_groups_saved', null, `保存发票分组：${batchId}`)
        const result = rowToBatch(requireOwnedBatch(batchId, actor.authUserId))
        db.exec('commit')
        return result
      } catch (error) { db.exec('rollback'); throw error }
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
    getHistoryBatchExportDetail(id) {
      const batch = db.prepare('select * from expenses_batches where id = ?').get(id) as unknown as BatchRow | undefined
      if (!batch || batch.status === 'pruning') return undefined
      const items = readBatchItems(id)
      const byId = new Map(items.map((item) => [item.id, item]))
      return {
        batch: rowToBatch(batch),
        items: withDuplicateWarningsForExport(items),
        attachments: readBatchAttachments(id),
        exceptions: readBatchExceptions(id).map((exception) => rowToBatchException(exception, byId.get(exception.batch_item_id))),
      }
    },
    beginSubmissionArchiveBatchPrune(batchIds, ownerAuthUserId) {
      const uniqueIds = [...new Set(batchIds.filter(Boolean))]
      if (!uniqueIds.length) return { batchIds: [], storedPaths: [] }
      let markedIds: string[] = []
      let storedPaths: string[] = []
      db.exec('begin immediate')
      try {
        const hasFeishuSubmissions = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_submissions'").get())
        const hasFeishuRevisions = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_revisions'").get())
        const placeholders = uniqueIds.map(() => '?').join(',')
        const safetyClauses = [
          hasFeishuRevisions
            ? `and not exists (
                select 1 from expenses_feishu_revisions r
                where r.batch_id = expenses_batches.id and r.status in ('copying','draft','processing','unknown')
              )`
            : '',
          hasFeishuRevisions && hasFeishuSubmissions
            ? `and not exists (
                select 1 from expenses_feishu_revisions r
                join expenses_feishu_submissions s on s.id = r.source_submission_id
                where (s.batch_id = expenses_batches.id or r.batch_id = expenses_batches.id)
                  and exists (
                    select 1 from expenses_feishu_revisions active
                    where active.source_submission_id = s.id and active.status in ('copying','draft','processing','unknown')
                  )
              )`
            : '',
          hasFeishuSubmissions
            ? `and not exists (
                select 1 from expenses_feishu_submissions s
                where (s.batch_id = expenses_batches.id
                  ${hasFeishuRevisions ? 'or exists (select 1 from expenses_feishu_revisions r where r.source_submission_id = s.id and r.batch_id = expenses_batches.id)' : ''})
                  and s.return_task_id <> ''
              )`
            : '',
        ].filter(Boolean).join('\n')
        const rows = db.prepare(`select id, status from expenses_batches where owner_auth_user_id = ? and id in (${placeholders}) and status in ('submitted', 'pruning') ${safetyClauses}`).all(ownerAuthUserId, ...uniqueIds) as Array<{ id: string; status: string }>
        markedIds = rows.map((row) => row.id)
        if (markedIds.length) {
          const markedPlaceholders = markedIds.map(() => '?').join(',')
          db.prepare(`update expenses_batches set status = 'pruning', updated_at = ? where owner_auth_user_id = ? and id in (${markedPlaceholders}) and status = 'submitted'`).run(now(), ownerAuthUserId, ...markedIds)
          const itemPaths = (db.prepare(`select stored_path from expenses_batch_items where batch_id in (${markedPlaceholders})`).all(...markedIds) as Array<{ stored_path: string }>).map((row) => row.stored_path)
          const attachmentPaths = (db.prepare(`select stored_path from expenses_batch_attachments where batch_id in (${markedPlaceholders})`).all(...markedIds) as Array<{ stored_path: string }>).map((row) => row.stored_path)
          const hasSubmissionFiles = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_submission_files'").get())
          const snapshotPaths = hasSubmissionFiles
            ? (db.prepare(`select stored_path from expenses_submission_files where batch_id in (${markedPlaceholders})`).all(...markedIds) as Array<{ stored_path: string }>).map((row) => row.stored_path)
            : []
          storedPaths = [...new Set([...itemPaths, ...attachmentPaths, ...snapshotPaths])]
        }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return { batchIds: markedIds, storedPaths }
    },
    finishSubmissionArchiveBatchPrune(input) {
      const uniqueIds = [...new Set(input.batchIds.filter(Boolean))]
      db.exec('begin immediate')
      try {
        if (uniqueIds.length) {
          const placeholders = uniqueIds.map(() => '?').join(',')
          const confirmedIds = (db.prepare(`select id from expenses_batches where owner_auth_user_id = ? and status = 'pruning' and id in (${placeholders})`).all(input.ownerAuthUserId, ...uniqueIds) as Array<{ id: string }>).map((row) => row.id)
          if (confirmedIds.length) {
            const confirmedPlaceholders = confirmedIds.map(() => '?').join(',')
            db.prepare(`delete from expenses_exceptions where batch_id in (${confirmedPlaceholders})`).run(...confirmedIds)
            db.prepare(`delete from expenses_batch_items where batch_id in (${confirmedPlaceholders})`).run(...confirmedIds)
            db.prepare(`delete from expenses_batch_attachments where batch_id in (${confirmedPlaceholders})`).run(...confirmedIds)
            if (db.prepare("select 1 from sqlite_master where type='table' and name='expenses_submission_files'").get()) {
              db.prepare(`delete from expenses_submission_files where batch_id in (${confirmedPlaceholders})`).run(...confirmedIds)
            }
            db.prepare(`delete from expenses_batches where owner_auth_user_id = ? and status = 'pruning' and id in (${confirmedPlaceholders})`).run(input.ownerAuthUserId, ...confirmedIds)
          }
        }
        if (input.submissionId && input.prunedAt && db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_submissions'").get()) {
          db.prepare("update expenses_feishu_submissions set detail_pruned_at = ? where id = ? and owner_auth_user_id = ? and detail_pruned_at = ''").run(input.prunedAt, input.submissionId, input.ownerAuthUserId)
        }
        if (input.summary) {
          writeAudit(input.actor ?? { authUserId: input.ownerAuthUserId, displayName: '系统归档清理' }, 'submission_archive_pruned', null, input.summary)
        }
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    listPruningBatchCleanupTargets() {
      const rows = db.prepare("select id, owner_auth_user_id from expenses_batches where status = 'pruning'").all() as Array<{ id: string; owner_auth_user_id: string }>
      const hasSubmissionFiles = Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='expenses_submission_files'").get())
      return rows.map((row) => {
        const itemPaths = (db.prepare('select stored_path from expenses_batch_items where batch_id = ?').all(row.id) as Array<{ stored_path: string }>).map((entry) => entry.stored_path)
        const attachmentPaths = (db.prepare('select stored_path from expenses_batch_attachments where batch_id = ?').all(row.id) as Array<{ stored_path: string }>).map((entry) => entry.stored_path)
        const snapshotPaths = hasSubmissionFiles
          ? (db.prepare('select stored_path from expenses_submission_files where batch_id = ?').all(row.id) as Array<{ stored_path: string }>).map((entry) => entry.stored_path)
          : []
        return { batchId: row.id, ownerAuthUserId: row.owner_auth_user_id, storedPaths: [...new Set([...itemPaths, ...attachmentPaths, ...snapshotPaths])] }
      })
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
    rerecognizeBatchItem(batchId, itemId, input, actor, allowedCategories) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        const item = db.prepare('select * from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as unknown as BatchItemRow | undefined
        if (!item) throw new HttpError(404, '未找到该批次项目')
        if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以重新识别')
        const category = validateCategoryName(input.classificationCategory, allowedCategories, item.classification_category)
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
        const batches = db.prepare("select * from expenses_batches where owner_auth_user_id = ? and status not in ('submitted', 'pruning') order by created_at, id").all(actor.authUserId) as unknown as BatchRow[]
        if (batches.some((batch) => !['draft', 'deleting'].includes(batch.status))) throw new HttpError(409, '当前工作台有报销批次正在处理或等待重提确认，不能清空。')
        const batchIds = batches.map((batch) => batch.id)
        if (batchIds.length) {
          const deletingItem = db.prepare(`select id from expenses_batch_items where batch_id in (${batchIds.map(() => '?').join(',')}) and classification_status = 'deleting' limit 1`).get(...batchIds)
          if (deletingItem) throw new HttpError(409, '当前工作台有发票正在删除，请稍后重试。')
          const deletingAttachment = db.prepare(`select id from expenses_batch_attachments where batch_id in (${batchIds.map(() => '?').join(',')}) and status = 'deleting' limit 1`).get(...batchIds)
          if (deletingAttachment) throw new HttpError(409, '当前工作台有行程单正在删除，请稍后重试。')
          db.prepare("update expenses_batches set status = 'deleting', updated_at = ? where owner_auth_user_id = ? and status not in ('submitted', 'pruning')").run(now(), actor.authUserId)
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
        const otherDeletingAttachment = db.prepare("select id from expenses_batch_attachments where batch_id = ? and status = 'deleting' and (batch_item_id is null or batch_item_id <> ?) limit 1").get(batchId, itemId)
        if (otherDeletingAttachment) throw new HttpError(409, '该报销批次有其他附件正在删除，请稍后重试。')
        const itemAttachments = db.prepare('select * from expenses_batch_attachments where batch_id = ? and batch_item_id = ? order by created_at, id').all(batchId, itemId) as unknown as BatchAttachmentRow[]
        if (item.classification_status !== 'deleting') {
          const anotherDeletion = db.prepare("select id from expenses_batch_items where batch_id = ? and classification_status = 'deleting' and id <> ? limit 1").get(batchId, itemId)
          if (anotherDeletion) throw new HttpError(409, '该报销批次有其他发票正在删除，请稍后重试。')
          const updatedAt = now()
          db.prepare("update expenses_batch_items set classification_status = 'deleting', updated_at = ? where id = ? and batch_id = ?").run(updatedAt, itemId, batchId)
          if (itemAttachments.length) {
            db.prepare("update expenses_batch_attachments set status = 'deleting', updated_at = ? where batch_id = ? and batch_item_id = ?").run(updatedAt, batchId, itemId)
          }
        } else if (itemAttachments.some((attachment) => attachment.status !== 'deleting')) {
          db.prepare("update expenses_batch_attachments set status = 'deleting', updated_at = ? where batch_id = ? and batch_item_id = ?").run(now(), batchId, itemId)
        }
        deletion = { storedPaths: [item.stored_path, ...itemAttachments.map((attachment) => attachment.stored_path)] }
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
        db.prepare('delete from expenses_batch_attachments where batch_id = ? and batch_item_id = ?').run(batchId, itemId)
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
        const userItemBytes = (db.prepare("select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare("select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userStoredBytes = userItemBytes + userAttachmentBytes
        if (userStoredBytes + uploadItems.reduce((total, item) => total + item.storedSizeBytes, 0) > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请清理不需要的草稿后再上传。`)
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
      if (!uploadAttachments.length || uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `请上传 1 到 ${MAX_BATCH_ATTACHMENT_COUNT} 个整单附件`)
      if (uploadAttachments.some((attachment) => attachment.kind !== 'itinerary')) throw new HttpError(400, '附件类型无效')
      if (uploadAttachments.some((attachment) => !Number.isSafeInteger(attachment.storedSizeBytes) || attachment.storedSizeBytes < 0)) throw new HttpError(400, '上传文件大小无效')
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, ownerAuthUserId)
        const existingAttachments = readBatchAttachments(batchId)
        const existingBatchLevel = existingAttachments.filter((attachment) => !attachment.batch_item_id)
        if (existingBatchLevel.length + uploadAttachments.length > MAX_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_BATCH_ATTACHMENT_COUNT} 个整单附件`)
        if (existingAttachments.length + uploadAttachments.length > MAX_TOTAL_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_TOTAL_BATCH_ATTACHMENT_COUNT} 个附件`)
        if (existingAttachments.some((attachment) => attachment.status !== 'active')) throw new HttpError(409, '该报销批次有附件正在删除，请稍后重试。')
        const itemBytes = readBatchItems(batchId).reduce((total, item) => total + item.stored_size_bytes, 0)
        const attachmentBytes = existingAttachments.reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
          + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0)
        if (itemBytes + attachmentBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
        const userItemBytes = (db.prepare("select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare("select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        if (userItemBytes + userAttachmentBytes + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0) > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请清理不需要的草稿后再上传。`)
        const insert = db.prepare(`insert into expenses_batch_attachments
          (id,batch_id,batch_item_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at)
          values(?,?,null,?,?,?,?,?,?, 'active',?,?)`)
        const createdAt = now()
        for (const attachment of uploadAttachments) {
          insert.run(attachment.id, batchId, attachment.kind, attachment.originalFilename, attachment.storedPath, attachment.storedSizeBytes, attachment.mediaType, attachment.contentSha256, createdAt, createdAt)
        }
        touchBatch(batchId)
        writeAudit(actor, 'batch_itineraries_attached', null, `添加报销整单附件：${uploadAttachments.length} 个`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      const uploadedIds = new Set(uploadAttachments.map((attachment) => attachment.id))
      return readBatchAttachments(batchId).filter((attachment) => uploadedIds.has(attachment.id)).map(publicAttachment)
    },
    addBatchItemAttachments(batchId, itemId, ownerAuthUserId, uploadAttachments, actor) {
      if (!uploadAttachments.length || uploadAttachments.length > MAX_INVOICE_ATTACHMENT_COUNT) throw new HttpError(400, `单张发票每次请上传 1 到 ${MAX_INVOICE_ATTACHMENT_COUNT} 个附件`)
      if (uploadAttachments.some((attachment) => attachment.kind !== 'itinerary')) throw new HttpError(400, '附件类型无效')
      if (uploadAttachments.some((attachment) => !Number.isSafeInteger(attachment.storedSizeBytes) || attachment.storedSizeBytes < 0)) throw new HttpError(400, '上传文件大小无效')
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, ownerAuthUserId)
        const item = db.prepare('select id, kind, classification_status from expenses_batch_items where id = ? and batch_id = ?').get(itemId, batchId) as { id: string; kind: string; classification_status: string } | undefined
        if (!item) throw new HttpError(404, '未找到该发票')
        if (item.kind !== 'invoice') throw new HttpError(400, '只有发票可以上传发票附件')
        if (item.classification_status === 'deleting') throw new HttpError(409, '该发票正在删除，不能上传附件。')
        const existingAttachments = readBatchAttachments(batchId)
        const existingForItem = existingAttachments.filter((attachment) => attachment.batch_item_id === itemId)
        if (existingForItem.length + uploadAttachments.length > MAX_INVOICE_ATTACHMENT_COUNT) throw new HttpError(400, `单张发票最多只能保存 ${MAX_INVOICE_ATTACHMENT_COUNT} 个附件`)
        if (existingAttachments.length + uploadAttachments.length > MAX_TOTAL_BATCH_ATTACHMENT_COUNT) throw new HttpError(400, `每个报销批次最多只能保存 ${MAX_TOTAL_BATCH_ATTACHMENT_COUNT} 个附件`)
        if (existingAttachments.some((attachment) => attachment.status !== 'active')) throw new HttpError(409, '该报销批次有附件正在删除，请稍后重试。')
        const itemBytes = readBatchItems(batchId).reduce((total, entry) => total + entry.stored_size_bytes, 0)
        const attachmentBytes = existingAttachments.reduce((total, attachment) => total + attachment.stored_size_bytes, 0)
          + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0)
        if (itemBytes + attachmentBytes > MAX_BATCH_STORED_BYTES) throw new HttpError(400, `该报销批次文件总大小不能超过 ${Math.floor(MAX_BATCH_STORED_BYTES / 1024 / 1024)} MiB，请新建批次或分拆报销材料。`)
        const userItemBytes = (db.prepare("select coalesce(sum(i.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_items i join expenses_batches b on b.id = i.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        const userAttachmentBytes = (db.prepare("select coalesce(sum(a.stored_size_bytes), 0) as total_stored_bytes from expenses_batch_attachments a join expenses_batches b on b.id = a.batch_id where b.owner_auth_user_id = ? and b.status not in ('submitted', 'pruning')").get(ownerAuthUserId) as { total_stored_bytes: number }).total_stored_bytes
        if (userItemBytes + userAttachmentBytes + uploadAttachments.reduce((total, attachment) => total + attachment.storedSizeBytes, 0) > MAX_USER_STORED_BYTES) throw new HttpError(400, `当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB，请清理不需要的草稿后再上传。`)
        const insert = db.prepare(`insert into expenses_batch_attachments
          (id,batch_id,batch_item_id,kind,original_filename,stored_path,stored_size_bytes,media_type,content_sha256,status,created_at,updated_at)
          values(?,?,?,?,?,?,?,?,?, 'active',?,?)`)
        const createdAt = now()
        for (const attachment of uploadAttachments) {
          insert.run(attachment.id, batchId, itemId, attachment.kind, attachment.originalFilename, attachment.storedPath, attachment.storedSizeBytes, attachment.mediaType, attachment.contentSha256, createdAt, createdAt)
        }
        touchBatch(batchId)
        writeAudit(actor, 'batch_item_attachments_added', null, `为发票 ${itemId} 添加附件：${uploadAttachments.length} 个`)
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
        if (!row) throw new HttpError(404, '未找到该附件')
        const deletingItem = db.prepare("select id from expenses_batch_items where batch_id = ? and classification_status = 'deleting' limit 1").get(batchId)
        if (deletingItem) throw new HttpError(409, '该报销批次有发票正在删除，请稍后重试。')
        if (row.status !== 'deleting') {
          const anotherDeletion = db.prepare("select id from expenses_batch_attachments where batch_id = ? and status = 'deleting' and id <> ? limit 1").get(batchId, attachmentId)
          if (anotherDeletion) throw new HttpError(409, '该报销批次有其他附件正在删除，请稍后重试。')
          const updatedAt = now()
          db.prepare("update expenses_batch_attachments set status = 'deleting', updated_at = ? where id = ? and batch_id = ?").run(updatedAt, attachmentId, batchId)
          attachment = { ...row, batch_item_id: row.batch_item_id ?? null, status: 'deleting', updated_at: updatedAt }
        } else attachment = { ...row, batch_item_id: row.batch_item_id ?? null }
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
    updateBatchItem(batchId, itemId, input, actor, allowedCategories) {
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
          category = validateCategoryName(input.classification_category, allowedCategories, item.classification_category)
          changes.push("classification_category = ?", "classification_status = 'confirmed'")
          params.push(category)
          if (category !== item.classification_category) {
            const retainedKeysJson = JSON.stringify(retainCategoryCompatibleItemTypes(item.matched_item_type_keys_json, category, readEffectiveRules().item_types))
            if (retainedKeysJson !== item.matched_item_type_keys_json) {
              changes.push('matched_item_type_keys_json = ?')
              params.push(retainedKeysJson)
            }
          }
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
    reclassifyBatchItems(batchId, input, actor, allowedCategories) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!plainObject(input) || !Array.isArray(input.item_ids)) throw new HttpError(400, 'item_ids 必须是项目 ID 数组')
        const itemIds = input.item_ids.map((id) => typeof id === 'string' ? id.trim() : '')
        if (!itemIds.length || itemIds.length > MAX_BATCH_ITEM_COUNT || itemIds.some((id) => !id) || new Set(itemIds).size !== itemIds.length) throw new HttpError(400, `item_ids 必须包含 1 到 ${MAX_BATCH_ITEM_COUNT} 个不重复的项目 ID`)
        const category = validateCategoryName(input.category, allowedCategories)
        const placeholders = itemIds.map(() => '?').join(', ')
        const selectedItems = db.prepare(`select * from expenses_batch_items where batch_id = ? and id in (${placeholders})`).all(batchId, ...itemIds) as unknown as BatchItemRow[]
        if (selectedItems.length !== itemIds.length) throw new HttpError(404, '部分所选发票不属于当前批次')
        if (selectedItems.some((item) => item.kind !== 'invoice')) throw new HttpError(400, '只能批量调整发票分类')
        const changedItems = selectedItems.filter((item) => item.classification_category !== category)
        const currentItemTypes = changedItems.length ? readEffectiveRules().item_types : []
        const updatedAt = now()
        const updateItem = db.prepare("update expenses_batch_items set matched_item_type_keys_json = ?, classification_category = ?, classification_status = 'confirmed', information_confirmed = 0, updated_at = ? where id = ? and batch_id = ?")
        const findException = db.prepare("select * from expenses_exceptions where batch_id = ? and batch_item_id = ? and status = 'open' order by created_at limit 1")
        for (const item of changedItems) {
          const retainedKeysJson = JSON.stringify(retainCategoryCompatibleItemTypes(item.matched_item_type_keys_json, category, currentItemTypes))
          updateItem.run(retainedKeysJson, category, updatedAt, item.id, batchId)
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
    updateBatchItemsNote(batchId, input, actor) {
      db.exec('begin immediate')
      try {
        requireMutableBatch(batchId, actor.authUserId)
        if (!plainObject(input) || !Array.isArray(input.item_ids)) throw new HttpError(400, 'item_ids 必须是项目 ID 数组')
        const itemIds = input.item_ids.map((id) => typeof id === 'string' ? id.trim() : '')
        if (!itemIds.length || itemIds.length > MAX_BATCH_ITEM_COUNT || itemIds.some((id) => !id) || new Set(itemIds).size !== itemIds.length) throw new HttpError(400, `item_ids 必须包含 1 到 ${MAX_BATCH_ITEM_COUNT} 个不重复的项目 ID`)
        if (typeof input.note !== 'string' || input.note.trim().length > 500) throw new HttpError(400, '备注不能超过 500 字')
        const note = input.note.trim()
        const placeholders = itemIds.map(() => '?').join(', ')
        const selectedItems = db.prepare(`select * from expenses_batch_items where batch_id = ? and id in (${placeholders})`).all(batchId, ...itemIds) as unknown as BatchItemRow[]
        if (selectedItems.length !== itemIds.length) throw new HttpError(404, '部分所选发票不属于当前批次')
        if (selectedItems.some((item) => item.kind !== 'invoice')) throw new HttpError(400, '只能批量修改发票备注')
        const changedItems = selectedItems.filter((item) => (item.note ?? '') !== note)
        const updatedAt = now()
        const updateItem = db.prepare('update expenses_batch_items set note = ?, updated_at = ? where id = ? and batch_id = ?')
        for (const item of changedItems) {
          updateItem.run(note, updatedAt, item.id, batchId)
        }
        if (changedItems.length) {
          touchBatch(batchId)
          writeAudit(actor, 'batch_items_note_updated', null, `批量更新报销批次 ${batchId} 的 ${changedItems.length} 张发票备注（项目：${changedItems.map((item) => item.id).join('、')}）`)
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
    resolveBatchException(batchId, exceptionId, input, actor, allowedCategories) {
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
          resolvedCategory = validateCategoryName(input.category, allowedCategories)
          const applyAsDefault = input.applyAsDefault === true
          if (applyAsDefault) {
            assertDefaultCategory(resolvedCategory)
            const itemTypeKey = findDefaultableItemType(item, typeof input.itemTypeKey === 'string' ? input.itemTypeKey.trim() : undefined)
            const itemType = itemTypeMoveEntry(itemTypeKey, resolvedCategory)
            insertItemType(itemType)
            markRuleReclassificationPending(actor)
            writeAudit(actor, 'item_type_moved', itemType.key, `异常处理设为默认分类：${itemType.key} → ${resolvedCategory}`)
            writeRuleBackup(actor, `从报销批次调整规则：${itemType.key} → ${resolvedCategory}`)
          }
          const retainedKeysJson = JSON.stringify(retainCategoryCompatibleItemTypes(item.matched_item_type_keys_json, resolvedCategory, readEffectiveRules().item_types))
          db.prepare("update expenses_batch_items set matched_item_type_keys_json = ?, classification_category = ?, classification_status = 'confirmed', updated_at = ? where id = ?").run(retainedKeysJson, resolvedCategory, now(), item.id)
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
        const rules = readEffectiveRules()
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
        const confirmedItems = db.prepare(`
          select i.* from expenses_batch_items i
          join expenses_batches b on b.id = i.batch_id
          where i.kind = 'invoice' and b.status = 'draft' and i.classification_status = 'confirmed'
        `).all() as unknown as BatchItemRow[]
        const updateItem = db.prepare('update expenses_batch_items set matched_item_type_keys_json = ?, classification_category = ?, classification_status = ?, updated_at = ? where id = ?')
        const updateConfirmedItemTypes = db.prepare('update expenses_batch_items set matched_item_type_keys_json = ?, updated_at = ? where id = ?')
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
        for (const item of confirmedItems) {
          const result = classify(item.extracted_text || item.extracted_text_excerpt, item.original_filename, item.original_filename, rules, folders)
          const matchedKeys = rules.item_types.filter((itemType) => itemType.keywords.some((keyword) => result.matched_keywords.includes(keyword))).map((itemType) => itemType.key)
          const previousKeys = parseMatchedItemTypeKeys(item.matched_item_type_keys_json)
          const preservedKeys = previousKeys.filter((key) => PRESERVED_DOCUMENT_ITEM_TYPE_KEYS.has(key) && !matchedKeys.includes(key))
          const candidateKeys = [...matchedKeys, ...preservedKeys]
          const nextKeys = previousKeys.length > 0
            ? candidateKeys
            : item.classification_category
              ? retainCategoryCompatibleItemTypes(JSON.stringify(candidateKeys), item.classification_category, rules.item_types)
              : []
          const nextKeysJson = JSON.stringify(nextKeys)
          if (nextKeysJson !== item.matched_item_type_keys_json) {
            updateConfirmedItemTypes.run(nextKeysJson, now(), item.id)
            touchedBatches.add(item.batch_id)
          }
        }
        for (const batchId of touchedBatches) {
          touchBatch(batchId)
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
        for (const batchId of touchedBatches) touchBatch(batchId)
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
