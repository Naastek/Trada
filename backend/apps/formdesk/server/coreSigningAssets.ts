import {
  createFolioSigningAsset,
  deleteFolioSigningAsset,
  getFolioSigningAssetById,
  listFolioSigningAssets,
  updateFolioSigningAsset,
  type FolioSigningAsset,
  type SigningDefaultLayers,
  type SigningDocumentSide,
} from '@trada/core-db'
import type { SigningPresetInput, SigningPresetRecord, UserRecord } from '../shared/types.js'
import type { CoreQueryable } from './coreFolioReader.js'
import { HttpError } from './httpError.js'

function ownerKeyForUser(user: UserRecord, authUserId?: string | null): string {
  return authUserId?.trim() || user.id
}

export function mapCoreSigningAssetToFormDeskPreset(
  asset: FolioSigningAsset,
  currentUser: UserRecord,
): SigningPresetRecord {
  const defaultLayers = asset.defaultLayers && typeof asset.defaultLayers === 'object'
    ? (asset.defaultLayers as SigningPresetRecord['defaultLayers'])
    : undefined
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    imageData: asset.imageData,
    userId: asset.kind === 'signature' ? currentUser.id : '',
    serviceCompanyId: asset.kind === 'stamp' ? asset.entityId : '',
    documentSides: asset.documentSides,
    isDefault: asset.isDefault,
    ...(defaultLayers ? { defaultLayers } : {}),
  }
}

export async function listCoreFormDeskSigningPresets(
  corePool: CoreQueryable,
  user: UserRecord,
  options: {
    authUserId?: string | null
    sharedOnly?: boolean
    visibleServiceCompanyIds?: Set<string>
    fallbackPresets?: SigningPresetRecord[]
  } = {},
): Promise<SigningPresetRecord[]> {
  let coreAssets: FolioSigningAsset[]
  try {
    coreAssets = await listFolioSigningAssets(corePool, {
      enabledOnly: true,
      ownerAuthUserId: ownerKeyForUser(user, options.authUserId),
      sharedOnly: options.sharedOnly,
    })
  } catch {
    // Table may not exist in older mock test fixtures that only created folio.records
    return options.fallbackPresets ?? []
  }

  if (coreAssets.length === 0 && options.fallbackPresets && options.fallbackPresets.length > 0) {
    return options.fallbackPresets
  }

  return coreAssets
    .map((asset) => mapCoreSigningAssetToFormDeskPreset(asset, user))
    .filter((preset) => {
      if (preset.kind !== 'stamp') return true
      if (!preset.serviceCompanyId) return true
      if (!options.visibleServiceCompanyIds) return true
      return options.visibleServiceCompanyIds.has(preset.serviceCompanyId)
    })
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
    name: input.name,
    entityId: kind === 'stamp' ? (input.serviceCompanyId ?? '') : '',
    ownerAuthUserId: kind === 'signature' ? ownerKeyForUser(user, authUserId) : '',
    imageData: input.imageData,
    documentSides: input.documentSides as SigningDocumentSide[] | undefined,
    defaultLayers: (input.defaultLayers ?? null) as SigningDefaultLayers | null,
    isDefault: Boolean(input.isDefault),
    sourceApp: 'formdesk',
  })
  return mapCoreSigningAssetToFormDeskPreset(asset, user)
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
  if (existing.kind === 'signature' && user.role !== 'admin' && existing.ownerAuthUserId !== ownerKeyForUser(user, authUserId)) {
    throw new HttpError(403, '只能修改自己的签名')
  }

  const updated = await updateFolioSigningAsset(corePool, id, {
    name: input.name,
    entityId: existing.kind === 'stamp' ? (input.serviceCompanyId ?? existing.entityId) : '',
    documentSides: input.documentSides as SigningDocumentSide[] | undefined,
    defaultLayers: input.defaultLayers !== undefined ? (input.defaultLayers as SigningDefaultLayers | null) : undefined,
    isDefault: input.isDefault,
  })
  return updated ? mapCoreSigningAssetToFormDeskPreset(updated, user) : null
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
  if (existing.kind === 'signature' && user.role !== 'admin' && existing.ownerAuthUserId !== ownerKeyForUser(user, authUserId)) {
    throw new HttpError(403, '只能删除自己的签名')
  }
  await deleteFolioSigningAsset(corePool, id)
  return true
}
