import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type { ModuleGrant } from '@trada/shared/moduleAccess'

import type {
  AuditEntry,
  BatchAttachment,
  BatchItem,
  BatchSummary,
  Exception,
  FeishuConnectField,
  FeishuConnection,
  FeishuConnectionDraft,
  FeishuExpenseTypeOption,
  FeishuFieldMapping,
  FeishuIdentity,
  FeishuMappingAccount,
  FeishuPreview,
  InvoiceApprovalGroup,
  PdfExportSettings,
  RuleBackupSummary,
  StatePayload,
} from './api/client'

type DesignModeEnv = {
  DEV?: boolean
  VITE_DESIGN_MODE?: string
}

const now = '2026-07-20T09:00:00.000+08:00'
const secondaryBatchUpdatedAt = '2026-07-19T16:30:00.000+08:00'
const batchId = 'DESIGN-EXPENSES-BATCH'
const secondaryBatchId = 'DESIGN-EXPENSES-BATCH-2'
const designAccount = {
  id: 'DESIGN-EXPENSES-ADMIN',
  username: 'design.expenses',
  displayName: '设计模式报销管理员',
  isPlatformAdmin: true,
}

const designState: StatePayload = {
  policy: { name: '设计模式费用报销管理办法', version: '2026.07' },
  categories: [
    { name: '交通费', form: '费用报销', required_attachments: [], note: '市内出行与交通票据。', is_custom: false, overridden: true },
    { name: '差旅费', form: '费用报销', required_attachments: ['行程单'], note: '出差相关交通与住宿。', is_custom: false, overridden: false },
    { name: '招待费', form: '费用报销', required_attachments: [], note: '业务招待支出。', is_custom: false, overridden: false },
  ],
  item_types: [
    { key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车'], context_sensitive: true, context_categories: [], note: '需结合用途人工核对。', is_custom: false, overridden: true },
    { key: '高铁票', default_category: '差旅费', keywords: ['高铁', '铁路电子客票'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false },
    { key: '餐饮服务', default_category: '招待费', keywords: ['餐饮服务'], context_sensitive: true, context_categories: ['差旅费'], note: '餐补优先归入差旅费。', is_custom: false, overridden: false },
  ],
  context_resolvers: [{ keywords: ['餐补'], category: '差旅费' }],
}

const designPdfSettings: PdfExportSettings = {
  separator: '/',
  fields: ['sequence', 'filename', 'category', 'amount', 'note'],
}

const designBatch: BatchSummary = {
  id: batchId,
  owner_auth_user_id: designAccount.id,
  title: '2026 年 7 月设计模式报销',
  status: 'open',
  feishu_target_connection_id: 'DESIGN-EXPENSES-FEISHU-CONNECTION',
  feishu_target_approval_code: 'design_expenses_approval',
  pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' },
  created_at: now,
  updated_at: now,
  item_count: 4,
}

const designSecondaryBatch: BatchSummary = {
  id: secondaryBatchId,
  owner_auth_user_id: designAccount.id,
  title: '2026 年 7 月客户招待报销',
  status: 'open',
  feishu_target_connection_id: 'DESIGN-EXPENSES-FEISHU-CONNECTION',
  feishu_target_approval_code: 'design_expenses_approval',
  pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' },
  created_at: secondaryBatchUpdatedAt,
  updated_at: secondaryBatchUpdatedAt,
  item_count: 2,
}

const designItems: BatchItem[] = [
  {
    id: 'DESIGN-EXPENSES-ITEM-TRAFFIC',
    batch_id: batchId,
    kind: 'invoice',
    original_filename: '设计模式出租车发票.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '项目名称：出租车服务\n价税合计（小写）：￥48.00',
    matched_item_type_keys: ['出租车'],
    classification_category: '交通费',
    classification_status: 'confirmed',
    amount_cents: 4800,
    amount_verification_status: 'verified',
    information_confirmed: true,
    note: '客户现场拜访交通费，往返浦东机场及园区打车凭证（用于验证超过二十八字备注不被硬截断）',
    paired_item_id: null,
    sort_order: 0,
    upload_sequence: 1,
    duplicate_warning: null,
    created_at: now,
    updated_at: now,
  },
  {
    id: 'DESIGN-EXPENSES-ITEM-TRAIN',
    batch_id: batchId,
    kind: 'invoice',
    original_filename: '设计模式高铁票.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '铁路电子客票\n票价：￥553.00',
    matched_item_type_keys: ['高铁票'],
    classification_category: '差旅费',
    classification_status: 'confirmed',
    amount_cents: 55300,
    amount_verification_status: 'verified',
    information_confirmed: true,
    note: '设计模式出差交通',
    paired_item_id: null,
    sort_order: 1,
    upload_sequence: 2,
    duplicate_warning: null,
    created_at: now,
    updated_at: now,
  },
  {
    id: 'DESIGN-EXPENSES-ITEM-SPECIAL-VAT',
    batch_id: batchId,
    kind: 'invoice',
    original_filename: '设计模式住宿增值税专票.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '电子发票（增值税专用发票）\n住宿费 501.47 1% 5.01\n价税合计 ¥506.48',
    matched_item_type_keys: ['住宿费'],
    classification_category: '差旅费',
    classification_status: 'confirmed',
    amount_cents: 50648,
    amount_verification_status: 'verified',
    invoice_type: '增值税专用发票',
    tax_amount_cents: 501,
    information_confirmed: true,
    note: '设计模式专票识别样例',
    paired_item_id: null,
    sort_order: 2,
    upload_sequence: 2,
    duplicate_warning: null,
    created_at: now,
    updated_at: now,
  },
  {
    id: 'DESIGN-EXPENSES-ITEM-INBOX',
    batch_id: batchId,
    kind: 'invoice',
    original_filename: '设计模式未分类快递发票.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '项目名称：物流辅助服务\n价税合计（小写）：￥126.00',
    matched_item_type_keys: [],
    classification_category: null,
    classification_status: 'auto',
    amount_cents: 12600,
    amount_verification_status: 'verified',
    information_confirmed: true,
    note: '待归入报销类目的示例发票',
    paired_item_id: null,
    sort_order: 3,
    upload_sequence: 3,
    duplicate_warning: null,
    created_at: now,
    updated_at: now,
  },
]

const designSecondaryItems: BatchItem[] = [
  {
    id: 'DESIGN-EXPENSES-ITEM-DINING',
    batch_id: secondaryBatchId,
    kind: 'invoice',
    original_filename: '设计模式客户晚宴餐饮发票.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '项目名称：餐饮服务\n价税合计（小写）：￥688.00',
    matched_item_type_keys: ['餐饮服务'],
    classification_category: '招待费',
    classification_status: 'confirmed',
    amount_cents: 68800,
    amount_verification_status: 'verified',
    information_confirmed: true,
    note: '华东客户季度复盘晚宴',
    paired_item_id: null,
    sort_order: 0,
    upload_sequence: 1,
    duplicate_warning: null,
    created_at: secondaryBatchUpdatedAt,
    updated_at: secondaryBatchUpdatedAt,
  },
  {
    id: 'DESIGN-EXPENSES-ITEM-OFFICE',
    batch_id: secondaryBatchId,
    kind: 'invoice',
    original_filename: '设计模式会议室茶歇采购.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '项目名称：办公用品\n价税合计（小写）：￥165.50',
    matched_item_type_keys: ['办公用品'],
    classification_category: '办公费',
    classification_status: 'confirmed',
    amount_cents: 16550,
    amount_verification_status: 'verified',
    information_confirmed: true,
    note: '客户来访茶歇与资料装订',
    paired_item_id: null,
    sort_order: 1,
    upload_sequence: 2,
    duplicate_warning: null,
    created_at: secondaryBatchUpdatedAt,
    updated_at: secondaryBatchUpdatedAt,
  },
]

const resolvedException: Exception = {
  id: 'DESIGN-EXPENSES-EXCEPTION',
  batch_id: batchId,
  batch_item_id: designItems[0].id,
  reason: '设计模式的已处理分类提示。',
  candidates: ['交通费'],
  matched_keywords: ['出租车'],
  item_type_candidates: [{ key: '出租车', default_category: '交通费' }],
  status: 'resolved',
  resolved_category: '交通费',
  resolved_by: designAccount.id,
  resolved_at: now,
  created_at: now,
}

const designAudit: AuditEntry[] = [
  {
    id: 'DESIGN-EXPENSES-AUDIT-1',
    action: 'item_type_saved',
    categoryName: '出租车',
    summary: '保存开票项目：出租车',
    when: now,
    who: { authUserId: designAccount.id, displayName: designAccount.displayName },
  },
]

const designBackups: RuleBackupSummary[] = [
  {
    id: 'DESIGN-EXPENSES-BACKUP-1',
    reason: '保存开票项目：出租车',
    actorAuthUserId: designAccount.id,
    actorDisplayName: designAccount.displayName,
    createdAt: now,
  },
]

const designFields: FeishuFieldMapping = {
  company: 'field_company',
  reason: 'field_reason',
  details: 'field_details',
  detailType: 'field_detail_type',
  detailContent: 'field_detail_content',
  detailDate: 'field_detail_date',
  detailAmount: 'field_detail_amount',
  account: 'field_account',
  attachments: 'field_attachments',
}

const designConnection: FeishuConnection = {
  id: 'DESIGN-EXPENSES-FEISHU-CONNECTION',
  name: '总部飞书',
  approvalName: '费用报销',
  appId: 'cli_design_expenses',
  hasAppSecret: true,
  hasVerificationToken: true,
  tenantKey: 'design-expenses-tenant',
  approvalCode: 'design_expenses_approval',
  oauthRedirectUrl: 'http://127.0.0.1:5179/trada/expenses/',
  enabled: true,
  submitMode: 'review',
  fields: designFields,
  categoryOptions: { 交通费: 'traffic', 差旅费: 'travel', 招待费: 'entertainment' },
  revision: 1,
  updatedAt: now,
}

const designDraft: FeishuConnectionDraft = {
  id: designConnection.id,
  name: designConnection.name,
  approvalName: designConnection.approvalName,
  appId: designConnection.appId ?? '',
  appSecretConfigured: true,
  tenantKey: designConnection.tenantKey ?? '',
  approvalCode: designConnection.approvalCode ?? '',
  oauthRedirectUrl: designConnection.oauthRedirectUrl ?? '',
  enabled: true,
  submitMode: 'review',
  fields: designFields,
  categoryOptions: designConnection.categoryOptions ?? {},
  updatedAt: now,
}

const designSecondaryConnection: FeishuConnection = {
  ...designConnection,
  id: 'DESIGN-EXPENSES-FEISHU-CONNECTION-ALT',
  name: '华东飞书',
  appId: 'cli_design_expenses_alt',
  approvalCode: 'design_expenses_approval_alt',
  fields: { ...designFields, company: '' },
  revision: 2,
}

const designIdentity: FeishuIdentity = {
  connectionId: designConnection.id,
  authUserId: designAccount.id,
  feishuUserId: 'ou_design_expenses_admin',
  feishuUserName: '设计模式报销管理员',
  accountOptionId: '',
  adminManaged: true,
  updatedAt: now,
}
const designSecondaryIdentity: FeishuIdentity = { ...designIdentity, connectionId: designSecondaryConnection.id, feishuUserId: 'ou_design_expenses_alt', feishuUserName: '设计模式备用报销人' }
const designAttachments: BatchAttachment[] = [{ id: 'DESIGN-ITINERARY-1', batch_id: batchId, kind: 'itinerary', original_filename: '出租车票行程单-上海.pdf', stored_size_bytes: 245760, media_type: 'application/pdf', status: 'active', created_at: now, updated_at: now }]

const expensesGrant: ModuleGrant = {
  accountId: designAccount.id,
  moduleKey: 'expenses',
  enabled: true,
  roleLabel: 'Expenses 用户',
}

const designMappingAccounts: FeishuMappingAccount[] = [{
  ...designAccount,
  status: 'active',
  grants: [expensesGrant],
}]

const designPreview: FeishuPreview = {
  batchId,
  batchUpdatedAt: now,
  connectionId: designConnection.id,
  connectionName: designConnection.name,
  connectionRevision: 1,
  reimbursementPerson: designAccount.displayName,
  totalAmountCents: 110748,
  invoiceCount: designItems.length,
  summary: [
    `报销人：${designAccount.displayName}`,
    '报销总金额：¥1107.48',
    '票据构成：共 3 张（专票 1 张，可抵扣税额 ¥5.01；普票 2 张）',
    '配套附件：已附 1 份证明材料（行程单/付费截图等）',
    '',
    '分类明细：',
    '交通费：¥48.00，共 1 张发票',
    '差旅费：¥1059.48，共 2 张发票',
  ].join('\n'),
  details: [
    { category: '交通费', reimbursementType: '交通费', amountCents: 4800, invoiceCount: 1 },
    { category: '差旅费', reimbursementType: '差旅费', amountCents: 105948, invoiceCount: 2 },
  ],
  submitMode: 'review',
  accountOptionId: designIdentity.accountOptionId,
  accountBindingKey: 'design-expenses-text-account-v1',
  feishuUserId: designIdentity.feishuUserId,
  feishuUserName: designIdentity.feishuUserName,
  attachments: designItems.map((item) => item.original_filename),
  itineraryAttachments: designAttachments.map(({ id, original_filename, media_type, stored_size_bytes }) => ({ id, original_filename, media_type, stored_size_bytes })),
  companyField: {
    widgetId: designFields.company!,
    name: '所属公司',
    required: true,
    options: [
      { value: 'company-hengwei', label: '恒伟实创（上海）食品科技有限公司' },
      { value: 'company-shichuang', label: '上海实创食品科技有限公司' },
    ],
  },
  workflowFields: [],
  connectFields: [],
  pdfExportSettings: designPdfSettings,
  pdfExportSettingsRevision: 'design-pdf-export-settings-v1',
  exportDate: '2026-07-24',
}
const designPdfBytes = Uint8Array.from(atob('JVBERi0xLjcKJYGBgYEKCjYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxNzkKPj4Kc3RyZWFtCnicjc+7SoNRDADgPU+RWRBzcg9IB+UvDi7CeQGRKooOLdLnb9qCIFSQEJKQwEe2cDeB8Bi7N7h52HzuN9/vL8/XQZWaFFnIhPMVWHE+wjidDnTC6JxfcKtmaaSmi0n3wqR6rFoauvRUvXFdd+39CucHzCtYJjzB9i+9QtmTzROHX9S9zrqpj0gvphC34HAv7+5/DhNRklU6jrzsyI+zjrb8vj+S/qhFUUlehIR+aQcmy0pICmVuZHN0cmVhbQplbmRvYmoKCjcgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL09ialN0bQovTiA1Ci9GaXJzdCAyNgovTGVuZ3RoIDM4Nwo+PgpzdHJlYW0KeJzVU99r3DAMfvdfocfuYVhx/CvjOLjeJRuM0nItbGzsIU3MkVHskfhG+99XSq4tZZQ9FyNs6fskWbZUAIICraEE50GDKRUYsIWG1UrIm4c/AeRVewiTkF+HfoKfhCLs4ZeQ23SMGQqxXosX7rbN7V06iMUJCiY/Ma7G1B+7MMKqqZsG0SGi1SQWUe1o35JUJIp0wpSnM4nTJyGbKxHLDWHNItYtPozPXHPyr2knrmXObuFqv+jPeTlXvcRQ/7tPtRbyIvW7Ngc4231SqCw6pdGUujQ/PtBzjKHN6f0WN99/SPHNCl/9c5NiFvL6eJtnlY2FkOftFBgB+SXc/Q156Foh69ilfogHkN+GuInT8GR4HZEbhttmDNxVc9/IfZjSceyokZg3R+bDc/CPDitPlTtfUe/OLi9Y5bSyXhnr/8X4BzyaytsTRleR3y9vf4duTsFqfZ8/X2d+jcXAtovQD+15uqc5QFqmMuC14mnYxJgyz8c8GTFTFazZ07SQ8yN4tNQ/CmVuZHN0cmVhbQplbmRvYmoKCjggMCBvYmoKPDwKL1NpemUgOQovUm9vdCAyIDAgUgovSW5mbyAzIDAgUgovRmlsdGVyIC9GbGF0ZURlY29kZQovVHlwZSAvWFJlZgovTGVuZ3RoIDQxCi9XIFsgMSAyIDIgXQovSW5kZXggWyAwIDkgXQo+PgpzdHJlYW0KeJwVxLERACAMA7G3wx0NBfvvSZ1gFQK6zYak5FRpiQvS+fnBAFzqA00KZW5kc3RyZWFtCmVuZG9iagoKc3RhcnR4cmVmCjc1NwolJUVPRg=='), (character) => character.charCodeAt(0))
const designReviewPdfBytes = Uint8Array.from(atob('JVBERi0xLjcKJYGBgYEKCjEgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9LaWRzIFsgNCAwIFIgXQovQ291bnQgMQo+PgplbmRvYmoKCjIgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDEgMCBSCj4+CmVuZG9iagoKMyAwIG9iago8PAovUHJvZHVjZXIgPEZFRkYwMDcwMDA2NDAwNjYwMDJEMDA2QzAwNjkwMDYyMDAyMDAwMjgwMDY4MDA3NDAwNzQwMDcwMDA3MzAwM0EwMDJGMDAyRjAwMkYwMDY3MDA2OTAwNzQwMDY4MDA3NTAwNjIwMDJFMDA2MzAwNkYwMDZEMDAyRjAwNDgwMDZGMDA3MDAwNjQwMDY5MDA2RjAwNkUwMDY3MDAyRjAwNzAwMDY0MDA2NjAwMkQwMDZDMDA2OTAwNjIwMDI5PgovTW9kRGF0ZSAoRDoyMDI2MDcyOTAzNDQwMVopCi9DcmVhdG9yIDxGRUZGMDA3MDAwNjQwMDY2MDAyRDAwNkMwMDY5MDA2MjAwMjAwMDI4MDA2ODAwNzQwMDc0MDA3MDAwNzMwMDNBMDAyRjAwMkYwMDY3MDA2OTAwNzQwMDY4MDA3NTAwNjIwMDJFMDA2MzAwNkYwMDZEMDAyRjAwNDgwMDZGMDA3MDAwNjQwMDY5MDA2RjAwNkUwMDY3MDAyRjAwNzAwMDY0MDA2NjAwMkQwMDZDMDA2OTAwNjIwMDI5PgovQ3JlYXRpb25EYXRlIChEOjIwMjYwNzI5MDM0NDAxWikKPj4KZW5kb2JqCgo0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9QYXJlbnQgMSAwIFIKL1Jlc291cmNlcyA8PAovRm9udCA8PAovSGVsdmV0aWNhLTcwOTg0ODA3ODkgNSAwIFIKL0hlbHZldGljYS05NzQyNjgyNTY4IDUgMCBSCj4+Ci9YT2JqZWN0IDw8Cj4+Ci9FeHRHU3RhdGUgPDwKPj4KPj4KL01lZGlhQm94IFsgMCAwIDc0MCA0NjAgXQovQW5ub3RzIFsgXQovQ29udGVudHMgWyA2IDAgUiBdCj4+CmVuZG9iagoKNSAwIG9iago8PAovVHlwZSAvRm9udAovU3VidHlwZSAvVHlwZTEKL0Jhc2VGb250IC9IZWx2ZXRpY2EKL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcKPj4KZW5kb2JqCgo2IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTU5Cj4+CnN0cmVhbQp4nHWOQQoCMQxF9zlF14KYJmmSgggqHVy4EXoBkVEUXYyI57ejK0EJ+eGHkP8GWFXAMNb9BLNNf332j/NhPzXMLo7mOZCEeoRRtxDfpzE4Bm5dbzCXrMVUO83KmggNjTS1TW5qzatGXTcnGk3a7LQsQr1AnUCpsIPhH0M2IXVK6iH6bwb6MCTRrv1uObwkFJaSMiELOxVGxq+8FxgSNYAKZW5kc3RyZWFtCmVuZG9iagoKeHJlZgowIDcKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE2IDAwMDAwIG4gCjAwMDAwMDAwNzYgMDAwMDAgbiAKMDAwMDAwMDEyNiAwMDAwMCBuIAowMDAwMDAwNTk2IDAwMDAwIG4gCjAwMDAwMDA4MTkgMDAwMDAgbiAKMDAwMDAwMDkxNyAwMDAwMCBuIAoKdHJhaWxlcgo8PAovU2l6ZSA3Ci9Sb290IDIgMCBSCi9JbmZvIDMgMCBSCj4+CgpzdGFydHhyZWYKMTE0OQolJUVPRg=='), (character) => character.charCodeAt(0))

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function blobResponse(body: string | Uint8Array<ArrayBuffer>, type: string, filename: string) {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': type, 'Content-Disposition': `attachment; filename*=UTF-8''${filename}` },
  })
}

