import { hasValidInternalPlatformToken,INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import express from 'express'
import multer from 'multer'
import { extname } from 'node:path'
import type {
SealAssetVersion,
SealCaseRecord,
SealLayer
} from '../shared/types.js'
import { requireActor,type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import { assertSealLayerGeometry } from './pdfPageGeometry.js'
import { type SealPermissionKey } from './permissions.js'
import { type PermissionAuditActor,type Repository } from './repository.js'

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
})

export const PENDING_CASE_TITLE = '未填写用印标题'

export const PENDING_CASE_REASON = '未填写用印事由'

export const SEAL_BUSINESS_PERMISSIONS_NOTE = 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。'

export function hasPendingCaseInfo(record: SealCaseRecord) {
  return record.title.trim() === PENDING_CASE_TITLE && record.sealReason.trim() === PENDING_CASE_REASON
}

export function normalizedUploadFileName(value: string) {
  const trimmed = value.trim()
  if (!trimmed) {
    return 'file'
  }

  const decoded = Buffer.from(trimmed, 'latin1').toString('utf8')

  return decoded.includes('\uFFFD') ? trimmed : decoded
}

export function fileFromRequest(request: express.Request) {
  const file = request.file
  if (!file) {
    throw new HttpError(400, '请上传文件')
  }

  return {
    buffer: file.buffer,
    originalName: normalizedUploadFileName(file.originalname),
    mimeType: file.mimetype,
  }
}

export function imageContentType(fileName: string) {
  const extension = extname(fileName).toLowerCase()
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
  if (extension === '.webp') return 'image/webp'
  if (extension === '.gif') return 'image/gif'

  return 'image/png'
}

export function archivedPdfFileName(record: SealCaseRecord) {
  const baseName = record.sourceFileName.replace(/\.[^.]+$/, '').trim() || record.title.trim() || record.id
  return `${baseName}-已盖章.pdf`
}

export function layersFromPayload(payload: unknown): SealLayer[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, '图层数据无效')
  }

  const value = (payload as { layers?: unknown }).layers
  if (!Array.isArray(value)) {
    throw new HttpError(400, '图层数据无效')
  }

  return value.map((layer) => {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) {
      throw new HttpError(400, '图层数据无效')
    }

    const item = layer as Partial<SealLayer>
    const type = item.type
    if (type !== 'stamp' && type !== 'signature' && type !== 'date') {
      throw new HttpError(400, '图层类型无效')
    }

    const normalized: SealLayer = {
      id: String(item.id ?? ''),
      type,
      placement: item.placement,
      groupId: item.groupId,
      pageIndex: Number(item.pageIndex ?? 0),
      assetId: item.assetId,
      assetVersionId: item.assetVersionId,
      assetName: item.assetName,
      text: item.text,
      xRatio: Number(item.xRatio ?? 0),
      yRatio: Number(item.yRatio ?? 0),
      widthRatio: Number(item.widthRatio ?? 0.1),
      heightRatio: Number(item.heightRatio ?? 0.1),
      rotation: Number(item.rotation ?? 0),
      clip: item.clip,
    }
    assertSealLayerGeometry(normalized)
    return normalized
  })
}

export function requireInternalToken(request: express.Request, token: string) {
  const provided = request.get(INTERNAL_PLATFORM_TOKEN_HEADER) ?? ''

  if (!hasValidInternalPlatformToken(provided, token)) {
    throw new HttpError(401, '内部接口认证失败')
  }
}

export function stringParam(request: express.Request, key: string): string {
  const value = request.params[key]
  return Array.isArray(value) ? value[0] ?? '' : value ?? ''
}

export function expectedLayersRevisionFromPayload(payload: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new HttpError(400, '图层版本无效')
  const value = (payload as { expectedLayersRevision?: unknown }).expectedLayersRevision
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new HttpError(400, '图层版本无效')
  return value
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function permissionAuditActor(payload: Record<string, unknown>): PermissionAuditActor {
  const authUserId = trimmedString(payload.actorAuthUserId)
  if (!authUserId) {
    throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
  }

  const username = trimmedString(payload.actorUsername)
  const displayName = trimmedString(payload.actorDisplayName)

  return {
    authUserId,
    ...(username ? { username } : {}),
    ...(displayName ? { displayName } : {}),
  }
}

export function profileStatusFromPayload(value: unknown): 'active' | 'inactive' {
  if (value !== 'active' && value !== 'inactive') {
    throw new HttpError(400, 'Seal profile 状态必须是 active 或 inactive')
  }

  return value
}

export function actorWithPermission(request: express.Request, repository: Repository, key: SealPermissionKey) {
  const actor = requireActor(request as AuthenticatedRequest)
  repository.requirePermission(actor, key)

  return actor
}

export function actorWithAnyPermission(request: express.Request, repository: Repository, keys: SealPermissionKey[]) {
  const actor = requireActor(request as AuthenticatedRequest)
  repository.requireAnyPermission(actor, keys)

  return actor
}

export function actorWithAdminRole(request: express.Request, repository: Repository) {
  const actor = requireActor(request as AuthenticatedRequest)
  if (actor.isPlatformAdmin !== true && repository.getProfileByAuthUserId(actor.authUserId)?.role !== 'admin') {
    throw new HttpError(403, '仅 Seal 管理员可操作此功能')
  }

  return actor
}

export function targetIsPlatformAdmin(request: express.Request) {
  return request.query.targetIsPlatformAdmin === 'true'
}

export function assetImageEtag(asset: SealAssetVersion) {
  return `"seal-asset-${asset.id}-${asset.imageHash}"`
}

export function requestHasMatchingEtag(request: express.Request, etag: string) {
  const ifNoneMatch = request.get('if-none-match')
  if (!ifNoneMatch) {
    return false
  }

  return ifNoneMatch
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === '*' || value === etag)
}

export function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

export function frameworkRequestError(error: unknown): { status: 400 | 413; message: string } | null {
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE'
      ? { status: 413, message: '上传文件过大' }
      : { status: 400, message: '上传内容无效' }
  }
  if (typeof error !== 'object' || error === null || !('type' in error)) return null
  const type = error.type
  if (type === 'entity.parse.failed') return { status: 400, message: '请求内容格式无效' }
  if (type === 'entity.too.large') return { status: 413, message: '请求内容过大' }
  return null
}
