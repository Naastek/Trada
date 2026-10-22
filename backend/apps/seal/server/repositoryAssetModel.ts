import type { SealAssetFolder, SealAssetVersion, SealLayer } from '../shared/types.js'

export interface AssetRow {
  id: string
  asset_id: string
  kind: string
  name: string
  folder_id: string
  owner_auth_user_id: string
  image_path: string
  image_hash: string
  image_size_bytes: number
  width_px: number
  height_px: number
  default_rotation: number
  enabled: number
  created_at: string
}

export interface AssetFolderRow {
  id: string
  kind: string
  name: string
  created_at: string
}

export function mapAsset(row: AssetRow): SealAssetVersion {
  return {
    id: row.id,
    assetId: row.asset_id,
    kind: row.kind === 'signature' ? 'signature' : 'stamp',
    name: row.name,
    folderId: row.folder_id,
    ownerAuthUserId: row.owner_auth_user_id,
    imagePath: row.image_path,
    imageHash: row.image_hash,
    widthPx: row.width_px,
    heightPx: row.height_px,
    defaultRotation: row.default_rotation,
    canRestoreCrop: false,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  }
}

export function mapAssetFolder(row: AssetFolderRow): SealAssetFolder {
  return {
    id: row.id,
    kind: 'stamp',
    name: row.name,
    createdAt: row.created_at,
  }
}

export function usedAssetDetails(layers: SealLayer[]) {
  return layers
    .filter((layer) => layer.assetVersionId)
    .map((layer) => ({
      assetId: layer.assetId ?? '',
      assetName: layer.assetName ?? '',
      assetVersionId: layer.assetVersionId ?? '',
      pageIndex: layer.pageIndex,
      placement: layer.placement ?? 'normal',
      type: layer.type,
    }))
}
