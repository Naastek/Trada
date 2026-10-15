import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import type { BootstrapPayload, DraftFormValues, FolioDocumentSnapshotReference, SignatureLayerState } from '../../shared/types'
import { createBrowserTransport, requestErrorStatus as browserRequestErrorStatus } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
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
  payload: BootstrapPayload
}

interface RequestError extends Error {
  status?: number
}

function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

export const requestErrorStatus = browserRequestErrorStatus

const technicalErrorDetail = /(?:error|exception|stack|sqlite|sqlstate|sql|node|errno|econn|enotfound|typeerror|referenceerror|http|undefined|null)/i

// A slash inside a business value (for example PNG/JPEG) is not a filesystem path.
const absolutePathDetail = /(?:^|[\s：:（(])(?:\/(?:[^/\s]+\/)*[^/\s]+|[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+)/

export function requestErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : ''
  if (
    !message ||
    message.length > 160 ||
    technicalErrorDetail.test(message) ||
    absolutePathDetail.test(message)
  ) {
    return fallback
  }

  return /[\u3400-\u9fff]/.test(message) ? message : fallback
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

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

export async function revokePassAuthSession(): Promise<void> {
  const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw createRequestError(body?.message ?? 'PassAuth 退出失败', response.status)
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

function isBootstrapCacheRecord(value: unknown): value is BootstrapCacheRecord {
  if (!value || typeof value !== 'object') {
    return false
  }

  const record = value as Partial<BootstrapCacheRecord>
  return Boolean(
    typeof record.etag === 'string' &&
      typeof record.currentUserId === 'string' &&
      isBootstrapPayload(record.payload) &&
      record.payload.currentUser.id === record.currentUserId,
  )
}

function readCachedBootstrap(): BootstrapCacheRecord | null {
  try {
    const raw = window.sessionStorage.getItem(BOOTSTRAP_CACHE_STORAGE_KEY)

    if (!raw) {
      return null
    }

    const parsed = JSON.parse(raw) as unknown
    return isBootstrapCacheRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function storeCachedBootstrap(etag: string | null, payload: BootstrapPayload) {
  if (!etag) {
    return
  }

  try {
    window.sessionStorage.setItem(
      BOOTSTRAP_CACHE_STORAGE_KEY,
      JSON.stringify({ etag, currentUserId: payload.currentUser.id, payload }),
    )
  } catch {
    // Storage can be unavailable in private browsing modes; boot still works without caching.
  }
}

export function clearCachedBootstrap() {
  try {
    window.sessionStorage.removeItem(BOOTSTRAP_CACHE_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export async function fetchBootstrapWithCache(): Promise<BootstrapPayload> {
  if (previewUserId() || isReadOnlyPreviewActive()) return requestJson<BootstrapPayload>('/api/bootstrap')
  const cached = readCachedBootstrap()
  const response = await fetch(apiUrl('/api/bootstrap'), {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(cached ? { 'If-None-Match': cached.etag } : {}),
    },
  })

  if (response.status === 304 && cached) {
    return cached.payload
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
  return payload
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
  const disposition = response.headers.get('Content-Disposition')
  const matched = disposition?.match(/filename\*=UTF-8''([^;]+)/i)
  const filename = matched
    ? decodeURIComponent(matched[1])
    : `${side === 'pickup' ? '提货单' : '送货单'}.pdf`
  return { blob, filename }
}

function triggerDocumentPdfDownload({ blob, filename }: PreparedDocumentPdfDownload) {
  const url = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.URL.revokeObjectURL(url)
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
