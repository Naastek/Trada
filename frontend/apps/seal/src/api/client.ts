import {
  createBrowserTransport,
  isReadOnlyPreviewActive,
  previewReadUrl,
  requestErrorMessage as browserRequestErrorMessage,
} from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../../integrations/passAuthSession'
import {
  clearSealSessionCache,
  readCachedSealBootstrapEntry,
  writeCachedSealBootstrap,
} from '../sessionDataCache'
import { readShellSessionSnapshot } from '../shellSessionSnapshot'
import type {
  FeishuAdminConnection,
  FeishuBindingStatus,
  FeishuApprovalOptionControl,
  FeishuBatchFinalizeResponse,
  FeishuBatchWorkbench,
  FeishuApprovalFieldMapping,
  FeishuCompanyOptionMapping,
  FeishuIdentityLink,
  FeishuImportFailure,
  FeishuStampOptionMapping,
  SealAssetFolder,
  SealAssetVersion,
  SealCaseRecord,
  SealLayer,
  SealProfileSummary,
  SealUserSummary,
} from '../../shared/types'
import { sealDesignApprovalProofUrl, sealDesignAssetImageUrl, sealDesignPdfUrl } from '../designModeUrls'

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.seal)

export const SESSION_EXPIRED_EVENT = 'seal:session-expired'

interface RequestError extends Error {
  status?: number
}

function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

export const requestErrorMessage = browserRequestErrorMessage

function isLegacySealApiPath(path: string) {
  return /^\/seal\/api(?:[/?#]|$)/.test(path)
}

function isLogoutPath(path: string) {
  const queryOrHashIndex = path.search(/[?#]/)
  const pathname = queryOrHashIndex === -1 ? path : path.slice(0, queryOrHashIndex)
  return pathname === '/auth/logout' || pathname.endsWith('/auth/logout')
}

function apiUrl(path: string): string {
  if (isLegacySealApiPath(path)) {
    return browserTransport.apiUrl(`/api${path.slice('/seal/api'.length)}`)
  }

  return browserTransport.apiUrl(path)
}

function notifySessionExpired(path: string) {
  if (isLogoutPath(path)) {
    return
  }

  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

const browserTransport = createBrowserTransport({
  apiBasePath,
  jsonContentType: 'always',
  onSessionExpired: () => notifySessionExpired('/api/session'),
})

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const normalizedPath = isLegacySealApiPath(path) ? `/api${path.slice('/seal/api'.length)}` : path
  return browserTransport.requestJson<T>(normalizedPath, init)
}

export interface BootstrapPayload {
  restrictedContent?: string[]
  assetFolders: SealAssetFolder[]
  assets: SealAssetVersion[]
  cases: SealCaseRecord[]
  sealUsers?: SealUserSummary[]
  currentUser: {
    authUserId: string
    username: string
    displayName: string
    role?: 'admin' | 'operator'
    effectivePermissionKeys?: string[]
    isPlatformAdmin?: boolean
    roleLabel?: string
  }
  feishuConnections?: Array<{ id: string; name: string }>
  feishuIdentityLinks?: FeishuIdentityLink[]
  feishuBindings?: FeishuBindingStatus[]
  feishuImportFailures?: FeishuImportFailure[]
  feishuImportFailuresIncomplete?: boolean
  manualCaseCreationEnabled?: boolean
}

export function fetchFeishuBindUrl(connectionId: string) {
  return requestJson<{ authorizeUrl: string }>(`/api/feishu/connections/${encodeURIComponent(connectionId)}/bind`)
}

export function skipFeishuBinding(connectionId: string) {
  return requestJson<{ binding: FeishuBindingStatus }>(`/api/feishu/connections/${encodeURIComponent(connectionId)}/skip-binding`, {
    method: 'POST',
  })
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

export function fetchFeishuApprovalOptions(connectionId: string) {
  return requestJson<{ controls: FeishuApprovalOptionControl[] }>(
    `/api/feishu/admin/connections/${encodeURIComponent(connectionId)}/approval-options`,
  )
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
  ignoredStampOptionIds?: string[]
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

export async function fetchBootstrap(signal?: AbortSignal): Promise<BootstrapPayload> {
  if (isReadOnlyPreviewActive()) {
    return requestJson<BootstrapPayload>('/api/bootstrap', { signal })
  }
  const authUserId = readShellSessionSnapshot()?.authUserId
  const cached = readCachedSealBootstrapEntry(authUserId)
  const response = await fetch(apiUrl('/api/bootstrap'), {
    credentials: 'include',
    signal,
    headers: {
      Accept: 'application/json',
      ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}),
    },
  })
  if (response.status === 304 && cached) {
    writeCachedSealBootstrap(cached.payload, cached.etag)
    return cached.payload
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      clearSealSessionCache()
      if (response.status === 401) notifySessionExpired('/api/bootstrap')
    }
    const body = (await response.json().catch(() => null)) as { message?: string; error?: string } | null
    throw createRequestError(body?.message ?? body?.error ?? '请求失败', response.status)
  }
  const payload = (await response.json()) as BootstrapPayload
  writeCachedSealBootstrap(payload, response.headers?.get('ETag') ?? null)
  return payload
}

export function fetchFeishuImportFailures(includeAcknowledged = false) {
  return requestJson<{ failures: FeishuImportFailure[] }>(`/api/feishu/import-failures${includeAcknowledged ? '?includeAcknowledged=true' : ''}`)
}

export function retryFeishuImportFailure(batchId: string, expectedUpdatedAt: string) {
  return requestJson<{ failureId: string; status: NonNullable<FeishuImportFailure['status']>; attempts: number; retryCount: number; updatedAt: string }>(
    `/api/feishu/import-failures/${encodeURIComponent(batchId)}/retry`,
    { method: 'POST', body: JSON.stringify({ expectedUpdatedAt }) },
  )
}

export function acknowledgeFeishuImportFailure(batchId: string) {
  return requestJson<{ acknowledgedFailureId: string }>(
    `/api/feishu/import-failures/${encodeURIComponent(batchId)}/acknowledge`,
    { method: 'POST' },
  )
}

export function revokePassAuthSession(): Promise<void> {
  return sharedRevokePassAuthSession({ createError: createRequestError })
}

export function refreshPassAuthSession(signal?: AbortSignal): Promise<void> {
  return sharedRefreshPassAuthSession({
    signal,
    onExpired: () => window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)),
  })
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

export function verifyCaseStampRequirements(caseId: string) {
  return requestJson<{ case: SealCaseRecord; cases: SealCaseRecord[] }>(`/api/cases/${encodeURIComponent(caseId)}/verify-stamp-requirements`, { method: 'POST' })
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

export function closeInboxCase(caseId: string, reason: string) {
  return requestJson<{ case: SealCaseRecord; cases: SealCaseRecord[] }>(`/api/cases/${encodeURIComponent(caseId)}/close`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })
}

export function dismissCompletedInboxCase(caseId: string) {
  return requestJson<{ case: SealCaseRecord; cases: SealCaseRecord[] }>(`/api/cases/${encodeURIComponent(caseId)}/dismiss`, {
    method: 'POST',
  })
}

export function transferInboxCase(caseId: string, authUserId: string) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${encodeURIComponent(caseId)}/assignee`, {
    method: 'PATCH',
    body: JSON.stringify({ authUserId }),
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

export function prepareCaseWorkspace(caseId: string) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${encodeURIComponent(caseId)}/workspace`, { method: 'POST' })
}

