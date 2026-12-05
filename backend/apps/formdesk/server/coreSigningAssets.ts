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
} from '@trada/core-db/signing-assets'
import { folioEntityName } from '@trada/core-db/folio-read'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type { SigningPresetInput, SigningPresetRecord, UserRecord } from '../shared/types.js'
import type { CoreFolioRecord, CoreQueryable } from './coreFolioReader.js'
import { HttpError } from './httpError.js'

function normalizeEntityNameForStampMatch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .replace(/[（）()]/g, '')
    .replace(/\s+/g, '')
    .trim()
}

export function buildCoreEntityNameMap(records: CoreFolioRecord[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const record of records) {
    if (record.kind !== 'entities') continue
    const name = folioEntityName(record.fields)
    if (name) map.set(record.id, name)
  }
  return map
}

/**
 * Filters stamp presets to service companies visible to the current user.
 * When a visible service company has no directly bound stamp because Folio holds a duplicate
 * entity record with the exact same legal name, remaps the sibling entity's shipping stamp
 * onto the visible service company ID without exposing stamps for invisible companies.
 */
export function alignSigningPresetsToVisibleServiceCompanies(
  presets: SigningPresetRecord[],
  visibleServiceCompanies: Array<{ id: string; name: string }>,
  entityNamesById?: Map<string, string>,
): SigningPresetRecord[] {
  const visibleIds = new Set(visibleServiceCompanies.map((company) => company.id))
  const directStampCompanyIds = new Set(
    presets
      .filter((preset) => preset.kind === 'stamp' && Boolean(preset.serviceCompanyId) && visibleIds.has(preset.serviceCompanyId!))
      .map((preset) => preset.serviceCompanyId!),
  )
  const visibleWithoutDirectStampByName = new Map<string, string[]>()
  for (const company of visibleServiceCompanies) {
    if (directStampCompanyIds.has(company.id)) continue
    const normalized = normalizeEntityNameForStampMatch(company.name)
    if (!normalized) continue
    const list = visibleWithoutDirectStampByName.get(normalized) ?? []
    list.push(company.id)
    visibleWithoutDirectStampByName.set(normalized, list)
  }

  return presets.flatMap((preset) => {
    if (preset.kind !== 'stamp') return [preset]
    const companyId = preset.serviceCompanyId?.trim() ?? ''
    if (!companyId) return [preset]
    if (visibleIds.has(companyId)) return [preset]

    if (!entityNamesById) return []
    const siblingName = normalizeEntityNameForStampMatch(entityNamesById.get(companyId))
    if (!siblingName) return []
    const targetIds = visibleWithoutDirectStampByName.get(siblingName)
    if (!targetIds || targetIds.length === 0) return []

    return targetIds.map((targetId) => ({
      ...preset,
      serviceCompanyId: targetId,
    }))
  })
}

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
    visibleServiceCompanies?: Array<{ id: string; name: string }>
    entityNamesById?: Map<string, string>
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
  const visibleIdsFilter = options.visibleServiceCompanies ? undefined : options.visibleServiceCompanyIds
  const mapped = coreAssets
    .filter((asset) => isCoreAssetEligibleForFormDesk(asset, visibleIdsFilter))
    .map((asset) => mapCoreSigningAssetToFormDeskPreset(asset, user, { imageMode }))

  if (options.visibleServiceCompanies) {
    return alignSigningPresetsToVisibleServiceCompanies(
      mapped,
      options.visibleServiceCompanies,
      options.entityNamesById,
    )
  }

  return mapped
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
