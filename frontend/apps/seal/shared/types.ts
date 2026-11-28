export type SealCaseStatus = 'draft' | 'ready' | 'closed' | 'archived'
export type SealAssetKind = 'stamp' | 'signature'
export type SealLayerType = 'stamp' | 'signature' | 'date'
export type SealLayerPlacement = 'normal' | 'consecutive' | 'final-page'
export type SealCaseSource = 'manual' | 'feishu'

export interface SealActor {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin?: boolean
}

export interface SealLayerClip {
  xRatio: number
  widthRatio: number
}

export interface SealLayer {
  id: string
  type: SealLayerType
  placement?: SealLayerPlacement
  groupId?: string
  pageIndex: number
  assetId?: string
  assetVersionId?: string
  assetName?: string
  text?: string
  xRatio: number
  yRatio: number
  widthRatio: number
  heightRatio: number
  rotation: number
  clip?: SealLayerClip
}

export interface SealAssetVersion {
  id: string
  assetId: string
  kind: SealAssetKind
  name: string
  folderId: string
  ownerAuthUserId: string
  imageHash: string
  widthPx: number
  heightPx: number
  defaultRotation: number
  canRestoreCrop?: boolean
  enabled: boolean
  createdAt: string
}

export interface SealAssetFolder {
  id: string
  kind: Extract<SealAssetKind, 'stamp'>
  name: string
  createdAt: string
}

export interface SealCaseRecord {
  id: string
  title: string
  sealReason: string
  status: SealCaseStatus
  operatorAuthUserId: string
  operatorUsername: string
  operatorDisplayName: string
  approvalProofFileName: string
  sourceFileName: string
  archivedPdfPath: string
  pageCount: number
  layers: SealLayer[]
  oaExternalRef: string
  summaryJson?: Record<string, unknown>
  createdAt: string
  updatedAt: string
  archivedAt: string
  source?: SealCaseSource
  companyName?: string
  companyFolderId?: string
  feishuConnectionId?: string
  feishuInstanceCode?: string
  feishuBatchId?: string
  feishuAttachmentIndex?: number
  feishuBatchAttachmentCount?: number
  feishuBatchHasSplitOwners?: boolean
  feishuCompletionStatus?: 'pending' | 'completed' | 'archived'
  allowedStampAssetIds?: string[]
  requiredStampAssetIds?: string[]
  stampRequirementStatus?: 'verified' | 'legacy_single' | 'needs_review'
  layersRevision?: number
  canReeditArchived?: boolean
}

export type FeishuBatchAttachmentCompletionStatus = 'pending' | 'completed' | 'archived'

export interface FeishuBatchAttachment {
  case: SealCaseRecord
  attachmentIndex: number
  completionStatus: FeishuBatchAttachmentCompletionStatus
  completedAt: string
  completedLayersRevision: number
}

export interface FeishuBatchWorkbench {
  batchId: string
  archiveStatus: 'active' | 'finalizing' | 'archived'
  totalCount: number
  completedCount: number
  allCompleted: boolean
  canFinalize: boolean
  attachments: FeishuBatchAttachment[]
}

export interface FeishuBatchFinalizeFile {
  caseId: string
  attachmentIndex: number
  fileName: string
}

export interface FeishuBatchFinalizeResponse {
  batch: FeishuBatchWorkbench
  files: FeishuBatchFinalizeFile[]
}

export interface FeishuIdentityLink {
  id: string
  connectionId: string
  feishuUserId: string
  feishuUserName: string
  authUserId: string
  createdAt: string
  updatedAt: string
}

export interface FeishuBindingStatus {
  connectionId: string
  connectionName: string
  status: 'bound' | 'skipped' | 'pending'
  feishuUserName: string
  updatedAt: string
}

export interface FeishuApprovalFieldMapping {
  company: string
  stampTypes: string
  reason: string
  attachments: string
  title?: string
}

export interface FeishuCompanyOptionMapping {
  companyName: string
  folderId: string
}

export interface FeishuStampOptionMapping {
  assetId: string
  stampName?: string
}

export interface FeishuApprovalOptionControl {
  id: string
  name: string
  type: string
  options: Array<{ id: string; label: string }>
}

export interface FeishuAdminConnection {
  id: string
  name: string
  appId: string
  appSecretConfigured: boolean
  verificationTokenConfigured: boolean
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
  fields: FeishuApprovalFieldMapping
  companyOptions: Record<string, FeishuCompanyOptionMapping>
  stampMappings: Record<string, Record<string, FeishuStampOptionMapping>>
  ignoredStampOptionIds?: string[]
  updatedAt: string
  connectionUpdatedAt: string
}

export type FeishuImportStatus = 'queued' | 'processing' | 'complete' | 'failed' | 'terminal'

export interface FeishuImportFailure {
  acknowledged?: boolean
  outcomeCode?: 'offline_only'
  offlineStampNames?: string[]
  canRetry?: boolean
  retryCount?: number
  status?: FeishuImportStatus
  id: string
  instanceCode: string
  applicantFeishuUserId: string
  operatorAuthUserId: string
  tradaUsername: string
  feishuUserName: string
  companyName: string
  sealReason: string
  attempts: number
  errorMessage: string
  updatedAt: string
}

export interface SealProfileSummary {
  authUserId: string
  username: string
  displayName: string
  role: 'admin' | 'operator'
  status: 'active' | 'inactive'
  feishuCaseEligible: boolean
}

export interface SealUserSummary {
  authUserId: string
  displayName: string
}
