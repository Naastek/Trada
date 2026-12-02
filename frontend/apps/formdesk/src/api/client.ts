import {
  createBrowserTransport,
  downloadBlob,
  isReadOnlyPreviewActive,
  parseContentDispositionFilename,
  requestErrorMessage as browserRequestErrorMessage,
  requestErrorStatus as browserRequestErrorStatus,
} from '@trada/shared/browserTransport'
import type { BootstrapPayload, DraftFormValues, FolioDocumentSnapshotReference, SignatureLayerState } from '../../shared/types'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../../integrations/passAuthSession'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import { previewRequest, previewUserId } from './userPreview'

export const SESSION_EXPIRED_EVENT = 'formdesk:session-expired'

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.formdesk)
const BOOTSTRAP_CACHE_STORAGE_KEY = 'formdesk:bootstrap-cache'
const LEGACY_BRIDGE_BOOTSTRAP_STORAGE_KEY = 'formdesk:bridge-bootstrap'
const MULTI_VEHICLE_DELIVERY_EXPORT_UNSUPPORTED_MESSAGE =
  '服务端版本过旧或不支持多车送货单导出，已中止导出，请联系管理员更新后重试'

type DocumentSide = 'pickup' | 'delivery'

interface BootstrapCacheRecord {
  etag: string
  currentUserId: string
  authUserId?: string | null
  payload: BootstrapPayload
}

interface RequestError extends Error {
  status?: number
}

function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

export const requestErrorStatus = browserRequestErrorStatus

export const requestErrorMessage = browserRequestErrorMessage

function notifySessionExpired(url: string) {
  const queryOrHashIndex = url.search(/[?#]/)
  const pathname = queryOrHashIndex === -1 ? url : url.slice(0, queryOrHashIndex)
  if (pathname === '/auth/logout' || pathname.endsWith('/auth/logout')) {
    return
  }

  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

const browserTransport = createBrowserTransport({
  apiBasePath,
  onSessionExpired: () => notifySessionExpired('/api/session'),
})

export function apiUrl(url: string): string {
  return browserTransport.apiUrl(url)
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const identity = previewUserId()
  const payload = await browserTransport.requestJson<T>(url, previewRequest(url, init))
  if (identity !== previewUserId()) throw new DOMException('用户视角已切换', 'AbortError')
  return payload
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

function isBootstrapPayload(value: unknown): value is BootstrapPayload {
  if (!value || typeof value !== 'object') {
    return false
  }

  const payload = value as Partial<BootstrapPayload>
  return Boolean(
    payload.currentUser &&
      payload.masterData &&
      Array.isArray(payload.signingPresets),
  )
}

const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'
let memoryCachedBootstrap: { record: BootstrapCacheRecord; savedAt: number } | null = null
let storageListenersBound = false

function readRevokedAtMs(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)
    if (!raw) return 0
    const ts = Number(raw.split(':')[0])
    return Number.isFinite(ts) ? ts : 0
  } catch {
    return 0
  }
}

export type FormDeskShellSessionSnapshot = {
  authUserId: string
  displayName: string
  isPlatformAdmin: boolean
}

export function readFormDeskShellSessionSnapshot(): FormDeskShellSessionSnapshot | null {
  if (typeof window === 'undefined' || isReadOnlyPreviewActive() || Boolean(previewUserId())) return null
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      version?: unknown
      authUserId?: unknown
      displayName?: unknown
      isPlatformAdmin?: unknown
      savedAt?: unknown
    } | null
    if (!parsed || parsed.version !== 1 || typeof parsed.authUserId !== 'string' || !parsed.authUserId.trim()) return null
    if (typeof parsed.savedAt === 'number' && (parsed.savedAt < readRevokedAtMs() || Date.now() - parsed.savedAt > 30 * 60 * 1000)) {
      return null
    }
    const displayName = typeof parsed.displayName === 'string' && parsed.displayName.trim() ? parsed.displayName.trim() : '当前账号'
    return {
      authUserId: parsed.authUserId,
      displayName,
      isPlatformAdmin: parsed.isPlatformAdmin === true,
    }
  } catch {
    return null
  }
}

