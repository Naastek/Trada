export interface FeishuFieldMapping {
  company?: string
  reason: string
  details: string
  detailType: string
  detailContent: string
  detailDate: string
  detailAmount: string
  account: string
  attachments: string
}

export interface FeishuConnectionInput {
  id?: string
  name: string
  approvalName?: string
  appId: string
  appSecret?: string
  verificationToken?: string
  tenantKey?: string
  approvalCode: string
  approvalDefinitionId?: string
  oauthRedirectUrl: string
  enabled: boolean
  submitMode: 'review' | 'automatic'
  fields: FeishuFieldMapping
  categoryOptions: Record<string, string>
}

export interface FeishuConnection extends Omit<FeishuConnectionInput, 'appSecret'> {
  id: string
  appSecret: string
  hasAppSecret: boolean
  verificationToken: string
  hasVerificationToken: boolean
  revision: number
  updatedAt: string
}

export interface FeishuConnectionDraft extends Omit<FeishuConnectionInput, 'appSecret'> {
  id: string
  appSecretConfigured: boolean
  verificationTokenConfigured: boolean
  updatedAt: string
}

export interface FeishuIdentityLink {
  connectionId: string
  authUserId: string
  feishuUserId: string
  feishuUserName: string
  accountOptionId: string
  adminManaged: boolean
  updatedAt: string
}

export interface FeishuApprovalRecord {
  id: string
  connectionId: string
  connectionName: string
  batchId: string
  batchTitle: string
  submittedBy: { displayName: string; username: string }
  isOwn: boolean
  canOpenDetail: boolean
  status: 'pending' | 'returned' | 'approved' | 'rejected' | 'canceled'
  serialNumber?: string
  returnReason?: string
  canRevise?: boolean
  totalAmountCents: number
  invoiceCount: number
  submittedAt: string
  statusUpdatedAt: string
}

export interface FeishuWorkflowField {
  widgetId: string
  selectionKey: string
  name: string
  type: 'radio' | 'radioV2' | 'number' | 'amount' | 'input' | 'textarea' | 'date'
  required: boolean
  placement: 'topLevel' | 'detailRow'
  categories: string[]
  options: Array<{ value: string; label: string }>
  visibleWhen?: { selectionKey: string; values: string[] }
}

export interface FeishuReceiptAccountRequirement {
  name: string
  required: boolean
  configured: boolean
  visibleWhen?: { selectionKey: string; values: string[] }
}

export interface FeishuStateRefreshSource {
  resumeQueuedEvents(): Promise<void>
  refreshSubmittedStatuses(): Promise<void>
}


export interface SubmissionRow { approval_code: string; app_id: string; tenant_key: string; id: string; batch_id: string; batch_updated_at: string; owner_auth_user_id: string; actor_username: string; actor_display_name: string; batch_title: string; total_amount_cents: number; invoice_count: number; connection_id: string; connection_revision: number; connection_name: string; feishu_user_id: string; serial_number: string; return_task_id: string; return_reason: string; detail_pruned_at?: string; archive_summary_json?: string; uuid: string; status: string; instance_code: string; audit_status: string; error_message: string; created_at: string; updated_at: string }

export interface SubmissionFileRow {
  id: string
  submission_id: string
  batch_id: string
  owner_auth_user_id: string
  role: 'merged_pdf' | 'workbook_xlsx'
  original_filename: string
  stored_path: string
  stored_size_bytes: number
  media_type: string
  content_sha256: string
  created_at: string
}

export interface RevisionRow { id: string; source_submission_id: string; source_batch_id: string; batch_id: string; owner_auth_user_id: string; connection_id: string; approval_code: string; instance_code: string; task_id: string; feishu_user_id: string; serial_number: string; return_reason: string; batch_updated_at: string; form_sha256: string; batch_title: string; total_amount_cents: number; invoice_count: number; submitted_at: string; status: string; error_message: string; created_at: string; updated_at: string }

export interface ConnectionRow { id: string; name: string; approval_name: string; app_id: string; encrypted_app_secret: string; encrypted_verification_token: string; tenant_key: string; approval_code: string; approval_definition_id: string; oauth_redirect_url: string; enabled: number; submit_mode: 'review' | 'automatic'; fields_json: string; category_options_json: string; revision: number; updated_at: string }

export interface ConnectionDraftRow { connection_id: string; auth_user_id: string; name: string; approval_name: string; app_id: string; encrypted_app_secret: string; encrypted_verification_token: string; tenant_key: string; approval_code: string; approval_definition_id: string; oauth_redirect_url: string; enabled: number; submit_mode: 'review' | 'automatic'; fields_json: string; category_options_json: string; updated_at: string }

export interface IdentityRow { connection_id: string; auth_user_id: string; feishu_user_id: string; feishu_user_name: string; account_option_id: string; encrypted_native_account_value: string; native_account_source_instance_code: string; native_account_sync_pending: number; admin_managed: number; updated_at: string }

export interface ReceiptAccountRow { auth_user_id: string; encrypted_value: string; updated_at: string }

export interface EventRow { id: string; connection_id: string; instance_code: string; applicant_feishu_user_id: string; event_status: string; status: string; attempts: number; error_message: string; created_at: string; updated_at: string }

export interface InboxRow { id: string; batch_id: string; owner_auth_user_id: string; actor_username: string; actor_display_name: string; batch_title: string; total_amount_cents: number; invoice_count: number; connection_id: string; connection_name: string; feishu_user_id: string; serial_number: string; return_task_id: string; return_reason: string; detail_pruned_at: string; submitted_at: string; event_status: string | null; event_updated_at: string | null }
