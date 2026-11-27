import {
  createFolioSigningAsset,
  deleteFolioSigningAsset,
  getFolioSigningAssetById,
  inferSigningStampType,
  listFolioSigningAssets,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
  type FolioSigningAsset,
  type SigningDefaultLayers,
  type SigningDocumentSide,
  type SigningStampType,
} from '@trada/core-db'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type { SigningPresetInput, SigningPresetRecord, UserRecord } from '../shared/types.js'
import type { CoreQueryable } from './coreFolioReader.js'
import { HttpError } from './httpError.js'

function ownerKeyForUser(user: UserRecord, authUserId?: string | null): string {
  return authUserId?.trim() || user.id
}

export function buildCoreSigningPresetImageUrl(assetId: string, imageHash?: string | null): string {
  const base = `${TRADA_API_BASE_PATHS.formdesk}/signing-presets/${encodeURIComponent(assetId)}/image`
  const hash = imageHash?.trim()
  return hash ? `${base}?v=${encodeURIComponent(hash)}` : base
}

export function mapCoreSigningAssetToFormDeskPreset(
  asset: FolioSigningAsset,
  currentUser: UserRecord,
  options: { imageMode?: 'url' | 'dataUrl' } = {},
): SigningPresetRecord {
  const defaultLayers = asset.defaultLayers && typeof asset.defaultLayers === 'object'
    ? (asset.defaultLayers as SigningPresetRecord['defaultLayers'])
    : undefined
  const imageData = options.imageMode === 'url'
    ? buildCoreSigningPresetImageUrl(asset.id, asset.imageHash)
    : asset.imageData
  return {
    id: asset.id,
    kind: asset.kind,
    ...(asset.kind === 'stamp' ? { stampType: asset.stampType || inferSigningStampType(asset.name) } : {}),
    name: asset.name,
    imageData,
    userId: asset.kind === 'signature' ? currentUser.id : '',
    serviceCompanyId: asset.kind === 'stamp' ? asset.entityId : '',
    documentSides: asset.documentSides,
    isDefault: asset.isDefault,
    ...(defaultLayers ? { defaultLayers } : {}),
  }
}

export function isCoreAssetEligibleForFormDesk(
  asset: FolioSigningAsset,
  visibleServiceCompanyIds?: Set<string>,
): boolean {
  if (asset.kind !== 'stamp') return true
  if (!asset.entityId) return false
  if (visibleServiceCompanyIds && !visibleServiceCompanyIds.has(asset.entityId)) return false
  const effectiveStampType = asset.stampType || inferSigningStampType(asset.name)
  return effectiveStampType === 'shipping'
}

export async function listCoreFormDeskSigningPresets(
  corePool: CoreQueryable,
  user: UserRecord,
  options: {
    authUserId?: string | null
    sharedOnly?: boolean
    visibleServiceCompanyIds?: Set<string>
    fallbackPresets?: SigningPresetRecord[] | (() => SigningPresetRecord[])
    includeImageData?: boolean
  } = {},
): Promise<SigningPresetRecord[]> {
  const resolveFallback = () =>
    typeof options.fallbackPresets === 'function'
      ? options.fallbackPresets()
      : (options.fallbackPresets ?? [])
  const includeImageData = options.includeImageData !== false
  let coreAssets: FolioSigningAsset[]
  try {
    coreAssets = await listFolioSigningAssets(corePool, {
      enabledOnly: true,
      ownerAuthUserId: ownerKeyForUser(user, options.authUserId),
      sharedOnly: options.sharedOnly,
      includeImageData,
    })
  } catch {
    // Table may not exist in older mock test fixtures that only created folio.records
    return resolveFallback()
  }

  if (coreAssets.length === 0) {
    const fallback = resolveFallback()
    if (fallback.length > 0) return fallback
  }

  const imageMode = includeImageData ? 'dataUrl' : 'url'
  return coreAssets
    .filter((asset) => isCoreAssetEligibleForFormDesk(asset, options.visibleServiceCompanyIds))
    .map((asset) => mapCoreSigningAssetToFormDeskPreset(asset, user, { imageMode }))
}