function methodNotAllowed(allowedMethods: readonly string[]) {
  return new Response(JSON.stringify({ message: `Design Mode method not allowed; expected ${allowedMethods.join(' or ')}` }), {
    status: 405,
    headers: { 'Content-Type': 'application/json', Allow: allowedMethods.join(', ') },
  })
}

function respondForMethod(method: string, allowedMethods: readonly string[], response: () => Response | Promise<Response>) {
  return allowedMethods.includes(method) ? response() : methodNotAllowed(allowedMethods)
}

function replaceApiPrefix(pathname: string, prefix: string, target: string) {
  if (pathname === prefix) return target
  return pathname.startsWith(`${prefix}/`) ? `${target}${pathname.slice(prefix.length)}` : pathname
}

function requestPath(input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = [
    [TRADA_API_BASE_PATHS.expenses, '/api'],
    [TRADA_API_BASE_PATHS.passauth, '/passauth/api'],
  ].reduce((currentPathname, [prefix, target]) => replaceApiPrefix(currentPathname, prefix, target), url.pathname)

  return `${pathname}${url.search}`
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit) {
  const inputMethod = input instanceof Request ? input.method : 'GET'
  return (init?.method ?? inputMethod).toUpperCase()
}

async function requestJsonBody(input: RequestInfo | URL, init?: RequestInit): Promise<Record<string, unknown>> {
  if (typeof init?.body === 'string') {
    try { return JSON.parse(init.body) as Record<string, unknown> } catch { return {} }
  }
  if (input instanceof Request) {
    try { return await input.clone().json() as Record<string, unknown> } catch { return {} }
  }
  return {}
}

