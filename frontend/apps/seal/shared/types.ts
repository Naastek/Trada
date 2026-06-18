export type SealCaseStatus = 'draft' | 'ready' | 'archived'
export type SealAssetKind = 'stamp' | 'signature'
export type SealLayerType = 'stamp' | 'signature' | 'date'
export type SealLayerPlacement = 'normal' | 'consecutive' | 'final-page'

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
  createdAt: string
  updatedAt: string
  archivedAt: string
}
