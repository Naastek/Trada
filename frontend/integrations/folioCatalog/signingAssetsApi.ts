import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { folioConditionalGet, folioRequest } from './api'
import { createSessionSwrCache } from './sessionDataCache'

export type SigningAssetKind = 'stamp' | 'signature'
export type SigningDocumentSide = 'pickup' | 'delivery'
export type SigningStampType = 'shipping' | 'official' | 'contract' | 'finance' | 'other' | ''

export const STAMP_TYPE_OPTIONS: Array<{ value: Exclude<SigningStampType, ''>; label: string }> = [
  { value: 'shipping', label: '发货专用章' },
  { value: 'official', label: '公章' },
  { value: 'contract', label: '合同专用章' },
  { value: 'finance', label: '财务专用章' },
  { value: 'other', label: '其他印章' },
]

export function inferStampTypeFromName(name: string): Exclude<SigningStampType, ''> {
  const normalized = name.trim()
  if (/发货|发运|出货|业务(?:专用)?章/.test(normalized)) return 'shipping'
  if (/合同/.test(normalized)) return 'contract'
  if (/财务|发票/.test(normalized)) return 'finance'
  if (/公章/.test(normalized)) return 'official'
  return 'other'
}

export function effectiveStampType(asset: Pick<FolioSigningAsset, 'stampType' | 'name'>): Exclude<SigningStampType, ''> {
  if (asset.stampType && STAMP_TYPE_OPTIONS.some((item) => item.value === asset.stampType)) {
    return asset.stampType as Exclude<SigningStampType, ''>
  }
  return inferStampTypeFromName(asset.name)
}

export function stampTypeLabel(type: SigningStampType | undefined): string {
  const found = STAMP_TYPE_OPTIONS.find((item) => item.value === type)
  return found?.label ?? '未分类'
}

export interface FolioSigningAssetFolder {
  id: string
  kind: 'stamp'
  name: string
  entityId: string | null
  createdAt: string
  updatedAt: string
}

export interface FolioSigningAsset {
  id: string
  assetId: string
  kind: SigningAssetKind
  stampType?: SigningStampType
  name: string
  folderId: string
  entityId: string
  ownerAuthUserId: string
  imageHash: string
  imageSizeBytes: number
  widthPx: number
  heightPx: number
  defaultRotation: number
  documentSides: SigningDocumentSide[]
  defaultLayers: Record<string, unknown> | null
  isDefault: boolean
  enabled: boolean
  canRestoreCrop: boolean
  sourceApp: string
  createdAt: string
  updatedAt: string
}

export interface FolioSigningAssetOwner {
  id: string
  displayName: string
  isPlatformAdmin?: boolean
}

export interface FolioSigningAssetsPayload {
  assets: FolioSigningAsset[]
  folders: FolioSigningAssetFolder[]
  owners: FolioSigningAssetOwner[]
  actor: {
    authUserId: string
    displayName: string
    isPlatformAdmin: boolean
    canEditStamps: boolean
    readonlyPreview?: boolean
  }
}

const folioApiRoot = TRADA_API_BASE_PATHS.folio.replace(/\/$/, '')

export function signingAssetImageUrl(id: string, versionTag?: string): string {
  const base = `${folioApiRoot}/signing-assets/${encodeURIComponent(id)}/image`
  return versionTag ? `${base}?v=${encodeURIComponent(versionTag)}` : base
}

export const folioSigningAssetsPayloadCache = createSessionSwrCache<FolioSigningAssetsPayload>({
  key: 'folio.signingAssets.payload.v2',
})

export const folioSigningAssetsApi = {
  list: () =>
    folioConditionalGet<FolioSigningAssetsPayload>('/signing-assets', folioSigningAssetsPayloadCache, {
      resolveAuthUserId: (data) => data?.actor?.authUserId,
    }),
  createFolder: async (input: { name: string; entityId?: string | null }) => {
    const res = await folioRequest<{ folder: FolioSigningAssetFolder }>('/signing-asset-folders', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
  updateFolder: async (id: string, input: { name?: string; entityId?: string | null }) => {
    const res = await folioRequest<{ folder: FolioSigningAssetFolder }>(`/signing-asset-folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
  createAsset: async (input: {
    kind: SigningAssetKind
    stampType?: SigningStampType
    name: string
    imageData: string
    folderId?: string
    entityId?: string
    ownerAuthUserId?: string
    defaultRotation?: number
    documentSides?: SigningDocumentSide[]
    isDefault?: boolean
    sourceApp?: string
  }) => {
    const res = await folioRequest<{ asset: FolioSigningAsset }>('/signing-assets', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
  updateAsset: async (
    id: string,
    input: {
      stampType?: SigningStampType
      name?: string
      folderId?: string
      entityId?: string
      ownerAuthUserId?: string
      defaultRotation?: number
      documentSides?: SigningDocumentSide[]
      isDefault?: boolean
      enabled?: boolean
    },
  ) => {
    const res = await folioRequest<{ asset: FolioSigningAsset }>(`/signing-assets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
  replaceAssetImage: async (id: string, input: { imageData: string; defaultRotation?: number }) => {
    const res = await folioRequest<{ asset: FolioSigningAsset }>(`/signing-assets/${encodeURIComponent(id)}/replacement`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
  deleteAsset: async (id: string) => {
    const res = await folioRequest<{ deletedAssetId: string; deletedVersionIds: string[] }>(`/signing-assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    folioSigningAssetsPayloadCache.clear()
    return res
  },
}