function itemForPath(pathname: string) {
  const id = pathname.match(/\/items\/([^/]+)/)?.[1]
  return [...designItems, ...designSecondaryItems].find((item) => item.id === id) ?? designItems[0]
}

function designBatchBundle(targetBatchId: string) {
  if (targetBatchId === secondaryBatchId) {
    return { batch: designSecondaryBatch, items: designSecondaryItems, attachments: [] as BatchAttachment[], exceptions: [] as Exception[] }
  }
  return { batch: designBatch, items: designItems, attachments: designAttachments, exceptions: [] as Exception[] }
}

const designExpenseTypeOptions: FeishuExpenseTypeOption[] = [
  { value: 'traffic', label: '交通费', hasDetailConnect: false },
  { value: 'travel', label: '差旅费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '出差申请' },
  { value: 'entertainment', label: '招待费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '活动经费申请' },
  { value: 'communication', label: '通讯费', hasDetailConnect: false },
  { value: 'office', label: '办公费', hasDetailConnect: false },
  { value: 'advertising', label: '广告宣传费', hasDetailConnect: false },
  { value: 'other', label: '其他', hasDetailConnect: false },
]

function designConnectFieldsForCategory(category: string): FeishuConnectField[] {
  if (category === '差旅费') {
    return [{
      widgetId: 'travel-connect',
      selectionKey: 'travel-connect:travel',
      name: '出差申请',
      required: true,
      placement: 'detailRow',
      categories: ['差旅费'],
      options: [
        {
          instanceCode: 'DESIGN-TRAVEL-001',
          approvalCode: 'design_travel_approval',
          approvalName: '出差申请',
          title: '北京客户现场沟通',
          serialId: '202607180001',
          status: 'approved',
          startTime: '1784332800000',
          endTime: '',
          travelReason: '华北客户季度拜访',
          travelItinerary: '上海 → 北京',
        },
        {
          instanceCode: 'DESIGN-TRAVEL-002',
          approvalCode: 'design_travel_approval',
          approvalName: '出差申请',
          title: '深圳供应链巡检',
          serialId: '202607150002',
          status: 'approved',
          startTime: '1784073600000',
          endTime: '',
          travelReason: '工厂设备验收',
          travelItinerary: '上海 → 深圳',
        },
      ],
    }]
  }
  if (category === '招待费') {
    return [{
      widgetId: 'activity-connect',
      selectionKey: 'activity-connect:entertainment',
      name: '活动经费申请',
      required: true,
      placement: 'detailRow',
      categories: ['招待费'],
      options: [
        {
          instanceCode: 'DESIGN-ACTIVITY-001',
          approvalCode: 'design_activity_approval',
          approvalName: '活动经费申请',
          title: '华东客户复盘晚宴',
          serialId: '202607190003',
          status: 'approved',
          startTime: '1784419200000',
          endTime: '',
          activityType: '招待费',
          activityDescription: '华东客户季度复盘晚宴',
        },
        {
          instanceCode: 'DESIGN-ACTIVITY-002',
          approvalCode: 'design_activity_approval',
          approvalName: '活动经费申请',
          title: '渠道合作伙伴答谢',
          serialId: '202607120004',
          status: 'approved',
          startTime: '1783814400000',
          endTime: '',
          activityType: '招待费',
          activityDescription: '重点渠道答谢餐叙',
        },
      ],
    }]
  }
  return []
}

function designTopLevelConnectField(): FeishuConnectField {
  return {
    widgetId: 'top-level-connect',
    selectionKey: 'top-level-connect',
    name: '关联审批',
    required: false,
    placement: 'topLevel',
    categories: [],
    options: [
      {
        instanceCode: 'DESIGN-TOP-001',
        approvalCode: 'design_general_approval',
        approvalName: '通用审批',
        title: '2026 Q3 客户差旅与招待专项预算',
        serialId: '202607010008',
        status: 'approved',
        startTime: '1782864000000',
        endTime: '',
      },
    ],
  }
}

export function isExpensesDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createExpensesDesignModeFetch(): typeof fetch {
  const groupsByBatch = new Map<string, InvoiceApprovalGroup[]>([
    [batchId, []],
    [secondaryBatchId, []],
  ])
  return async (input, init) => {
    const method = requestMethod(input, init)
    const path = requestPath(input)
    const url = new URL(path, 'http://127.0.0.1')
    const { pathname } = url

    if (pathname === '/api/rules/state') return respondForMethod(method, ['GET'], () => jsonResponse(designState))
    if (pathname === '/passauth/api/auth/me') return respondForMethod(method, ['GET'], () => jsonResponse({ account: designAccount }))
    if (pathname === '/passauth/api/auth/logout' || pathname === '/api/auth/logout') return respondForMethod(method, ['POST'], () => jsonResponse({ ok: true }))

    if (pathname === '/api/audit') return respondForMethod(method, ['GET'], () => jsonResponse({ audit: designAudit }))
    if (pathname === '/api/rules/backups') return respondForMethod(method, ['GET'], () => jsonResponse({ backups: designBackups }))
    if (pathname === '/api/rules/test') {
      return respondForMethod(method, ['POST'], () => jsonResponse({
        result: { category: '交通费', status: '已分类', confidence: '高', matched_keywords: ['出租车'], candidates: ['交通费'], reason: '命中设计模式出租车规则。' },
        extraction: { method: 'pdf_text', text_chars: 24, pages_processed: 1, pages_total: 1, truncated: false },
        extracted_text_preview: '项目名称：出租车服务',
      }))
    }
    if (pathname === '/api/rules/import') return respondForMethod(method, ['POST'], () => jsonResponse({ categories: designState.categories, item_types: designState.item_types }))
    if (pathname === '/api/rules/export/current') return respondForMethod(method, ['GET'], () => blobResponse(JSON.stringify(designState), 'application/json', 'expenses-design-rules.json'))
    if (pathname.startsWith('/api/rules/backups/') && pathname.endsWith('/download')) return respondForMethod(method, ['GET'], () => blobResponse(JSON.stringify(designState), 'application/json', 'expenses-design-backup.json'))
    if (pathname === '/api/rules/categories') return respondForMethod(method, ['PUT'], () => jsonResponse({ category: designState.categories[0] }))
    if (pathname.startsWith('/api/rules/categories/')) return respondForMethod(method, ['DELETE'], () => jsonResponse({ deleted: decodeURIComponent(pathname.split('/').at(-1) ?? '') }))
    if (pathname === '/api/rules/item-types') return respondForMethod(method, ['PUT'], () => jsonResponse({ item_type: designState.item_types[0] }))
    if (pathname.startsWith('/api/rules/item-types/')) return respondForMethod(method, ['DELETE'], () => jsonResponse({ deleted: decodeURIComponent(pathname.split('/').at(-1) ?? '') }))

    if (pathname === '/api/settings/pdf-export') return respondForMethod(method, ['GET', 'PATCH'], () => jsonResponse({ can_manage: true, config: designPdfSettings }))

    if (pathname === '/api/batches') return respondForMethod(method, ['GET', 'POST'], () => method === 'POST'
      ? jsonResponse({ batch: { ...designBatch, invoiceApprovalGroups: groupsByBatch.get(batchId) ?? [] } }, 201)
      : jsonResponse({ batches: [
        { ...designBatch, invoiceApprovalGroups: groupsByBatch.get(batchId) ?? [] },
        { ...designSecondaryBatch, invoiceApprovalGroups: groupsByBatch.get(secondaryBatchId) ?? [] },
      ] }))
    const batchMatch = pathname.match(/^\/api\/batches\/([^/]+)(.*)$/)
    if (batchMatch && (batchMatch[1] === batchId || batchMatch[1] === secondaryBatchId)) {
      const currentBatchId = batchMatch[1]
      const suffix = batchMatch[2]
      const baseBundle = designBatchBundle(currentBatchId)
      const currentGroups = groupsByBatch.get(currentBatchId) ?? []
      const bundle = { ...baseBundle, batch: { ...baseBundle.batch, invoiceApprovalGroups: currentGroups } }
      if (suffix === '') return respondForMethod(method, ['GET', 'DELETE'], () => method === 'DELETE' ? jsonResponse({ deleted: currentBatchId }) : jsonResponse(bundle))
      if (suffix === '/title') return respondForMethod(method, ['PATCH'], async () => { const body = await requestJsonBody(input, init); return jsonResponse({ batch: { ...bundle.batch, title: typeof body.title === 'string' ? body.title : bundle.batch.title } }) })
      if (suffix === '/invoice-groups') {
        return respondForMethod(method, ['PATCH'], async () => {
          const body = await requestJsonBody(input, init)
          let nextGroups = currentGroups
          if (Array.isArray(body.groups)) {
            nextGroups = (body.groups as Array<{ id: string; category: string; itemIds: string[] }>).map((group) => ({
              id: group.id,
              category: group.category,
              itemIds: Array.isArray(group.itemIds) ? group.itemIds : [],
              bindings: currentGroups.find((existing) => existing.id === group.id)?.bindings ?? {},
            }))
          } else if (body.selection && typeof body.selection === 'object') {
            const selection = body.selection as { groupId?: string; widgetId?: string; instanceCode?: string }
            nextGroups = currentGroups.map((group) => {
              if (group.id !== selection.groupId || !selection.widgetId) return group
              const nextBindings = { ...group.bindings }
              if (!selection.instanceCode) {
                delete nextBindings[selection.widgetId]
              } else {
                const candidate = designConnectFieldsForCategory(group.category)
                  .find((field) => field.widgetId === selection.widgetId)?.options
                  .find((option) => option.instanceCode === selection.instanceCode)
                nextBindings[selection.widgetId] = {
                  instanceCode: selection.instanceCode,
                  label: candidate ? `${candidate.approvalName} #${candidate.serialId}` : selection.instanceCode,
                }
              }
              return { ...group, bindings: nextBindings }
            })
          }
          groupsByBatch.set(currentBatchId, nextGroups)
          return jsonResponse({ batch: { ...bundle.batch, invoiceApprovalGroups: nextGroups } })
        })
      }
      if (suffix === '/feishu/invoice-group-options') {
        return respondForMethod(method, ['GET'], () => {
          const categoryParam = url.searchParams.get('category') ?? ''
          const groupIdParam = url.searchParams.get('groupId') ?? ''
          const resolvedCategory = categoryParam || currentGroups.find((group) => group.id === groupIdParam)?.category || ''
          return jsonResponse({ connectFields: resolvedCategory ? designConnectFieldsForCategory(resolvedCategory) : [] })
        })
      }
      if (suffix === '/recognize-missing') return respondForMethod(method, ['POST'], () => jsonResponse(bundle))
      if (suffix === '/items') return respondForMethod(method, ['POST'], () => jsonResponse({ items: bundle.items, attachments: bundle.attachments, exceptions: [] }))
      if (suffix === '/attachments') return respondForMethod(method, ['POST'], () => jsonResponse({ attachments: bundle.attachments }))
      if (suffix.startsWith('/attachments/') && suffix.endsWith('/file')) return respondForMethod(method, ['GET'], () => blobResponse(designPdfBytes, 'application/pdf', designAttachments[0]!.original_filename))
      if (suffix.startsWith('/attachments/')) return respondForMethod(method, ['DELETE'], () => jsonResponse({ deleted: designAttachments[0]!.id }))
      if (suffix === '/items/category') return respondForMethod(method, ['PATCH'], () => jsonResponse(bundle))
      if (suffix === '/items/reorder') return respondForMethod(method, ['PATCH'], () => jsonResponse({ items: bundle.items }))
      if (suffix.startsWith('/items/') && suffix.endsWith('/file')) return respondForMethod(method, ['GET'], () => blobResponse(designReviewPdfBytes, 'application/pdf', 'expenses-design-invoice.pdf'))
      if (suffix.startsWith('/items/') && suffix.endsWith('/recognize')) return respondForMethod(method, ['POST'], () => jsonResponse({ item: itemForPath(pathname) }))
      if (suffix.startsWith('/items/')) return respondForMethod(method, ['DELETE', 'PATCH'], () => method === 'DELETE' ? jsonResponse({ deleted: itemForPath(pathname).id }) : jsonResponse({ item: itemForPath(pathname), resolvedException: null }))
      if (suffix.startsWith('/exceptions/') && suffix.endsWith('/resolve')) return respondForMethod(method, ['POST'], () => jsonResponse({ exception: resolvedException, item: bundle.items[0] }))
      if (suffix === '/feishu/preview') return respondForMethod(method, ['GET'], () => {
        const connectionId = url.searchParams.get('connectionId')
        const connection = connectionId === designSecondaryConnection.id ? designSecondaryConnection : designConnection
        const identity = connection.id === designSecondaryConnection.id ? designSecondaryIdentity : designIdentity
        const groupConnectFields: FeishuConnectField[] = []
        const groupIndexByCategory = new Map<string, number>()
        for (const group of currentGroups) {
          if (group.itemIds.length === 0) continue
          const nextIdx = (groupIndexByCategory.get(group.category) ?? 0) + 1
          groupIndexByCategory.set(group.category, nextIdx)
          for (const field of designConnectFieldsForCategory(group.category)) {
            const binding = group.bindings[field.widgetId]
            groupConnectFields.push({
              ...field,
              groupId: group.id,
              selectionKey: `${field.widgetId}:${group.category}:${group.id}`,
              name: `${group.category} · 组 ${nextIdx} → ${field.name}`,
              selectedInstanceCode: binding?.instanceCode,
              selectedLabel: binding?.label,
            })
          }
        }
        const previewConnectFields = groupConnectFields.length > 0
          ? [designTopLevelConnectField(), ...groupConnectFields]
          : []
        if (currentBatchId === secondaryBatchId) {
          return jsonResponse({
            ...designPreview,
            batchId: secondaryBatchId,
            batchUpdatedAt: secondaryBatchUpdatedAt,
            connectionId: connection.id,
            connectionName: connection.name,
            connectionRevision: connection.revision,
            totalAmountCents: 85350,
            invoiceCount: designSecondaryItems.length,
            summary: [
              `报销人：${designAccount.displayName}`,
              '报销总金额：¥853.50',
              '票据构成：共 2 张（普票 2 张）',
              '',
              '分类明细：',
              '招待费：¥688.00，共 1 张发票',
              '办公费：¥165.50，共 1 张发票',
            ].join('\n'),
            details: [
              { category: '招待费', reimbursementType: '招待费', amountCents: 68800, invoiceCount: 1 },
              { category: '办公费', reimbursementType: '办公费', amountCents: 16550, invoiceCount: 1 },
            ],
            feishuUserId: identity.feishuUserId,
            feishuUserName: identity.feishuUserName,
            attachments: designSecondaryItems.map((item) => item.original_filename),
            itineraryAttachments: [],
            companyField: connection.id === designConnection.id ? designPreview.companyField : undefined,
            connectFields: previewConnectFields,
          })
        }
        return jsonResponse({ ...designPreview, connectionId: connection.id, connectionName: connection.name, connectionRevision: connection.revision, feishuUserId: identity.feishuUserId, feishuUserName: identity.feishuUserName, companyField: connection.id === designConnection.id ? designPreview.companyField : undefined, connectFields: previewConnectFields })
      })
      if (suffix === '/feishu/target') return respondForMethod(method, ['PATCH'], () => jsonResponse({ batch: bundle.batch }))
      if (suffix === '/feishu/expense-types') return respondForMethod(method, ['GET'], () => jsonResponse({ categoryOptions: designExpenseTypeOptions }))
      if (suffix === '/feishu/submit') {
        return respondForMethod(method, ['POST'], async () => {
          const submitted = await requestJsonBody(input, init)
          const unchanged = submitted.batchUpdatedAt === designPreview.batchUpdatedAt
            && submitted.connectionRevision === designPreview.connectionRevision
            && submitted.feishuUserId === designPreview.feishuUserId
            && submitted.accountOptionId === designPreview.accountOptionId
            && submitted.accountBindingKey === designPreview.accountBindingKey
            && submitted.companyOptionId === 'company-hengwei'
            && submitted.pdfExportSettingsRevision === designPreview.pdfExportSettingsRevision
          return unchanged
            ? jsonResponse({ instanceCode: 'DESIGN-EXPENSES-APPROVAL', status: 'pending', duplicate: false, localAuditPending: false })
            : jsonResponse({ message: '飞书审批身份或收款账户已变化，请重新预览后提交' }, 409)
        })
      }
      if (suffix === '/export.xlsx') return respondForMethod(method, ['GET'], () => blobResponse('Design Mode Expenses export', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'expenses-design-export.xlsx'))
      if (suffix === '/export.pdf') return respondForMethod(method, ['GET'], () => blobResponse(designPdfBytes, 'application/pdf', 'expenses-design-export.pdf'))
    }

    if (pathname === '/api/feishu/targets') return respondForMethod(method, ['GET'], () => jsonResponse({
      targets: [
        { connectionId: designConnection.id, connectionName: designConnection.name, tenantKey: designConnection.tenantKey, approvalName: designConnection.approvalName, approvalCode: designConnection.approvalCode, approvalDefinitionId: 'design-definition-primary', connectionRevision: designConnection.revision, enabled: true, bound: true, selfBindAllowed: true },
        { connectionId: designSecondaryConnection.id, connectionName: designSecondaryConnection.name, tenantKey: designSecondaryConnection.tenantKey, approvalName: designSecondaryConnection.approvalName, approvalCode: designSecondaryConnection.approvalCode, approvalDefinitionId: 'design-definition-secondary', connectionRevision: designSecondaryConnection.revision, enabled: true, bound: true, selfBindAllowed: true },
      ],
      defaultConnectionId: designConnection.id,
      defaultConnectionResolution: 'saved',
    }))
    if (pathname === '/api/feishu/status') return respondForMethod(method, ['GET'], () => jsonResponse({ connections: [designConnection, designSecondaryConnection], connectionDrafts: [designDraft], identities: [designIdentity, designSecondaryIdentity], defaultConnectionId: designConnection.id }))
    if (pathname === '/api/feishu/setup-status') return respondForMethod(method, ['GET'], () => {
      const incomplete = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('setup') === 'incomplete'
      return jsonResponse(incomplete
        ? { ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' }
        : { ready: true, connectionConfigured: true, identityConfigured: true, receiptAccountConfigured: true, identity: { feishuUserName: designIdentity.feishuUserName, feishuUserId: designIdentity.feishuUserId, adminManaged: designIdentity.adminManaged }, receiptAccountUpdatedAt: '2026-07-24T08:00:00.000Z' })
    })
    if (pathname === '/api/feishu/receipt-account') return respondForMethod(method, ['GET', 'PATCH'], () => {
      const incomplete = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('setup') === 'incomplete'
      return jsonResponse({ setting: incomplete
        ? { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' }
        : { value: '户名：张三\n收款人账号：6222 0000 0000 1234\n收款人账号开户行：中国工商银行徐汇支行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } })
    })
    if (pathname === '/api/feishu/workflow-defaults') return respondForMethod(method, ['GET', 'PATCH'], () => jsonResponse({
      setting: {
        connectionId: designConnection.id,
        connectionName: designConnection.name,
        approvalName: designConnection.approvalName,
        companyField: designPreview.companyField,
        workflowFields: designPreview.workflowFields ?? [],
        companyOptionId: designPreview.companyField?.options[0]?.value ?? '',
        workflowValues: {},
        updatedAt: '2026-07-24T08:00:00.000Z',
      },
    }))
    if (pathname === '/api/feishu/inbox') return respondForMethod(method, ['GET'], () => jsonResponse({ approvals: [
      { id: 'design-approval-1', batchId: designBatch.id, batchTitle: '上海出差报销', submittedBy: { displayName: designAccount.displayName, username: designAccount.username }, isOwn: true, canOpenDetail: true, status: 'approved', totalAmountCents: 286450, invoiceCount: 8, submittedAt: '2026-07-18T03:00:00.000Z', statusUpdatedAt: '2026-07-18T03:10:00.000Z' },
      { id: 'design-approval-2', batchId: 'design-batch-2', batchTitle: '客户拜访报销', submittedBy: { displayName: '李四', username: 'li-si' }, isOwn: false, canOpenDetail: false, status: 'pending', totalAmountCents: 98600, invoiceCount: 3, submittedAt: '2026-07-17T07:30:00.000Z', statusUpdatedAt: '2026-07-17T07:30:00.000Z' },
      { id: 'design-approval-3', batchId: 'design-batch-3', batchTitle: '团队活动费用', submittedBy: { displayName: '王小明', username: 'wang-xiaoming' }, isOwn: false, canOpenDetail: false, status: 'rejected', totalAmountCents: 126800, invoiceCount: 5, submittedAt: '2026-07-12T09:00:00.000Z', statusUpdatedAt: '2026-07-13T02:20:00.000Z' },
    ] }))
    if (pathname === '/api/feishu/options') return respondForMethod(method, ['GET'], () => jsonResponse({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [{ value: 'traffic', label: '交通费' }, { value: 'travel', label: '差旅费' }, { value: 'entertainment', label: '招待费' }] }))
    if (pathname === '/api/feishu/default-connection') return respondForMethod(method, ['PATCH'], () => jsonResponse({ defaultConnectionId: designConnection.id }))
    if (pathname === '/api/feishu/connection') return respondForMethod(method, ['PUT'], () => jsonResponse({ connection: designConnection }))
    if (pathname === '/api/feishu/connection-draft') return respondForMethod(method, ['PUT'], () => jsonResponse({ draft: designDraft }))
    if (pathname.startsWith('/api/feishu/connection-draft/')) return respondForMethod(method, ['DELETE'], () => jsonResponse({ deleted: pathname.split('/').at(-1) }))
    if (pathname === '/api/feishu/connection/verify') return respondForMethod(method, ['POST'], () => jsonResponse({ ok: true, approvalCode: designConnection.approvalCode, definitionName: 'Expenses 设计模式费用报销', checkedFields: 8 }))
    if (pathname === '/api/feishu/events/subscribe') return respondForMethod(method, ['POST'], () => jsonResponse({ ok: true, approvalCode: designConnection.approvalCode }))
    if (pathname === '/api/feishu/definition/read') return respondForMethod(method, ['POST'], () => jsonResponse({ ok: true, approvalCode: designConnection.approvalCode, definitionName: 'Expenses 设计模式费用报销', fields: designFields, categoryOptions: designConnection.categoryOptions, categoryChoices: [{ value: 'traffic', label: '交通费' }, { value: 'travel', label: '差旅费' }, { value: 'entertainment', label: '招待费' }], accountChoices: [], accountWidgetType: 'textarea', companyChoices: designPreview.companyField?.options ?? [], companyWidgetType: 'radioV2' }))
    if (pathname === '/api/feishu/identity/account') return respondForMethod(method, ['PATCH'], () => jsonResponse({ identity: designIdentity }))
    if (pathname === '/api/feishu/identity-links') return respondForMethod(method, ['GET'], () => jsonResponse({ identityLinks: [designIdentity] }))
    if (pathname.startsWith('/api/feishu/identity-links/')) return respondForMethod(method, ['PUT'], () => jsonResponse({ identity: designIdentity }))
    if (pathname === '/passauth/api/passauth/accounts') return respondForMethod(method, ['GET'], () => jsonResponse({ accounts: designMappingAccounts }))

    return jsonResponse({ message: `Design Mode fixture missing: ${pathname}` }, 404)
  }
}

export function setupExpensesDesignMode(env: DesignModeEnv = import.meta.env) {
  if (!isExpensesDesignModeEnabled(env) || typeof window === 'undefined') return
  globalThis.fetch = createExpensesDesignModeFetch()
}