export function saveLayers(caseId: string, layers: SealLayer[], expectedLayersRevision: number) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/layers`, {
    method: 'PUT',
    body: JSON.stringify({ layers, expectedLayersRevision }),
  })
}

export function finalizeCase(caseId: string) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${caseId}/finalize`, {
    method: 'POST',
  })
}

export function reexportArchivedCase(caseId: string, layers: SealLayer[], expectedLayersRevision: number) {
  return requestJson<{ case: SealCaseRecord }>(`/api/cases/${encodeURIComponent(caseId)}/reexport`, {
    method: 'POST',
    body: JSON.stringify({ layers, expectedLayersRevision }),
  })
}

export function fetchFeishuBatch(batchId: string) {
  return requestJson<{ batch: FeishuBatchWorkbench }>(`/api/feishu/batches/${encodeURIComponent(batchId)}`)
}

export function completeFeishuBatchItem(batchId: string, caseId: string, expectedLayersRevision: number) {
  return requestJson<{ batch: FeishuBatchWorkbench }>(
    `/api/feishu/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(caseId)}/completion`,
    {
      method: 'PUT',
      body: JSON.stringify({ expectedLayersRevision }),
    },
  )
}

export function finalizeFeishuBatch(batchId: string) {
  return requestJson<FeishuBatchFinalizeResponse>(`/api/feishu/batches/${encodeURIComponent(batchId)}/finalize`, {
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

  return previewReadUrl(apiUrl(`/api/cases/${encodeURIComponent(caseId)}/pdf?v=${encodeURIComponent(version)}`))
}

export function caseApprovalProofUrl(caseId: string, version: string) {
  const designUrl = sealDesignApprovalProofUrl(caseId)
  if (designUrl) return designUrl

  return previewReadUrl(apiUrl(`/api/cases/${encodeURIComponent(caseId)}/approval-proof?v=${encodeURIComponent(version)}`))
}

export function sealedPdfUrl(caseId: string, version?: string) {
  const designUrl = sealDesignPdfUrl(caseId)
  if (designUrl) return designUrl

  const suffix = version ? `?v=${encodeURIComponent(version)}` : ''
  return previewReadUrl(apiUrl(`/api/cases/${encodeURIComponent(caseId)}/sealed-pdf${suffix}`))
}

export function assetImageUrl(assetId: string) {
  const designUrl = sealDesignAssetImageUrl(assetId)
  if (designUrl) return designUrl

  return previewReadUrl(apiUrl(`/api/assets/${encodeURIComponent(assetId)}/image`))
}
