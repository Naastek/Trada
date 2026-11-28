export type SealCaseStatus = 'draft' | 'ready' | 'closed' | 'archived'
export type SealAssetKind = 'stamp' | 'signature'
export type SealLayerType = 'stamp' | 'signature' | 'date'
export type SealLayerPlacement = 'normal' | 'consecutive' | 'final-page'
export type SealCaseSource = 'manual' | 'feishu'

export interface SealProfile {
  authUserId: string
  username: string
  displayName: string
  role: 'admin' | 'operator'
  status: 'active' | 'inactive'
  createdAt: string
  updatedAt: string
}

export interface SealAssetVersion {
  id: string
  assetId: string
  kind: SealAssetKind
  name: string
  folderId: string
  ownerAuthUserId: string
  imagePath: string
  imageHash: string
  widthPx: number
  heightPx: number
  defaultRotation: number
  canRestoreCrop: boolean
  enabled: boolean
  createdAt: string
}

export interface SealAssetFolder {
  id: string
  kind: Extract<SealAssetKind, 'stamp'>
  name: string
  createdAt: string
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

export interface ConsecutiveSealGroup {
  id: string
  kind: 'consecutive'
  assetId: string
  assetVersionId: string
  assetName: string
  yRatio: number
  layers: SealLayer[]
}

export interface SealCaseRecord {
  id: string
  title: string
  sealReason: string
  status: SealCaseStatus
  operatorAuthUserId: string
  operatorUsername: string
  operatorDisplayName: string
  approvalProofPath: string
  approvalProofFileName: string
  sourceFilePath: string
  sourceFileName: string
  normalizedPdfPath: string
  previewPdfPath: string
  archivedPdfPath: string
  pageCount: number
  layers: SealLayer[]
  oaExternalRef: string
  analysisStatus: string
  summaryJson: Record<string, unknown>
  createdAt: string
  updatedAt: string
  archivedAt: string
  source: SealCaseSource
  companyName: string
  companyFolderId: string
  feishuConnectionId: string
  feishuInstanceCode: string
  feishuBatchId: string
  feishuAttachmentIndex?: number
  feishuBatchAttachmentCount?: number
  feishuBatchHasSplitOwners?: boolean
  feishuCompletionStatus?: 'pending' | 'completed' | 'archived'
  allowedStampAssetIds: string[]
  requiredStampAssetIds?: string[]
  stampRequirementStatus?: 'verified' | 'legacy_single' | 'needs_review'
  layersRevision: number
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

export interface FeishuStampApprovalProof {
  version: 1
  source: 'approval_definition'
  widgetId: string
  controlType: string
  selectedElectronicOptions: Array<{ optionId: string; assetId: string }>
}

export interface FeishuApprovalOptionControl {
  id: string
  name: string
  type: string
  options: Array<{ id: string; label: string }>
}

export interface FeishuConnectionMapping {
  connectionId: string
  fields: FeishuApprovalFieldMapping
  companyOptions: Record<string, FeishuCompanyOptionMapping>
  stampMappings: Record<string, Record<string, FeishuStampOptionMapping>>
  /** Stamp option IDs that this connection handles outside Seal. */
  ignoredStampOptionIds: string[]
  /** Server-validated display labels keyed by ignored stamp option ID. */
  ignoredStampOptionLabels: Record<string, string>
  updatedByAuthUserId: string
  updatedAt: string
}

export interface FeishuApprovalBatch {
  id: string
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  operatorAuthUserId: string
  companyName: string
  sealReason: string
  status: 'processing' | 'imported' | 'failed'
  errorMessage: string
  createdAt: string
  updatedAt: string
}

export interface FeishuImportFailure {
  acknowledged?: boolean
  outcomeCode?: 'offline_only'
  offlineStampNames?: string[]
  canRetry: boolean
  retryCount: number
  status: 'queued' | 'processing' | 'complete' | 'failed' | 'terminal'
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

export interface SealAuditLog {
  id: string
  caseId: string
  actorAuthUserId: string
  actorUsername: string
  actorDisplayName: string
  action: string
  detail: Record<string, unknown>
  createdAt: string
}

export interface SealCaseInput {
  title: string
  sealReason: string
  oaExternalRef?: string
}

export interface ProvisionPlatformUserProfileInput {
  username: string
  displayName: string
}
