import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type { ModuleGrant } from '@trada/shared/moduleAccess'
import { createBrowserTransport, isReadOnlyPreviewActive, parseContentDispositionFilename, requestErrorStatus as browserRequestErrorStatus } from '@trada/shared/browserTransport'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../../integrations/passAuthSession'
import {
  clearExpensesSessionCache,
  readCachedExpensesEndpoint,
  writeCachedExpensesEndpoint,
} from '../sessionDataCache'
import { readShellSessionSnapshot } from '../shellSessionSnapshot'

const apiBasePath = import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.expenses
export const SESSION_EXPIRED_EVENT = 'expenses:session-expired'

export interface RuleCategory { name: string; form: string; required_attachments: string[]; note: string; is_custom: boolean; overridden: boolean }
export interface ItemType { key: string; default_category: string; keywords: string[]; context_sensitive: boolean; context_categories?: string[]; note: string; is_custom: boolean; overridden: boolean }
export interface StatePayload {
  policy: Record<string, unknown>
  categories: RuleCategory[]
  item_types: ItemType[]
  context_resolvers: Array<{ keywords: string[]; category: string }>
}
export interface AuditEntry { id: string; action: string; categoryName: string | null; summary: string; when: string; who: { authUserId: string; displayName: string } }
export interface RuleBackupSummary { id: string; reason: string; actorAuthUserId: string; actorDisplayName: string; createdAt: string }
export interface TestResult { category: string; status: string; confidence: string; matched_keywords: string[]; candidates: string[]; reason: string }
export interface RuleTestResponse { result: TestResult; extraction: { method: 'pdf_text' | 'ocr' | 'none'; text_chars: number; pages_processed: number; pages_total: number; truncated: boolean }; extracted_text_preview: string }
export interface PassAuthAccount { id: string; username?: string; displayName?: string; isPlatformAdmin: boolean }
export type PdfCornerField = 'sequence' | 'reimbursement_person' | 'category' | 'amount' | 'filename' | 'note' | 'none'
export interface PdfCornerConfig { top_left: PdfCornerField; top_right: PdfCornerField; bottom_left: PdfCornerField; bottom_right: PdfCornerField }
export type PdfExportField = Exclude<PdfCornerField, 'none' | 'reimbursement_person'> | 'reimbursement_date'
export type PdfCornerSeparator = '/' | '-'
export interface PdfExportSettings { separator: PdfCornerSeparator; fields: PdfExportField[] }
export interface PdfExportSettingsResponse { config: PdfExportSettings; can_manage: boolean }
export interface BatchRevision { sourceSubmissionId: string; connectionId: string; serialNumber: string; returnReason: string }
export interface InvoiceApprovalGroup { id: string; category: string; itemIds: string[]; bindings: Record<string, { instanceCode: string; label: string }> }
export interface Batch { invoiceApprovalGroups?: InvoiceApprovalGroup[]; id: string; owner_auth_user_id: string; title: string; status: string; pdf_corner_config: PdfCornerConfig; feishu_target_connection_id?: string; feishu_target_approval_code?: string; feishuRevision?: BatchRevision; created_at: string; updated_at: string }
export interface BatchSummary extends Batch { item_count: number; attachment_count?: number }
export type AttachmentMediaType =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/msword'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.ms-excel'
  | 'text/csv'
  | 'text/plain'
  | 'application/zip'