export async function getCoreFormDeskSigningAssetImage(
  corePool: CoreQueryable,
  id: string,
  user: UserRecord,
  options: {
    authUserId?: string | null
    sharedOnly?: boolean
  } = {},
): Promise<{ imageData: string; imageHash: string } | null> {
  let asset: FolioSigningAsset | null = null
  try {
    asset = await getFolioSigningAssetById(corePool, id)
  } catch {
    return null
  }
  if (!asset) return null
  if (asset.kind === 'signature') {
    if (options.sharedOnly) {
      throw new HttpError(403, '私人签名不可在模拟中查看')
    }
    const canManageAll = user.modulePermissions
      ? user.modulePermissions.effectivePermissionKeys.includes('formdesk.signingAssets.manageAll')
      : user.role === 'admin'
    if (!canManageAll && asset.ownerAuthUserId !== ownerKeyForUser(user, options.authUserId)) {
      throw new HttpError(403, '无权查看他人个人签名')
    }
  }
  return {
    imageData: asset.imageData,
    imageHash: asset.imageHash,
  }
}

export async function createCoreFormDeskSigningPreset(
  corePool: CoreQueryable,
  input: SigningPresetInput,
  user: UserRecord,
  authUserId?: string | null,
): Promise<SigningPresetRecord> {
  const kind = input.kind === 'signature' ? 'signature' : 'stamp'
  const asset = await createFolioSigningAsset(corePool, {
    kind,
    stampType: kind === 'stamp' ? ((input.stampType as SigningStampType | undefined) ?? 'shipping') : '',
    name: input.name,
    entityId: kind === 'stamp' ? (input.serviceCompanyId ?? '') : '',
    ownerAuthUserId: kind === 'signature' ? ownerKeyForUser(user, authUserId) : '',
    imageData: input.imageData,
    documentSides: input.documentSides as SigningDocumentSide[] | undefined,
    defaultLayers: (input.defaultLayers ?? null) as SigningDefaultLayers | null,
    isDefault: Boolean(input.isDefault),
    sourceApp: 'formdesk',
  })
  return mapCoreSigningAssetToFormDeskPreset(asset, user, { imageMode: 'url' })
}

export async function updateCoreFormDeskSigningPreset(
  corePool: CoreQueryable,
  id: string,
  input: SigningPresetInput,
  user: UserRecord,
  authUserId?: string | null,
): Promise<SigningPresetRecord | null> {
  let existing: FolioSigningAsset | null = null
  try {
    existing = await getFolioSigningAssetById(corePool, id)
  } catch {
    return null
  }
  if (!existing) return null
  const canManageAll = user.modulePermissions
    ? user.modulePermissions.effectivePermissionKeys.includes('formdesk.signingAssets.manageAll')
    : user.role === 'admin'
  if (existing.kind === 'signature' && !canManageAll && existing.ownerAuthUserId !== ownerKeyForUser(user, authUserId)) {
    throw new HttpError(403, '只能修改自己的签名')
  }

  let target = existing
  if (input.imageData && input.imageData.startsWith('data:image/') && input.imageData !== existing.imageData) {
    const replaced = await replaceFolioSigningAssetImage(corePool, id, {
      imageData: input.imageData,
      sourceApp: 'formdesk',
    })
    if (replaced) target = replaced
  }

  const updated = await updateFolioSigningAsset(corePool, target.id, {
    name: input.name,
    stampType: existing.kind === 'stamp' ? (input.stampType as SigningStampType | undefined) : undefined,
    entityId: existing.kind === 'stamp' ? (input.serviceCompanyId ?? target.entityId) : '',
    documentSides: input.documentSides as SigningDocumentSide[] | undefined,
    defaultLayers: input.defaultLayers !== undefined ? (input.defaultLayers as SigningDefaultLayers | null) : undefined,
    isDefault: input.isDefault,
  })
  return updated ? mapCoreSigningAssetToFormDeskPreset(updated, user, { imageMode: 'url' }) : null
}

export async function deleteCoreFormDeskSigningPreset(
  corePool: CoreQueryable,
  id: string,
  user: UserRecord,
  authUserId?: string | null,
): Promise<boolean> {
  let existing: FolioSigningAsset | null = null
  try {
    existing = await getFolioSigningAssetById(corePool, id)
  } catch {
    return false
  }
  if (!existing) return false
  const canManageAll = user.modulePermissions
    ? user.modulePermissions.effectivePermissionKeys.includes('formdesk.signingAssets.manageAll')
    : user.role === 'admin'
  if (existing.kind === 'signature' && !canManageAll && existing.ownerAuthUserId !== ownerKeyForUser(user, authUserId)) {
    throw new HttpError(403, '只能删除自己的签名')
  }
  await deleteFolioSigningAsset(corePool, id)
  return true
}