function readActiveShellAuthUserId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(SHELL_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { version?: unknown; authUserId?: unknown; savedAt?: unknown } | null
    if (!parsed || parsed.version !== 1 || typeof parsed.authUserId !== 'string' || !parsed.authUserId.trim()) return null
    if (typeof parsed.savedAt === 'number' && parsed.savedAt < readRevokedAtMs()) return null
    return parsed.authUserId
  } catch {
    return null
  }
}

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearCachedBootstrap()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearCachedBootstrap()
    }
  })
}

function isPassAuthDebugInLocation(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URLSearchParams(window.location.search).has('passauthDebug')
  } catch {
    return false
  }
}

function isBootstrapCacheRecord(value: unknown): value is BootstrapCacheRecord & { savedAt?: number } {
  if (!value || typeof value !== 'object') {
    return false
  }

  const record = value as Partial<BootstrapCacheRecord & { savedAt?: number }>
  return Boolean(
    typeof record.etag === 'string' &&
      typeof record.currentUserId === 'string' &&
      isBootstrapPayload(record.payload) &&
      record.payload.currentUser.id === record.currentUserId &&
      !record.payload.permissionDebug,
  )
}

function matchesActiveShellUser(record: BootstrapCacheRecord, activeShellUserId: string | null): boolean {
  if (!activeShellUserId) return true
  const cachedAuthUserId = record.authUserId ?? record.payload.authUserId ?? null
  if (cachedAuthUserId) return cachedAuthUserId === activeShellUserId
  return record.currentUserId === activeShellUserId
}

function readCachedBootstrap(): BootstrapCacheRecord | null {
  if (previewUserId() || isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) {
    return null
  }
  bindStorageInvalidationListeners()
  const revokedAt = readRevokedAtMs()
  const activeShellUserId = readActiveShellAuthUserId()
  if (
    memoryCachedBootstrap &&
    memoryCachedBootstrap.savedAt >= revokedAt &&
    matchesActiveShellUser(memoryCachedBootstrap.record, activeShellUserId)
  ) {
    return memoryCachedBootstrap.record
  }
  memoryCachedBootstrap = null
  try {
    const raw = window.localStorage.getItem(BOOTSTRAP_CACHE_STORAGE_KEY)

    if (!raw) {
      return null
    }

    const parsed = JSON.parse(raw) as unknown
    if (!isBootstrapCacheRecord(parsed)) return null
    const savedAt = typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : Date.now()
    const record: BootstrapCacheRecord = {
      etag: parsed.etag,
      currentUserId: parsed.currentUserId,
      authUserId: typeof parsed.authUserId === 'string' ? parsed.authUserId : parsed.payload.authUserId ?? null,
      payload: parsed.payload,
    }
    if (savedAt < revokedAt || !matchesActiveShellUser(record, activeShellUserId)) {
      window.localStorage.removeItem(BOOTSTRAP_CACHE_STORAGE_KEY)
      return null
    }
    memoryCachedBootstrap = { record, savedAt }
    return record
  } catch {
    return null
  }
}

function storeCachedBootstrap(etag: string | null, payload: BootstrapPayload) {
  if (previewUserId() || isReadOnlyPreviewActive() || isPassAuthDebugInLocation() || payload.permissionDebug) {
    return
  }
  bindStorageInvalidationListeners()

  const now = Date.now()
  const entry: BootstrapCacheRecord = {
    etag: etag ?? '',
    currentUserId: payload.currentUser.id,
    authUserId: payload.authUserId ?? null,
    payload,
  }
  memoryCachedBootstrap = { record: entry, savedAt: now }
  if (!etag) {
    return
  }
  try {
    window.localStorage.setItem(
      BOOTSTRAP_CACHE_STORAGE_KEY,
      JSON.stringify({ ...entry, savedAt: now }),
    )
  } catch {
    // Storage can be unavailable in private browsing modes; boot still works without caching.
  }
}

