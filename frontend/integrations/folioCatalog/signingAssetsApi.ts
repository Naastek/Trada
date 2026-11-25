import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { folioRequest } from './api'

export type SigningAssetKind = 'stamp' | 'signature'
export type SigningDocumentSide = 'pickup' | 'delivery'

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

export const folioSigningAssetsApi = {
  list: () => folioRequest<FolioSigningAssetsPayload>('/signing-assets'),
  createFolder: (input: { name: string; entityId?: string | null }) =>
    folioRequest<{ folder: FolioSigningAssetFolder }>('/signing-asset-folders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateFolder: (id: string, input: { name?: string; entityId?: string | null }) =>
    folioRequest<{ folder: FolioSigningAssetFolder }>(`/signing-asset-folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  createAsset: (input: {
    kind: SigningAssetKind
    name: string
    imageData: string
    folderId?: string
    entityId?: string
    ownerAuthUserId?: string
    defaultRotation?: number
    documentSides?: SigningDocumentSide[]
    isDefault?: boolean
    sourceApp?: string
  }) =>
    folioRequest<{ asset: FolioSigningAsset }>('/signing-assets', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateAsset: (
    id: string,
    input: {
      name?: string
      folderId?: string
      entityId?: string
      ownerAuthUserId?: string
      defaultRotation?: number
      documentSides?: SigningDocumentSide[]
      isDefault?: boolean
      enabled?: boolean
    },
  ) =>
    folioRequest<{ asset: FolioSigningAsset }>(`/signing-assets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  replaceAssetImage: (id: string, input: { imageData: string; defaultRotation?: number }) =>
    folioRequest<{ asset: FolioSigningAsset }>(`/signing-assets/${encodeURIComponent(id)}/replacement`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteAsset: (id: string) =>
    folioRequest<{ deletedAssetId: string; deletedVersionIds: string[] }>(`/signing-assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
}