export const ATTACHMENT_FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png,.docx,.doc,.xlsx,.xls,.csv,.txt,.zip'
export function isPdfMergeableAttachmentMediaType(mediaType: string) {
  return mediaType === 'application/pdf' || mediaType === 'image/jpeg' || mediaType === 'image/png'
}
export interface BatchAttachment { id: string; batch_id: string; batch_item_id?: string | null; kind: 'itinerary'; original_filename: string; stored_size_bytes: number; media_type: AttachmentMediaType; status: 'active' | 'deleting'; created_at: string; updated_at: string }
export interface BatchItem { id: string; batch_id: string; kind: 'invoice' | 'itinerary'; original_filename: string; media_type: 'application/pdf' | 'image/jpeg' | 'image/png'; recognition_method: 'pdf_text' | 'ocr' | 'none'; requires_manual_review: boolean; extracted_text_excerpt: string; matched_item_type_keys?: string[]; classification_category: string | null; classification_status: 'auto' | 'confirmed' | 'exception' | 'deleting'; amount_cents?: number | null; amount_verification_status: 'verified' | 'uppercase_verified' | 'missing' | 'mismatch' | 'manual'; invoice_type?: '普通发票' | '增值税专用发票'; invoice_date?: string | null; tax_amount_cents?: number | null; information_confirmed: boolean; note?: string; paired_item_id: string | null; sort_order: number; upload_sequence?: number; duplicate_warning?: { duplicate_of_item_id: string; reason: '文件内容完全相同' | '发票代码和号码相同' | '发票号码相同' } | null; created_at: string; updated_at: string }
export interface ItemTypeCandidate { key: string; default_category: string }
export interface Exception { id: string; batch_id: string; batch_item_id: string; reason: string; candidates: string[]; matched_keywords: string[]; item_type_candidates: ItemTypeCandidate[]; status: 'open' | 'resolved' | 'dismissed'; resolved_category: string | null; resolved_by: string | null; resolved_at: string | null; created_at: string }
export interface ReclassifyItemResponse { batch?: Batch; item: BatchItem; resolvedException: Exception | null }
export interface FeishuFieldMapping { company?: string; reason: string; details: string; detailType: string; detailContent: string; detailDate: string; detailAmount: string; account: string; attachments: string }
export interface FeishuConnection { id: string; name: string; approvalName?: string; appId?: string; hasAppSecret?: boolean; hasVerificationToken?: boolean; tenantKey?: string; approvalCode?: string; approvalDefinitionId?: string; oauthRedirectUrl?: string; enabled: boolean; submitMode: 'review' | 'automatic'; fields?: FeishuFieldMapping; categoryOptions?: Record<string, string>; revision?: number; updatedAt?: string }
export interface FeishuConnectionDraft { id?: string; name: string; approvalName?: string; appId: string; appSecretConfigured: boolean; verificationTokenConfigured?: boolean; tenantKey: string; approvalCode: string; approvalDefinitionId?: string; oauthRedirectUrl: string; enabled: boolean; submitMode: 'review' | 'automatic'; fields: FeishuFieldMapping; categoryOptions: Record<string, string>; updatedAt: string }
export interface FeishuIdentity { connectionId: string; authUserId: string; feishuUserId: string; feishuUserName: string; accountOptionId: string; adminManaged?: boolean; updatedAt: string }
export type FeishuDefaultConnectionResolution = 'saved' | 'auto_assigned' | 'auto_repaired' | 'selection_required' | 'unavailable'
export interface FeishuStatus { connections: FeishuConnection[]; connectionDrafts?: FeishuConnectionDraft[]; identities: FeishuIdentity[]; defaultConnectionId: string; defaultConnectionResolution?: FeishuDefaultConnectionResolution; eventSync?: { pending: number; failed: number } }
export interface FeishuTarget { connectionId: string; connectionName: string; tenantKey: string; approvalName: string; approvalCode: string; approvalDefinitionId: string; connectionRevision: number; enabled: boolean; bound: boolean; selfBindAllowed: boolean; verifyOwnIdentityAllowed?: boolean; identityReason?: 'shared_identity_unavailable' | 'legacy_verification_required' | 'organization_verification_required' | 'admin_managed'; feishuUserName?: string }
export interface FeishuTargets { targets: FeishuTarget[]; defaultConnectionId: string; defaultConnectionResolution: FeishuDefaultConnectionResolution }
export interface FeishuExpenseTypeOption {
  value: string
  label: string
  hasDetailConnect?: boolean
  detailConnectRequired?: boolean
  detailConnectLabel?: string
}
export const fetchFeishuTargets = (signal?: AbortSignal) => requestJson<FeishuTargets>('/api/feishu/targets', { signal })
export const fetchBatchExpenseTypes = (batchId: string, signal?: AbortSignal) => requestJson<{ categoryOptions: FeishuExpenseTypeOption[] }>(`/api/batches/${encodeURIComponent(batchId)}/feishu/expense-types`, { signal })
export const updateBatchFeishuTarget = (batchId: string, connectionId: string, expectedUpdatedAt: string) => requestJson<{ batch: Batch }>(`/api/batches/${encodeURIComponent(batchId)}/feishu/target`, { method: 'PATCH', body: JSON.stringify({ connectionId, expectedUpdatedAt }) })
export interface ReceiptAccountSetting { value: string; configured: boolean; updatedAt: string }
export interface ExpensesSetupStatus {
  ready: boolean
  connectionConfigured: boolean
  identityConfigured: boolean
  receiptAccountConfigured: boolean
  identity: { feishuUserName: string; adminManaged: boolean } | null
  receiptAccountUpdatedAt: string
  defaultConnectionId?: string
  defaultConnectionResolution?: FeishuDefaultConnectionResolution
  eligibleConnections?: Array<Pick<FeishuConnection, 'id' | 'name'>>
}
export interface FeishuDefinitionReadResult { ok: boolean; approvalCode: string; definitionName: string; fields: FeishuFieldMapping; categoryOptions: Record<string, string>; categoryChoices: Array<{ value: string; label: string }>; accountChoices: Array<{ value: string; label: string }>; accountWidgetType: string; companyChoices?: Array<{ value: string; label: string }>; companyWidgetType?: string }
export interface FeishuMappingAccount { id: string; username: string; displayName: string; status: 'active' | 'disabled'; isPlatformAdmin: boolean; grants: ModuleGrant[] }
export interface FeishuConnectOption { instanceCode: string; approvalCode: string; approvalName: string; title: string; serialId: string; status: string; startTime: string; endTime: string; activityType?: string; activityDescription?: string; travelReason?: string; travelItinerary?: string }
export interface FeishuConnectField { groupId?: string; selectedInstanceCode?: string; selectedLabel?: string; widgetId: string; selectionKey: string; name: string; required: boolean; placement: 'topLevel' | 'detailRow'; categories: string[]; options: FeishuConnectOption[]; loadWarning?: string }
export interface FeishuWorkflowField { widgetId: string; selectionKey: string; name: string; type: 'radio' | 'radioV2' | 'number' | 'amount' | 'input' | 'textarea' | 'date'; required: boolean; placement: 'topLevel' | 'detailRow'; categories: string[]; options: Array<{ value: string; label: string }>; visibleWhen?: { selectionKey: string; values: string[] } }
export interface FeishuReceiptAccountRequirement { name: string; required: boolean; configured: boolean; visibleWhen?: { selectionKey: string; values: string[] } }
export interface FeishuCompanyField { widgetId: string; name: string; required: boolean; options: Array<{ value: string; label: string }> }
export interface FeishuWorkflowDefaultsSetting {
  connectionId: string
  connectionName: string
  approvalName?: string
  companyField?: FeishuCompanyField
  workflowFields: FeishuWorkflowField[]
  companyOptionId: string
  workflowValues: Record<string, string>
  updatedAt: string
}
export interface FeishuWorkflowDefaultsSaveResult {
  connectionId: string
  connectionName: string
  companyOptionId: string
  workflowValues: Record<string, string>
  updatedAt: string
}
export interface FeishuPreviewInvoiceAttachment extends Pick<BatchAttachment, 'id' | 'original_filename' | 'media_type' | 'stored_size_bytes'> {
  batch_item_id: string
  delivery: 'pdf' | 'standalone'
  upload_filename: string | null
}
export interface FeishuPreview { unsupportedInvoiceGroups?: string[]; batchId: string; batchUpdatedAt: string; connectionId: string; connectionName: string; connectionRevision: number; definitionFingerprint?: string; reimbursementPerson: string; totalAmountCents: number; invoiceCount: number; summary: string; details: Array<{ groupId?: string; groupLabel?: string; category: string; reimbursementType: string; amountCents: number; invoiceCount: number }>; submitMode: 'review' | 'automatic'; accountOptionId: string; accountBindingKey?: string; receiptAccount?: FeishuReceiptAccountRequirement; feishuUserId: string; feishuUserName: string; attachments: string[]; itineraryAttachments?: Array<Pick<BatchAttachment, 'id' | 'original_filename' | 'media_type' | 'stored_size_bytes'>>; invoiceAttachments?: FeishuPreviewInvoiceAttachment[]; companyField?: FeishuCompanyField; workflowFields?: FeishuWorkflowField[]; defaultCompanyOptionId?: string; defaultWorkflowValues?: Record<string, string>; connectFields: FeishuConnectField[]; pdfExportSettings: PdfExportSettings; pdfExportSettingsRevision: string; exportDate: string }
export interface FeishuApprovalRecord { id: string; batchId: string; batchTitle: string; connectionId?: string; connectionName?: string; serialNumber?: string; returnReason?: string; submittedBy?: { displayName: string; username: string }; isOwn?: boolean; canOpenDetail?: boolean; canRevise?: boolean; status: 'pending' | 'approved' | 'rejected' | 'canceled' | 'returned'; totalAmountCents: number; invoiceCount: number; submittedAt: string; statusUpdatedAt: string }

