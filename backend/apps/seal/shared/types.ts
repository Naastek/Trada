export type SealCaseStatus = 'draft' | 'ready' | 'archived'
export type SealAssetKind = 'stamp' | 'signature'
export type SealLayerType = 'stamp' | 'signature' | 'date'
export type SealLayerPlacement = 'normal' | 'consecutive' | 'final-page'

export interface SealProfile {
  authUserId: string
  username: string
  displayName: string
  role: 'admin' | 'operator' | 'viewer'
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
  archivedPdfPath: string
  pageCount: number
  layers: SealLayer[]
  oaExternalRef: string
  analysisStatus: string
  summaryJson: Record<string, unknown>
  createdAt: string
  updatedAt: string
  archivedAt: string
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
