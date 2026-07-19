import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import type {
  FeishuAdminConnection,
  FeishuApprovalFieldMapping,
  FeishuCompanyOptionMapping,
  FeishuIdentityLink,
  FeishuStampOptionMapping,
  SealAssetFolder,
  SealAssetVersion,
  SealCaseRecord,
  SealLayer,
  SealProfileSummary,
} from '../../shared/types'
import { sealDesignApprovalProofUrl, sealDesignAssetImageUrl, sealDesignPdfUrl } from '../designMode'

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.seal)

export const SESSION_EXPIRED_EVENT = 'seal:session-expired'

interface RequestError extends Error {
  status?: number
}

function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

function requestErrorStatus(error: unknown): number | null {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : null
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function apiUrl(path: string): string {
  if (path.startsWith(apiBasePath)) {
    return path
  }

  if (path.startsWith('/seal/api')) {
    return `${apiBasePath}${path.slice('/seal/api'.length)}`
  }

  return path.startsWith('/api') ? `${apiBasePath}${path.slice('/api'.length)}` : path
}

function notifySessionExpired(path: string) {
  if (path.includes('/auth/logout')) {
    return
  }

  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

async function parseJsonResponse<T>(response: Response, path: string): Promise<T> {
  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired(path)
    }

    let message = '请求失败'
    try {
      const body = (await response.json()) as { message?: string }
      message = body.message ?? message
    } catch {
      // Keep fallback message.
    }
    throw createRequestError(message, response.status)
  }

  return (await response.json()) as T
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  return parseJsonResponse<T>(
    await fetch(apiUrl(path), {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...init?.headers,
      },
    }),
    path,
  )
}

export interface BootstrapPayload {
  assetFolders: SealAssetFolder[]
  assets: SealAssetVersion[]
  cases: SealCaseRecord[]
  currentUser: {
    authUserId: string
    username: string
    displayName: string
    role?: 'admin' | 'operator' | 'viewer'
    effectivePermissionKeys?: string[]
    isPlatformAdmin?: boolean
    roleLabel?: string
  }
  feishuConnections?: Array<{ id: string; name: string }>
  feishuIdentityLinks?: FeishuIdentityLink[]
  manualCaseCreationEnabled?: boolean
}

export function fetchFeishuBindUrl(connectionId: string) {
  return requestJson<{ authorizeUrl: string }>(`/api/feishu/connections/${encodeURIComponent(connectionId)}/bind`)
}

export interface FeishuAdminConfiguration {
  connections: FeishuAdminConnection[]
  connectionDraft: FeishuConnectionDraft | null
  identityLinks: FeishuIdentityLink[]
  profiles: SealProfileSummary[]
}

export interface FeishuConnectionDraft {
  id: string
  name: string
  appId: string
  appSecretConfigured: boolean
  verificationTokenConfigured: boolean
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
  updatedAt: string
}

export function fetchFeishuAdminConfiguration() {
  return requestJson<FeishuAdminConfiguration>('/api/feishu/admin/configuration')
}

export function saveFeishuConnection(connectionId: string, input: {
  expectedUpdatedAt: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
}) {
  return requestJson<{ connection: FeishuAdminConnection }>(`/api/feishu/admin/connections/${encodeURIComponent(connectionId)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function saveFeishuConnectionDraft(input: {
  id: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
}) {
  return requestJson<{ draft: FeishuConnectionDraft }>('/api/feishu/admin/connection-draft', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function saveFeishuConnectionMapping(connectionId: string, input: {
  expectedUpdatedAt: string
  fields: FeishuApprovalFieldMapping
  companyOptions: Record<string, FeishuCompanyOptionMapping>
  stampMappings: Record<string, Record<string, FeishuStampOptionMapping>>
}) {
  return requestJson<{ connection: FeishuAdminConnection }>(`/api/feishu/admin/connections/${encodeURIComponent(connectionId)}/mapping`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function saveFeishuIdentityLink(input: {
  connectionId: string
  feishuUserId: string
  feishuUserName: string
  authUserId: string
}) {
  return requestJson<{ link: FeishuIdentityLink }>('/api/feishu/identity-links', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function deleteFeishuIdentityLink(id: string) {
  return requestJson<{ deletedLinkId: string }>(`/api/feishu/identity-links/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fetchBootstrap(signal?: AbortSignal) {
  return requestJson<BootstrapPayload>('/api/bootstrap', { signal })
}

export async function revokePassAuthSession(): Promise<void> {
  const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  })

  if (!response.ok) {
    let message = 'PassAuth 退出失败'
    try {
      const body = (await response.json()) as { message?: string }
      message = body.message ?? message
    } catch {
      // Keep fallback message.
    }
    throw createRequestError(message, response.status)
  }
}

export async function refreshPassAuthSession(signal?: AbortSignal): Promise<void> {
  try {
    const payload = await requestJson<{ account?: unknown }>(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { signal })

    if (!payload.account || typeof payload.account !== 'object') {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }
  } catch (error) {
    const status = requestErrorStatus(error)

    if (status === 401 || isAbortError(error)) {
      return
    }

    console.warn(status
      ? `PassAuth session refresh failed with status ${status}; will retry.`
      : 'PassAuth session refresh failed; will retry.')
  }
}

