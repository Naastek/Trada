import type { BootstrapPayload, DraftFormValues, SignatureLayerState } from '../../shared/types'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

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

export function requestErrorStatus(error: unknown): number | null {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : null
}

export function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

export function apiUrl(url: string): string {
  return url.startsWith('/api') ? `${apiBasePath}${url.slice('/api'.length)}` : url
}

function notifySessionExpired(url: string) {
  if (url.includes('/auth/logout')) {
    return
  }

  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })

  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired(url)
    }
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw createRequestError(body?.message ?? '请求失败', response.status)
  }

  if (response.status === 204) {
    return undefined as T
  }

  return (await response.json()) as T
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

export async function downloadDocumentPdf({
  deliveryIndex,
  draft,
  side,
  signatureLayers,
}: {
  deliveryIndex?: number
  draft: DraftFormValues
  side: DocumentSide
  signatureLayers: SignatureLayerState
}) {
  const response = await fetch(apiUrl(`/api/document-export/pdf/${side}`), {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/pdf, application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft, signatureLayers, deliveryIndex }),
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
  const url = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.URL.revokeObjectURL(url)
}

export async function downloadDocumentBundle({
  draft,
  expectedDeliveryCount,
  signatureLayers,
}: {
  draft: DraftFormValues
  expectedDeliveryCount: number
  signatureLayers: SignatureLayerState
}) {
  const endpoint = '/api/document-export/pdf-bundle'
  const response = await fetch(apiUrl(endpoint), {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/zip, application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ draft, expectedDeliveryCount, signatureLayers }),
  })

  if (!response.ok) {
    if (response.status === 401) {
      notifySessionExpired(endpoint)
    }
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? '多车单据导出失败')
  }

  if (response.headers.get('X-Formdesk-Delivery-Count') !== String(expectedDeliveryCount)) {
    throw new Error('服务端返回的送货单数量不正确，已中止下载，请重试')
  }

  const blob = await response.blob()
  const disposition = response.headers.get('Content-Disposition')
  const matched = disposition?.match(/filename\*=UTF-8''([^;]+)/i)
  const filename = matched ? decodeURIComponent(matched[1]) : '多车单据.zip'
  const url = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.URL.revokeObjectURL(url)
}
