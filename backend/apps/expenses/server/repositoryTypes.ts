import type { DatabaseSync } from 'node:sqlite'
import type { CapabilityPermissions } from './capabilityPermissions.js'
import type { InvoiceType } from './invoiceTax.js'
import type { CustomCategory, CustomItemType, RuleSet } from './ruleEngine.js'

export interface AuditActor { authUserId: string; displayName: string }
export interface AuditEntry { id: string; actorAuthUserId: string; actorDisplayName: string; action: string; categoryName: string | null; summary: string; createdAt: string }
export interface RuleBackupSummary { id: string; reason: string; actorAuthUserId: string; actorDisplayName: string; createdAt: string }
export interface RuleBackup extends RuleBackupSummary { snapshot: { categories: CustomCategory[]; item_types: CustomItemType[]; effective_rules: RuleSet } }
export type PdfCornerField = 'sequence' | 'reimbursement_person' | 'category' | 'amount' | 'filename' | 'note' | 'none'
export interface PdfCornerConfig { top_left: PdfCornerField; top_right: PdfCornerField; bottom_left: PdfCornerField; bottom_right: PdfCornerField }
export type PdfExportField = Exclude<PdfCornerField, 'none' | 'reimbursement_person'> | 'reimbursement_date'
export type PdfCornerSeparator = '/' | '-'
export interface PdfExportSettings { separator: PdfCornerSeparator; fields: PdfExportField[] }
export interface FeishuBatchRevision {
  sourceSubmissionId: string
  connectionId: string
  approvalCode: string
  serialNumber: string
  returnReason: string
}
import type { InvoiceApprovalGroup } from './invoiceApprovalGroups.js'

export interface Batch { invoiceApprovalGroups?: InvoiceApprovalGroup[]; id: string; owner_auth_user_id: string; title: string; status: string; pdf_corner_config: PdfCornerConfig; feishu_target_connection_id: string; feishu_target_approval_code: string; feishuRevision?: FeishuBatchRevision; created_at: string; updated_at: string }
export interface BatchSummary extends Batch { item_count: number; attachment_count: number }
export interface BatchDeletion { storedPaths: string[] }
export interface WorkbenchDeletion extends BatchDeletion { batchIds: string[] }
export interface BatchItemDeletion { storedPaths: string[] }
export interface BatchRevisionCopy { sourcePath: string; destinationPath: string }
export interface DuplicateWarning { duplicate_of_item_id: string; reason: '文件内容完全相同' | '发票代码和号码相同' | '发票号码相同' }
export type AmountVerificationStatus = 'verified' | 'uppercase_verified' | 'missing' | 'mismatch' | 'manual'
export type RecognitionMethod = 'pdf_text' | 'ocr' | 'none'
export type InvoiceMediaType = 'application/pdf' | 'image/jpeg' | 'image/png'
export type AttachmentMediaType =
  | InvoiceMediaType
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/msword'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.ms-excel'
  | 'text/csv'
  | 'text/plain'
  | 'application/zip'