interface RequestError extends Error { status?: number }
function error(message: string, status: number): RequestError { return Object.assign(new Error(message), { status }) }
export const requestErrorStatus = browserRequestErrorStatus
export function isRuleWritePartialFailure(value: unknown) { return requestErrorStatus(value) === 503 && value instanceof Error && value.message.includes('规则已保存') }
function expired(path: string) {
  const queryOrHashIndex = path.search(/[?#]/)
  const pathname = queryOrHashIndex === -1 ? path : path.slice(0, queryOrHashIndex)
  if (pathname !== '/auth/logout' && !pathname.endsWith('/auth/logout')) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
  }
}
const browserTransport = createBrowserTransport({ apiBasePath, jsonContentType: 'always', onSessionExpired: () => expired('/api/session') })
function apiUrl(path: string) { return browserTransport.apiUrl(path) }

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  return browserTransport.requestJson<T>(path, init)
}

async function conditionalGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (isReadOnlyPreviewActive()) {
    return requestJson<T>(path, { signal })
  }
  const authUserId = readShellSessionSnapshot()?.authUserId
  const cached = readCachedExpensesEndpoint<T>(authUserId, path)
  const response = await fetch(apiUrl(path), {
    credentials: 'include',
    signal,
    headers: {
      Accept: 'application/json',
      ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}),
    },
  })
  if (response.status === 304 && cached) {
    writeCachedExpensesEndpoint(authUserId, path, cached.data, cached.etag)
    return cached.data
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      clearExpensesSessionCache()
      if (response.status === 401) expired(path)
    }
    const body = (await response.json().catch(() => null)) as { message?: string; error?: string } | null
    throw error(body?.message ?? body?.error ?? '请求失败', response.status)
  }
  const payload = (await response.json()) as T
  writeCachedExpensesEndpoint(authUserId, path, payload, response.headers?.get('ETag') ?? null)
  return payload
}