export function clearCachedBootstrap() {
  memoryCachedBootstrap = null
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      storage.removeItem(BOOTSTRAP_CACHE_STORAGE_KEY)
    } catch {
      // Storage can be unavailable in private browsing modes.
    }
  }
}

export function readCachedBootstrapPayload(): BootstrapPayload | null {
  if (previewUserId() || isReadOnlyPreviewActive() || isPassAuthDebugInLocation()) {
    return null
  }
  return readCachedBootstrap()?.payload ?? null
}

export async function fetchBootstrapStatusWithCache(): Promise<{ payload: BootstrapPayload; notModified: boolean }> {
  if (previewUserId() || isReadOnlyPreviewActive()) {
    return { payload: await requestJson<BootstrapPayload>('/api/bootstrap'), notModified: false }
  }
  const cached = readCachedBootstrap()
  const response = await fetch(apiUrl('/api/bootstrap'), {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}),
    },
  })

  if (response.status === 304 && cached) {
    return { payload: cached.payload, notModified: true }
  }

  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired('/api/bootstrap')
    }
    clearCachedBootstrap()
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw createRequestError(body?.message ?? '请求失败', response.status)
  }

  const payload = (await response.json()) as BootstrapPayload

  if (!isBootstrapPayload(payload)) {
    throw new Error('启动数据格式错误')
  }

  storeCachedBootstrap(response.headers.get('ETag'), payload)
  return { payload, notModified: false }
}

export async function fetchBootstrapWithCache(): Promise<BootstrapPayload> {
  return (await fetchBootstrapStatusWithCache()).payload
}

export function clearLegacyBridgeBootstrapHandoff() {
  try {
    window.sessionStorage.removeItem(LEGACY_BRIDGE_BOOTSTRAP_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export interface DocumentPdfDownloadRequest {
  deliveryIndex?: number
  draft: DraftFormValues
  exportId?: string
  folioSnapshots?: FolioDocumentSnapshotReference[]
  side: DocumentSide
  signatureLayers: SignatureLayerState
}

interface PreparedDocumentPdfDownload {
  blob: Blob
  filename: string
}

async function prepareDocumentPdfDownload({
  deliveryIndex,
  draft,
  exportId,
  folioSnapshots,
  side,
  signatureLayers,
}: DocumentPdfDownloadRequest): Promise<PreparedDocumentPdfDownload> {
  if (previewUserId()) throw new Error('当前为只读预览，请退出预览后导出。')
  const response = await fetch(apiUrl(`/api/document-export/pdf/${side}`), {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/pdf, application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft, signatureLayers, deliveryIndex, exportId, folioSnapshots }),
  })

  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired(`/api/document-export/pdf/${side}`)
    }
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? 'PDF 导出失败')
  }

  if (deliveryIndex !== undefined && response.headers.get('X-Formdesk-Delivery-Index') !== String(deliveryIndex)) {
    throw new Error(MULTI_VEHICLE_DELIVERY_EXPORT_UNSUPPORTED_MESSAGE)
  }

  const blob = await response.blob()
  const filename = parseContentDispositionFilename(
    response.headers.get('Content-Disposition'),
    `${side === 'pickup' ? '提货单' : '送货单'}.pdf`,
  )
  return { blob, filename }
}

function triggerDocumentPdfDownload({ blob, filename }: PreparedDocumentPdfDownload) {
  downloadBlob(blob, filename)
}

export async function downloadDocumentPdf(request: DocumentPdfDownloadRequest) {
  triggerDocumentPdfDownload(await prepareDocumentPdfDownload(request))
}

export async function downloadDocumentPdfs(requests: DocumentPdfDownloadRequest[]) {
  // The first successful PDF establishes the immutable export evidence. Keep
  // the remaining sheets in this user action behind that response so they all
  // consume the same frozen Folio revisions.
  const downloads: PreparedDocumentPdfDownload[] = []
  for (const request of requests) {
    downloads.push(await prepareDocumentPdfDownload(request))
  }

  for (const download of downloads) {
    triggerDocumentPdfDownload(download)
  }
}