export interface BatchItem { id: string; batch_id: string; kind: 'invoice' | 'itinerary'; original_filename: string; stored_size_bytes: number; extracted_text_excerpt: string; matched_item_type_keys: string[]; classification_category: string | null; classification_status: 'auto' | 'confirmed' | 'exception' | 'deleting'; amount_cents: number | null; amount_verification_status: AmountVerificationStatus; invoice_type: InvoiceType; invoice_date?: string | null; tax_amount_cents: number | null; information_confirmed: boolean; media_type: InvoiceMediaType; recognition_method: RecognitionMethod; requires_manual_review: boolean; note: string; paired_item_id: string | null; sort_order: number; upload_sequence: number; duplicate_warning: DuplicateWarning | null; created_at: string; updated_at: string }
/** Internal-only item shape for reading stored PDFs during server-side export. */
export interface BatchItemForExport extends BatchItem { stored_path: string; reimbursement_person: string; media_type: InvoiceMediaType }
export interface BatchAttachment { id: string; batch_id: string; batch_item_id: string | null; kind: 'itinerary'; original_filename: string; stored_size_bytes: number; media_type: AttachmentMediaType; content_sha256: string; status: 'active' | 'deleting'; created_at: string; updated_at: string }
/** Internal-only attachment shape for file serving and Feishu submission. */
export interface BatchAttachmentForExport extends BatchAttachment { stored_path: string }
export interface BatchException { id: string; batch_id: string; batch_item_id: string; reason: string; candidates: string[]; matched_keywords: string[]; item_type_candidates: Array<{ key: string; default_category: string }>; status: 'open' | 'resolved' | 'dismissed'; resolved_category: string | null; apply_as_default: boolean | null; resolved_by: string | null; resolved_at: string | null; created_at: string }
export interface UploadBatchItem { id: string; kind: 'invoice' | 'itinerary'; originalFilename: string; storedPath: string; storedSizeBytes: number; mediaType: InvoiceMediaType; recognitionMethod?: RecognitionMethod; contentSha256: string; invoiceIdentity: string | null; extractedText?: string; extractedTextExcerpt: string; matchedItemTypeKeys?: string[]; classificationCategory: string; classificationStatus: 'auto' | 'confirmed' | 'exception'; amountCents?: number | null; amountVerificationStatus?: AmountVerificationStatus; invoiceType?: InvoiceType; taxAmountCents?: number | null; /** Accepted from legacy internal callers but intentionally ignored. */ reimbursementPerson?: string; exception?: { reason: string; candidates: string[]; matchedKeywords: string[] } }
export interface UploadBatchAttachment { id: string; batchItemId?: string | null; kind: 'itinerary'; originalFilename: string; storedPath: string; storedSizeBytes: number; mediaType: AttachmentMediaType; contentSha256: string }
export interface Repository {
  readonly sqliteDb?: DatabaseSync
  permissions: CapabilityPermissions
  close(): void; checkHealth(): void; checkMutableBatch(batchId: string, ownerAuthUserId: string): void; customCategories(): CustomCategory[]; itemTypes(): CustomItemType[]; effectiveRules(): RuleSet; effectiveItemTypes(): RuleSet['item_types']; saveCategory(input: unknown, actor: AuditActor): CustomCategory; deleteCategory(name: string, actor: AuditActor): void; replaceCustomRules(input: unknown, actor: AuditActor): { categories: CustomCategory[]; item_types: CustomItemType[] }; saveItemType(input: unknown, actor: AuditActor): CustomItemType; deleteItemType(key: string, actor: AuditActor): void; listRuleBackups(): RuleBackupSummary[]; getRuleBackup(id: string): RuleBackup | undefined; listAudit(actions?: ReadonlySet<string>): AuditEntry[]
  reclassifyRuleAffectedInvoices(actor: AuditActor, trigger?: 'rule-change' | 'startup'): number
  recalculateOpenBatchAmounts(recognize: (text: string) => { amountCents: number | null; status: Exclude<AmountVerificationStatus, 'manual'> }, actor: AuditActor): number
  getPdfExportSettings(): PdfExportSettings; updatePdfExportSettings(input: unknown, actor: AuditActor): PdfExportSettings
  refreshBatchItemRecognition(batchId: string, itemId: string, input: { recognitionMethod: RecognitionMethod; extractedText: string; invoiceIdentity?: string | null; amountCents: number | null; amountVerificationStatus: Exclude<AmountVerificationStatus, 'manual'>; invoiceType: InvoiceType; taxAmountCents: number | null }, actor: AuditActor): void
  rerecognizeBatchItem(batchId: string, itemId: string, input: { recognitionMethod: RecognitionMethod; extractedText: string; invoiceIdentity?: string | null; matchedItemTypeKeys: string[]; classificationCategory: string; amountCents: number | null; amountVerificationStatus: Exclude<AmountVerificationStatus, 'manual'>; invoiceType: InvoiceType; taxAmountCents: number | null }, actor: AuditActor, allowedCategories?: ReadonlySet<string>): BatchItem
  saveInvoiceApprovalGroups(batchId: string, expectedUpdatedAt: string, input: unknown, actor: AuditActor, selection?: { groupId: string; widgetId: string; instanceCode: string; label: string }, allowedCategories?: ReadonlySet<string>): Batch
  createBatch(title: unknown, actor: AuditActor, target?: { connectionId: string; approvalCode: string }): Batch; renameBatch(batchId: string, title: unknown, actor: AuditActor): Batch; setBatchFeishuTarget(batchId: string, target: { connectionId: string; approvalCode: string }, expectedUpdatedAt: string, actor: AuditActor): Batch; updateBatchPdfCorners(batchId: string, input: unknown, actor: AuditActor): Batch; listBatches(ownerAuthUserId: string): BatchSummary[]; getBatch(id: string, ownerAuthUserId: string): Batch | undefined; getBatchDetail(id: string, ownerAuthUserId: string): { batch: BatchSummary; items: BatchItem[]; attachments: BatchAttachment[]; exceptions: BatchException[] } | undefined; getBatchExportDetail(id: string, ownerAuthUserId: string): { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] } | undefined; getHistoryBatchExportDetail(id: string): { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] } | undefined; beginSubmissionArchiveBatchPrune(batchIds: string[], ownerAuthUserId: string): { batchIds: string[]; storedPaths: string[] }; finishSubmissionArchiveBatchPrune(input: { batchIds: string[]; ownerAuthUserId: string; submissionId?: string; prunedAt?: string; actor?: AuditActor | null; summary?: string }): void; listPruningBatchCleanupTargets(): Array<{ batchId: string; ownerAuthUserId: string; storedPaths: string[] }>; beginBatchExport(batchId: string, ownerAuthUserId: string): { batch: Batch; items: BatchItemForExport[]; attachments: BatchAttachmentForExport[]; exceptions: BatchException[] }; releaseBatchExport(batchId: string, ownerAuthUserId: string): void; markBatchSubmitted(batchId: string, ownerAuthUserId: string): void; beginWorkbenchDeletion(actor: AuditActor): WorkbenchDeletion; deleteMarkedWorkbench(batchIds: string[], actor: AuditActor): void; beginBatchDeletion(batchId: string, actor: AuditActor): BatchDeletion; deleteMarkedBatch(batchId: string, actor: AuditActor): void; deleteBatch(batchId: string, actor: AuditActor): { storedPaths: string[] }; beginBatchItemDeletion(batchId: string, itemId: string, actor: AuditActor): BatchItemDeletion; deleteMarkedBatchItem(batchId: string, itemId: string, actor: AuditActor): void; addBatchUpload(batchId: string, ownerAuthUserId: string, items: UploadBatchItem[], attachments: UploadBatchAttachment[], actor: AuditActor): { items: BatchItem[]; attachments: BatchAttachment[]; exceptions: BatchException[] }; addBatchItems(batchId: string, ownerAuthUserId: string, items: UploadBatchItem[], actor: AuditActor): { items: BatchItem[]; exceptions: BatchException[] }; addBatchAttachments(batchId: string, ownerAuthUserId: string, attachments: UploadBatchAttachment[], actor: AuditActor): BatchAttachment[]; addBatchItemAttachments(batchId: string, itemId: string, ownerAuthUserId: string, attachments: UploadBatchAttachment[], actor: AuditActor): BatchAttachment[]; beginBatchAttachmentDeletion(batchId: string, attachmentId: string, actor: AuditActor): BatchAttachmentForExport; deleteMarkedBatchAttachment(batchId: string, attachmentId: string, actor: AuditActor): void; updateBatchItem(batchId: string, itemId: string, input: unknown, actor: AuditActor, allowedCategories?: ReadonlySet<string>): { item: BatchItem; resolvedException: BatchException | null }; reclassifyBatchItems(batchId: string, input: unknown, actor: AuditActor, allowedCategories?: ReadonlySet<string>): { batch: Batch; items: BatchItem[]; exceptions: BatchException[] }; updateBatchItemsNote(batchId: string, input: unknown, actor: AuditActor): { batch: Batch; items: BatchItem[]; exceptions: BatchException[] }; reorderBatchItems(batchId: string, order: unknown, actor: AuditActor): BatchItem[]; resolveBatchException(batchId: string, exceptionId: string, input: unknown, actor: AuditActor, allowedCategories?: ReadonlySet<string>): { item: BatchItem; exception: BatchException }; recordBatchExport(batchId: string, ownerAuthUserId: string, type: 'xlsx' | 'pdf', actor: AuditActor): void; recordBatchFeishuSubmission(batchId: string, ownerAuthUserId: string, instanceCode: string, actor: AuditActor, connectionId?: string): void
  prepareBatchRevision(sourceBatchId: string, revisionBatchId: string, destinationDirectory: string, revision: FeishuBatchRevision, actor: AuditActor): { batchId: string; copies: BatchRevisionCopy[] }
  finalizeBatchRevision(batchId: string, actor: AuditActor): Batch
  abortBatchRevision(batchId: string, actor: AuditActor): void
  recordBatchFeishuResubmission(batchId: string, ownerAuthUserId: string, sourceSubmissionId: string, instanceCode: string, taskId: string, actor: AuditActor, connectionId: string): void
  markBatchSubmissionUnknown(batchId: string, ownerAuthUserId: string): void
  releaseBatchSubmissionUnknown(batchId: string, ownerAuthUserId: string): void
  markBatchResubmissionUnknown(batchId: string, ownerAuthUserId: string, actor: AuditActor): void
}
