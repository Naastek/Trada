import type { FeishuImportFailure, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import type { BootstrapPayload } from './api/client'

export type SealPermissionKey =
  | 'page.workbench'
  | 'page.drafts'
  | 'page.archive'
  | 'page.assets'
  | 'page.feishu.manage'
  | 'case.read'
  | 'case.create'
  | 'case.update'
  | 'case.delete_draft'
  | 'case.layers.manage'
  | 'case.finalize'
  | 'case.download_pdf'
  | 'asset.read'
  | 'asset.stamp.manage'
  | 'asset.folder.manage'
  | 'asset.signature.manage'


export interface LocalDraftFiles {
  approvalProofFile: File | null
  approvalProofFileName: string
  approvalProofPreviewUrl: string
  approvalProofRemoved: boolean
  sourceFile: File | null
  sourceFileName: string
  sourcePreviewUrl: string
  sourceRemoved: boolean
}

export function formatFeishuFailureIdentity(failure: FeishuImportFailure) {
  const identities: string[] = []
  if (failure.tradaUsername) identities.push(`Trada：${failure.tradaUsername}`)
  if (failure.feishuUserName) {
    identities.push(`飞书：${failure.feishuUserName}`)
  } else if (failure.applicantFeishuUserId) {
    identities.push(`飞书 ID：${failure.applicantFeishuUserId}`)
  }
  return identities.join('；') || '未识别飞书用户'
}


function canCreateObjectUrl() {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
}

export function createObjectUrl(blob: Blob) {
  return canCreateObjectUrl() ? URL.createObjectURL(blob) : ''
}

export function revokeObjectUrl(url: string) {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

export function revokeLocalDraftFileUrls(files: LocalDraftFiles) {
  revokeObjectUrl(files.approvalProofPreviewUrl)
  revokeObjectUrl(files.sourcePreviewUrl)
}

export function todayText() {
  const date = new Date()
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
}

export function imageFileFromClipboardData(clipboardData: DataTransfer | null) {
  const items = Array.from(clipboardData?.items ?? [])
  const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))

  return imageItem?.getAsFile() ?? undefined
}

function assetVersionTime(asset: SealAssetVersion) {
  return new Date(asset.createdAt).getTime() || 0
}

export function approvedTaskStampAssets(record: SealCaseRecord, assets: SealAssetVersion[]) {
  if (!record.companyFolderId?.trim()) return []
  const allowed = new Set(record.allowedStampAssetIds ?? [])
  const latest = new Map<string, SealAssetVersion>()
  for (const asset of assets) {
    const current = latest.get(asset.assetId)
    if (!current || assetVersionTime(asset) > assetVersionTime(current)) latest.set(asset.assetId, asset)
  }
  return Array.from(latest.values()).filter((asset) => asset.enabled && asset.kind === 'stamp'
    && allowed.has(asset.assetId) && asset.folderId === record.companyFolderId)
}

export function taskStampRequirementsNeedReview(record: SealCaseRecord) {
  return record.source === 'feishu' && (record.stampRequirementStatus === 'needs_review'
    || (!record.stampRequirementStatus && new Set(record.allowedStampAssetIds ?? []).size > 1))
}

export function missingRequiredStampAssetIds(record: SealCaseRecord, layers: SealLayer[], assets: SealAssetVersion[]) {
  if (record.source !== 'feishu' || taskStampRequirementsNeedReview(record)) return []
  const approved = new Map(approvedTaskStampAssets(record, assets).map((asset) => [asset.id, asset.assetId]))
  const covered = new Set(layers.filter((layer) => layer.type === 'stamp'
    && layer.assetVersionId && approved.get(layer.assetVersionId) === layer.assetId).map((layer) => layer.assetId))
  return [...new Set(record.requiredStampAssetIds ?? [])].filter((id) => !covered.has(id))
}

export function latestAssetRecords(assets: SealAssetVersion[]) {
  const byAssetId = new Map<string, SealAssetVersion>()

  for (const asset of assets) {
    const current = byAssetId.get(asset.assetId)
    if (
      !current ||
      (asset.enabled && !current.enabled) ||
      (asset.enabled === current.enabled && assetVersionTime(asset) > assetVersionTime(current))
    ) {
      byAssetId.set(asset.assetId, asset)
    }
  }

  return Array.from(byAssetId.values()).sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'stamp' ? -1 : 1
    if (left.enabled !== right.enabled) return left.enabled ? -1 : 1

    return left.name.localeCompare(right.name, 'zh-Hans-CN')
  })
}

export const ARCHIVED_REEDIT_LIMIT = 3

export function recentEditableArchivedCaseIds(
  cases: SealCaseRecord[],
  authUserId: string,
  limit = ARCHIVED_REEDIT_LIMIT,
): Set<string> {
  if (!authUserId) return new Set()
  const eligible = cases
    .filter((record) =>
      record.status === 'archived'
      && record.operatorAuthUserId === authUserId
      && Boolean(record.sourceFileName)
      && Boolean(record.archivedPdfPath),
    )
    .sort((left, right) => {
      const timeCompare = (right.archivedAt || '').localeCompare(left.archivedAt || '')
      if (timeCompare !== 0) return timeCompare
      return right.id.localeCompare(left.id)
    })
    .slice(0, limit)

  return new Set(eligible.map((record) => record.id))
}

const SEAL_ROLE_PERMISSION_FALLBACKS: Record<NonNullable<BootstrapPayload['currentUser']['role']>, SealPermissionKey[]> = {
  admin: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage', 'case.read', 'case.create', 'case.update', 'case.delete_draft', 'case.layers.manage', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.stamp.manage', 'asset.folder.manage', 'asset.signature.manage'],
  operator: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'case.read', 'case.create', 'case.update', 'case.delete_draft', 'case.layers.manage', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.signature.manage'],
}

export function hasSealPermission(currentUser: BootstrapPayload['currentUser'], permissionKey: SealPermissionKey) {
  const effectivePermissionKeys = currentUser.effectivePermissionKeys
  if (Array.isArray(effectivePermissionKeys)) {
    return effectivePermissionKeys.includes(permissionKey)
  }

  return currentUser.role ? SEAL_ROLE_PERMISSION_FALLBACKS[currentUser.role]?.includes(permissionKey) ?? false : false
}

export function canManageAsset(asset: SealAssetVersion, currentUser: BootstrapPayload['currentUser']) {
  if (asset.kind === 'stamp') return hasSealPermission(currentUser, 'asset.stamp.manage')

  return asset.ownerAuthUserId === currentUser.authUserId && hasSealPermission(currentUser, 'asset.signature.manage')
}

export function permissionSummary(currentUser: BootstrapPayload['currentUser']) {
  return currentUser.isPlatformAdmin ? '系统管理员' : '普通用户'
}

export function requiresPassAuthLogin(message: string) {
  return message.includes('请先登录 PassAuth') || message.includes('登录已过期')
}