export function createAssetFolder(input: { name: string }) {
  return requestJson<{ folder: SealAssetFolder }>('/api/asset-folders', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateAssetFolder(folderId: string, input: { name: string }) {
  return requestJson<{ folder: SealAssetFolder }>(`/api/asset-folders/${encodeURIComponent(folderId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function createCase(input: { title: string; sealReason: string; oaExternalRef?: string }) {
  return requestJson<{ case: SealCaseRecord }>('/api/cases', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateCaseInfo(caseId: string, input: { title: string; sealReason: string; oaExternalRef?: string }) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${encodeURIComponent(caseId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function deleteCase(caseId: string) {
  return requestJson<{ deletedCaseId: string }>(`/api/cases/${encodeURIComponent(caseId)}`, {
    method: 'DELETE',
  })
}

export async function previewContractPdf(file: File) {
  const formData = new FormData()
  formData.append('file', file)

  const response = await fetch(apiUrl('/api/pdf-preview'), {
    method: 'POST',
    body: formData,
    headers: { Accept: 'application/pdf, application/json' },
  })
  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired('/api/pdf-preview')
    }

    let message = 'PDF 预览生成失败'
    try {
      const body = (await response.json()) as { message?: string }
      message = body.message ?? message
    } catch {
      // Keep fallback message.
    }
    throw new Error(message)
  }

  return response.blob()
}

export function uploadCaseFile(caseId: string, endpoint: 'approval-proof' | 'source-file', file: File) {
  const formData = new FormData()
  formData.append('file', file)

  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/${endpoint}`, {
    method: 'POST',
    body: formData,
  })
}

export function deleteCaseFile(caseId: string, endpoint: 'approval-proof' | 'source-file') {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/${endpoint}`, {
    method: 'DELETE',
  })
}

export function saveLayers(caseId: string, layers: SealLayer[]) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/layers`, {
    method: 'PUT',
    body: JSON.stringify({ layers }),
  })
}

export function finalizeCase(caseId: string) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/finalize`, {
    method: 'POST',
  })
}

export function uploadAsset(input: { defaultRotation?: number; file: File; folderId?: string; kind: 'stamp' | 'signature'; name: string }) {
  const formData = new FormData()
  formData.append('file', input.file)
  formData.append('kind', input.kind)
  formData.append('name', input.name)
  formData.append('folderId', input.folderId ?? '')
  if (input.defaultRotation !== undefined) formData.append('defaultRotation', String(input.defaultRotation))

  return requestJson<{ asset: SealAssetVersion }>('/api/assets', {
    method: 'POST',
    body: formData,
  })
}

export function replaceAssetImage(assetId: string, file: File) {
  const formData = new FormData()
  formData.append('file', file)

  return requestJson<{ asset: SealAssetVersion }>(`/api/assets/${encodeURIComponent(assetId)}/replacement`, {
    method: 'POST',
    body: formData,
  })
}

export function updateAsset(assetId: string, input: { enabled?: boolean; folderId?: string; name?: string }) {
  return requestJson<{ asset: SealAssetVersion }>(`/api/assets/${encodeURIComponent(assetId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export interface AssetImageCropInput {
  xRatio: number
  yRatio: number
  widthRatio: number
  heightRatio: number
}

export function updateAssetImageSettings(assetId: string, input: { crop?: AssetImageCropInput; defaultRotation: number }) {
  return requestJson<{ asset: SealAssetVersion }>(`/api/assets/${encodeURIComponent(assetId)}/image-settings`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function restoreAssetImageCrop(assetId: string) {
  return requestJson<{ asset: SealAssetVersion }>(`/api/assets/${encodeURIComponent(assetId)}/image-settings/restore-crop`, {
    method: 'POST',
  })
}

export function deleteAsset(assetId: string) {
  return requestJson<{ deletedAssetId: string; deletedVersionIds: string[] }>(`/api/assets/${encodeURIComponent(assetId)}`, {
    method: 'DELETE',
  })
}

export function casePdfUrl(caseId: string, version: string) {
  const designUrl = sealDesignPdfUrl(caseId)
  if (designUrl) return designUrl

  return apiUrl(`/api/cases/${encodeURIComponent(caseId)}/pdf?v=${encodeURIComponent(version)}`)
}

export function caseApprovalProofUrl(caseId: string, version: string) {
  const designUrl = sealDesignApprovalProofUrl(caseId)
  if (designUrl) return designUrl

  return apiUrl(`/api/cases/${encodeURIComponent(caseId)}/approval-proof?v=${encodeURIComponent(version)}`)
}

export function sealedPdfUrl(caseId: string) {
  const designUrl = sealDesignPdfUrl(caseId)
  if (designUrl) return designUrl

  return apiUrl(`/api/cases/${encodeURIComponent(caseId)}/sealed-pdf`)
}

export function assetImageUrl(assetId: string) {
  const designUrl = sealDesignAssetImageUrl(assetId)
  if (designUrl) return designUrl

  return apiUrl(`/api/assets/${encodeURIComponent(assetId)}/image`)
}