export const fetchState = (signal?: AbortSignal) => conditionalGet<StatePayload>('/api/rules/state', signal)
export const fetchPassAuthAccount = (signal?: AbortSignal) => requestJson<{ account: PassAuthAccount | null }>(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { signal })
export const fetchAudit = () => conditionalGet<{ audit: AuditEntry[] }>('/api/audit')
export const saveCategory = (input: { name: string; original_name?: string; form: string; note: string }) => requestJson<{ category: RuleCategory }>('/api/rules/categories', { method: 'PUT', body: JSON.stringify(input) })
export const deleteCategory = (name: string) => requestJson<{ deleted: string }>(`/api/rules/categories/${encodeURIComponent(name)}`, { method: 'DELETE' })
export const saveItemType = (input: { key: string; original_key?: string; default_category: string; keywords: string | string[]; context_sensitive?: boolean; context_categories?: string[]; note?: string }) => requestJson<{ item_type: Omit<ItemType, 'is_custom' | 'overridden'> }>('/api/rules/item-types', { method: 'PUT', body: JSON.stringify(input) })
export const deleteItemType = (key: string) => requestJson<{ deleted: string }>(`/api/rules/item-types/${encodeURIComponent(key)}`, { method: 'DELETE' })
export const fetchRuleBackups = () => requestJson<{ backups: RuleBackupSummary[] }>('/api/rules/backups')
export const testRules = (file: File) => { const form = new FormData(); form.append('file', file); return requestJson<RuleTestResponse>('/api/rules/test', { method: 'POST', body: form }) }
export const importRules = (file: File) => { const form = new FormData(); form.append('file', file); return requestJson<{ categories: RuleCategory[]; item_types: ItemType[] }>('/api/rules/import', { method: 'POST', body: form }) }
export const fetchPdfExportSettings = () => requestJson<PdfExportSettingsResponse>('/api/settings/pdf-export')
export const savePdfExportSettings = (input: PdfExportSettings) => requestJson<PdfExportSettingsResponse>('/api/settings/pdf-export', { method: 'PATCH', body: JSON.stringify(input) })
export const createBatch = (title?: string) => requestJson<{ batch: Batch }>('/api/batches', { method: 'POST', body: JSON.stringify({ title }) })
export const renameBatch = (batchId: string, title: string) => requestJson<{ batch: Batch }>(`/api/batches/${encodeURIComponent(batchId)}`, { method: 'PATCH', body: JSON.stringify({ title }) })
export const fetchBatches = () => conditionalGet<{ batches: BatchSummary[] }>('/api/batches')
export const clearWorkbench = () => requestJson<{ deleted: string[] }>('/api/batches', { method: 'DELETE' })
export const deleteBatch = (batchId: string) => requestJson<{ deleted: string }>(`/api/batches/${encodeURIComponent(batchId)}`, { method: 'DELETE' })
export const deleteBatchItem = (batchId: string, itemId: string) => requestJson<{ deleted: string }>(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
export const uploadBatchItems = (batchId: string, files: File[], category = '') => { const form = new FormData(); files.forEach((file) => form.append('files', file)); if (category) form.append('category', category); return requestJson<{ items: BatchItem[]; attachments?: BatchAttachment[]; exceptions: Exception[] }>(`/api/batches/${encodeURIComponent(batchId)}/items`, { method: 'POST', body: form }) }
export const uploadBatchAttachments = (batchId: string, files: File[]) => { const form = new FormData(); files.forEach((file) => form.append('files', file)); return requestJson<{ attachments: BatchAttachment[] }>(`/api/batches/${encodeURIComponent(batchId)}/attachments`, { method: 'POST', body: form }) }
export const uploadBatchItemAttachments = (batchId: string, itemId: string, files: File[]) => { const form = new FormData(); files.forEach((file) => form.append('files', file)); return requestJson<{ attachments: BatchAttachment[] }>(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}/attachments`, { method: 'POST', body: form }) }
export const fetchBatch = (batchId: string) => conditionalGet<{ batch: Batch; items: BatchItem[]; attachments: BatchAttachment[]; exceptions: Exception[] }>(`/api/batches/${encodeURIComponent(batchId)}`)
export const recognizeMissingBatchItems = (batchId: string) => requestJson<{ batch: Batch; items: BatchItem[]; attachments: BatchAttachment[]; exceptions: Exception[] }>(`/api/batches/${encodeURIComponent(batchId)}/recognize-missing`, { method: 'POST' })
export const rerecognizeBatchItem = (batchId: string, itemId: string, category: string) => requestJson<{ item: BatchItem }>(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}/recognize`, { method: 'POST', body: JSON.stringify({ category }) })
export const updateBatchItem = (batchId: string, itemId: string, input: { classification_category?: string; amount?: number | null; invoice_type?: '普通发票' | '增值税专用发票'; tax_amount?: number | null; note?: string; confirm_information?: true }) => requestJson<ReclassifyItemResponse>(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', body: JSON.stringify(input) })
export const reclassifyItem = (batchId: string, itemId: string, category: string) => updateBatchItem(batchId, itemId, { classification_category: category })
export const reclassifyItems = (batchId: string, itemIds: string[], category: string) => requestJson<{ batch: Batch; items: BatchItem[]; attachments?: BatchAttachment[]; exceptions: Exception[] }>(`/api/batches/${encodeURIComponent(batchId)}/items/category`, { method: 'PATCH', body: JSON.stringify({ item_ids: itemIds, category }) })
export const updateBatchItemsNote = (batchId: string, itemIds: string[], note: string) => requestJson<{ batch: Batch; items: BatchItem[]; attachments?: BatchAttachment[]; exceptions: Exception[] }>(`/api/batches/${encodeURIComponent(batchId)}/items/note`, { method: 'PATCH', body: JSON.stringify({ item_ids: itemIds, note }) })
export const batchItemFileUrl = (batchId: string, itemId: string) => apiUrl(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}/file`)
export const batchItemReadablePreviewUrl = (batchId: string, itemId: string, pageNumber = 1) => {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="740" height="460" viewBox="0 0 740 460"><rect width="740" height="460" fill="#ffffff"/><rect x="24" y="24" width="692" height="412" rx="8" fill="#fbfcfa" stroke="#d7e1dc" stroke-width="2"/><text x="370" y="218" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="600" fill="#275e4f">电子发票预览样例（第 ${pageNumber} 页）</text><text x="370" y="254" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#64746f">设计模式本地预览 · 下方展示实际导出 PDF 底边信息栏</text></svg>`)}`
  }
  return apiUrl(`/api/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}/readable-preview${pageNumber === 1 ? '' : `?page=${encodeURIComponent(String(pageNumber))}`}`)
}
export const batchAttachmentFileUrl = (batchId: string, attachmentId: string) => apiUrl(`/api/batches/${encodeURIComponent(batchId)}/attachments/${encodeURIComponent(attachmentId)}/file`)
export const deleteBatchAttachment = (batchId: string, attachmentId: string) => requestJson<{ deleted: string }>(`/api/batches/${encodeURIComponent(batchId)}/attachments/${encodeURIComponent(attachmentId)}`, { method: 'DELETE' })
export const reorderItems = (batchId: string, order: string[]) => requestJson<{ items: BatchItem[]; batch?: Batch }>(`/api/batches/${encodeURIComponent(batchId)}/items/reorder`, { method: 'PATCH', body: JSON.stringify({ order }) })
export const resolveException = (batchId: string, exceptionId: string, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) => requestJson<{ exception: Exception; item: BatchItem }>(`/api/batches/${encodeURIComponent(batchId)}/exceptions/${encodeURIComponent(exceptionId)}/resolve`, { method: 'POST', body: JSON.stringify(input) })
export async function fetchFeishuStatus(): Promise<FeishuStatus> {
  const status = await requestJson<FeishuStatus>('/api/feishu/status')
  return { ...status, defaultConnectionId: status.defaultConnectionId ?? '' }
}
export const fetchExpensesSetupStatus = () => requestJson<ExpensesSetupStatus>('/api/feishu/setup-status')
type FeishuConnectionSaveInput = Omit<FeishuConnection, 'id' | 'hasAppSecret' | 'hasVerificationToken' | 'updatedAt'> & { id?: string; appId: string; appSecret?: string; verificationToken?: string; approvalCode: string; oauthRedirectUrl: string; fields: FeishuFieldMapping; categoryOptions: Record<string, string> }
export const saveFeishuConnection = (input: FeishuConnectionSaveInput) => requestJson<{ connection: FeishuConnection }>('/api/feishu/connection', { method: 'PUT', body: JSON.stringify(input) })
export const saveFeishuConnectionDraft = (input: FeishuConnectionSaveInput) => requestJson<{ draft: FeishuConnectionDraft }>('/api/feishu/connection-draft', { method: 'PUT', keepalive: true, body: JSON.stringify(input) })
export const deleteFeishuConnectionDraft = (connectionId: string) => requestJson<{ deleted: string }>(`/api/feishu/connection-draft/${encodeURIComponent(connectionId)}`, { method: 'DELETE' })
export const saveDefaultFeishuConnection = (connectionId: string) => requestJson<{ defaultConnectionId: string }>('/api/feishu/default-connection', { method: 'PATCH', body: JSON.stringify({ connectionId }) })
export const verifyFeishuConnection = (connectionId: string) => requestJson<{ ok: boolean; approvalCode: string; definitionName: string; checkedFields: number }>('/api/feishu/connection/verify', { method: 'POST', body: JSON.stringify({ connectionId }) })
export const subscribeFeishuApprovalEvents = (connectionId: string) => requestJson<{ ok: boolean; approvalCode: string }>('/api/feishu/events/subscribe', { method: 'POST', body: JSON.stringify({ connectionId }) })
export const readFeishuDefinition = (connectionId: string) => requestJson<FeishuDefinitionReadResult>('/api/feishu/definition/read', { method: 'POST', body: JSON.stringify({ connectionId }) })
function connectionQuery(connectionId: string) { return `?connectionId=${encodeURIComponent(connectionId)}` }
export const fetchFeishuOptions = (connectionId: string, signal?: AbortSignal) => requestJson<{ accountOptions: Array<{ value: string; label: string }>; accountWidgetType: string; categoryOptions: FeishuExpenseTypeOption[] }>(`/api/feishu/options${connectionQuery(connectionId)}`, { signal })
export const feishuAuthorizeUrl = (connectionId = '') => apiUrl(`/api/feishu/oauth/authorize${connectionId ? connectionQuery(connectionId) : ''}`)
export const saveFeishuAccountOption = (connectionId: string, accountOptionId: string) => requestJson<{ identity: FeishuIdentity }>('/api/feishu/identity/account', { method: 'PATCH', body: JSON.stringify({ connectionId, accountOptionId }) })
export const fetchReceiptAccountSetting = () => requestJson<{ setting: ReceiptAccountSetting }>('/api/feishu/receipt-account')
export const saveReceiptAccountSetting = (value: string) => requestJson<{ setting: ReceiptAccountSetting }>('/api/feishu/receipt-account', { method: 'PATCH', body: JSON.stringify({ value }) })
export const fetchFeishuWorkflowDefaults = (connectionId = '') => requestJson<{ setting: FeishuWorkflowDefaultsSetting | null }>(`/api/feishu/workflow-defaults${connectionId ? connectionQuery(connectionId) : ''}`)
export const saveFeishuWorkflowDefaults = (input: { connectionId?: string; companyOptionId?: string; workflowValues?: Record<string, string> }) => requestJson<{ setting: FeishuWorkflowDefaultsSaveResult }>('/api/feishu/workflow-defaults', { method: 'PATCH', body: JSON.stringify(input) })
export const fetchFeishuIdentityLinks = (connectionId: string) => requestJson<{ identityLinks: FeishuIdentity[] }>(`/api/feishu/identity-links${connectionQuery(connectionId)}`)
export const fetchFeishuInbox = () => requestJson<{ approvals: FeishuApprovalRecord[] }>('/api/feishu/inbox')
export const createFeishuApprovalRevision = (approvalId: string) => requestJson<{ batchId: string }>(`/api/feishu/approvals/${encodeURIComponent(approvalId)}/revision`, { method: 'POST' })
export const saveFeishuIdentityLink = (input: Pick<FeishuIdentity, 'connectionId' | 'authUserId' | 'feishuUserId' | 'feishuUserName' | 'accountOptionId'>) => requestJson<{ identity: FeishuIdentity }>(`/api/feishu/identity-links/${encodeURIComponent(input.authUserId)}`, { method: 'PUT', body: JSON.stringify(input) })
export const fetchFeishuMappingAccounts = () => requestJson<{ accounts: FeishuMappingAccount[] }>(`${TRADA_API_BASE_PATHS.passauth}/passauth/accounts`)
export type InvoiceGroupOptionsTarget = string | { groupId?: string; category?: string }
export const fetchInvoiceGroupOptions = (batchId: string, connectionId: string, target: InvoiceGroupOptionsTarget, signal?: AbortSignal) => {
  const params = typeof target === 'string' ? { groupId: target } : target
  const search = new URLSearchParams({ connectionId })
  if (params.groupId) search.set('groupId', params.groupId)
  if (params.category) search.set('category', params.category)
  return requestJson<{ connectFields: FeishuConnectField[] }>(`/api/batches/${encodeURIComponent(batchId)}/feishu/invoice-group-options?${search.toString()}`, { signal })
}
export type InvoiceGroupsChange = { groups: Array<Pick<InvoiceApprovalGroup, 'id' | 'category' | 'itemIds'>> } | { selection: { groupId: string; widgetId: string; instanceCode: string } }
export const saveInvoiceGroups = (batch: Batch, change: InvoiceGroupsChange) => requestJson<{ batch: Batch }>(`/api/batches/${encodeURIComponent(batch.id)}/invoice-groups`, { method: 'PATCH', body: JSON.stringify({ ...change, expectedUpdatedAt: batch.updated_at }) })
export const previewFeishuSubmission = (batchId: string, connectionId: string) => requestJson<FeishuPreview>(`/api/batches/${encodeURIComponent(batchId)}/feishu/preview${connectionQuery(connectionId)}`)
export const submitFeishuApproval = (batchId: string, preview: Pick<FeishuPreview, 'connectionId' | 'batchUpdatedAt' | 'connectionRevision' | 'definitionFingerprint' | 'feishuUserId' | 'accountOptionId' | 'accountBindingKey' | 'pdfExportSettingsRevision' | 'exportDate'> & { reimbursementPurpose?: string; companyOptionId?: string; workflowValues?: Record<string, string>; connectSelections?: Record<string, string>; reviewedItemIds: string[] }) => requestJson<{ instanceCode: string; submissionId?: string; status: string; duplicate: boolean; localAuditPending: boolean }>(`/api/batches/${encodeURIComponent(batchId)}/feishu/submit`, { method: 'POST', body: JSON.stringify(preview) })

export const reconcileFeishuSubmission = (batchId: string) => requestJson<{ status: 'unknown' | 'submitted'; duplicate: true; localAuditPending?: boolean; instanceCode?: string; submissionId?: string }>(`/api/batches/${encodeURIComponent(batchId)}/feishu/reconcile`, { method: 'POST' })

export function downloadCurrentRules() {
  return browserTransport.requestBlob('/api/rules/export/current', undefined, '下载失败')
}

export function downloadRuleBackup(id: string) {
  return browserTransport.requestBlob(`/api/rules/backups/${encodeURIComponent(id)}/download`, undefined, '下载备份失败')
}

export function downloadBatchExport(batchId: string, kind: 'xlsx' | 'pdf') {
  return browserTransport.requestBlob(`/api/batches/${encodeURIComponent(batchId)}/export.${kind}`, undefined, '下载失败')
}

export interface HistoryInvoiceSummary {
  id: string
  filename: string
  category: string | null
  invoiceDate: string | null
  invoiceType: string
  amountCents: number | null
  taxAmountCents: number | null
  note: string
  mediaType: string
}

export interface HistoryFileEntry {
  id: string
  category: 'approval_form' | 'artifact' | 'invoice' | 'attachment'
  role?: 'merged_pdf' | 'workbook_xlsx' | 'approval_form'
  batchItemId: string | null
  filename: string
  mediaType: string
  sizeBytes: number
  printable: boolean
  available: boolean
  alreadyInMergedPdf?: boolean
  standaloneReason?: string
  downloadPath: string
  previewPath?: string
}

export interface HistorySubmissionSummary {
  id: string
  connectionId: string
  connectionName: string
  batchId: string
  batchTitle: string
  submittedBy: { authUserId: string; displayName: string; username: string }
  isOwn: boolean
  status: 'pending' | 'returned' | 'approved' | 'rejected' | 'canceled'
  archiveStatus: 'retained' | 'pruned'
  serialNumber?: string
  returnReason?: string
  canRevise?: boolean
  totalAmountCents: number | null
  invoiceCount: number | null
  submittedAt: string
  statusUpdatedAt: string
  detailPrunedAt?: string
}

export interface HistoryRefreshStatus {
  ok: boolean
  status: 'ok' | 'partial' | 'failed'
  checkedCount: number
  updatedCount: number
  failedCount: number
  unconfirmedCount: number
  message?: string
}

export interface HistorySubmissionDetail {
  submission: HistorySubmissionSummary
  printableFiles: HistoryFileEntry[]
  standaloneFiles: HistoryFileEntry[]
  invoiceFiles: HistoryFileEntry[]
  invoices: HistoryInvoiceSummary[]
  printWarnings: string[]
}

export function fetchSubmissionHistory(options: { refresh?: boolean } = {}) {
  const search = new URLSearchParams()
  if (options.refresh) search.set('refresh', '1')
  const query = search.toString()
  return requestJson<{ submissions: HistorySubmissionSummary[]; refreshStatus?: HistoryRefreshStatus }>(
    `/api/history/submissions${query ? `?${query}` : ''}`,
  )
}

export function fetchSubmissionHistoryDetail(submissionId: string) {
  return requestJson<HistorySubmissionDetail>(`/api/history/submissions/${encodeURIComponent(submissionId)}`)
}

async function fetchPdfWithWarnings(
  path: string,
  fallbackError: string,
  fallbackFilename: string,
): Promise<{ blob: Blob; warnings: string[]; filename: string }> {
  const response = await browserTransport.requestRaw(path, undefined, fallbackError)
  const rawWarnings = response.headers?.get('X-Expenses-Print-Warnings')
  let warnings: string[] = []
  if (rawWarnings) {
    try {
      const parsed = JSON.parse(decodeURIComponent(rawWarnings)) as unknown
      if (Array.isArray(parsed)) {
        warnings = parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      }
    } catch {
      warnings = []
    }
  }
  const disposition = response.headers?.get('Content-Disposition') ?? null
  return {
    blob: await response.blob(),
    warnings,
    filename: parseContentDispositionFilename(disposition, fallbackFilename),
  }
}

export function fetchHistoryPrintPdf(submissionId: string, options: { includeApprovalForm?: boolean } = {}) {
  const includeApprovalForm = options.includeApprovalForm ?? true
  return fetchPdfWithWarnings(
    `/api/history/submissions/${encodeURIComponent(submissionId)}/print.pdf?includeApprovalForm=${includeApprovalForm ? '1' : '0'}`,
    '合成一键打印 PDF 失败',
    '报销合并打印.pdf',
  )
}

export function fetchHistoryApprovalPdf(submissionId: string) {
  return fetchPdfWithWarnings(
    `/api/history/submissions/${encodeURIComponent(submissionId)}/approval-form.pdf`,
    '生成飞书审批单 PDF 失败',
    '费用报销审批单.pdf',
  )
}

export function downloadHistoryFile(downloadPath: string, fallbackName: string) {
  return browserTransport.downloadFile(downloadPath, fallbackName)
}

export function historyFileUrl(path: string) {
  return apiUrl(path)
}

export function refreshPassAuthSession(signal?: AbortSignal) {
  return sharedRefreshPassAuthSession({
    signal,
    onExpired: () => expired('/api/session'),
  })
}

export function revokePassAuthSession() {
  return sharedRevokePassAuthSession({ createError: error })
}
