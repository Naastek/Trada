import {
  createBrowserTransport,
  downloadBlob,
  parseContentDispositionFilename,
  requestErrorMessage as browserRequestErrorMessage,
  requestErrorStatus as browserRequestErrorStatus,
} from '@trada/shared/browserTransport'
import { planViewHeaders, resetInvalidPlanView, setPlanViewToken } from '../planViewContext'
import { dataReadActivity, isBusinessDataRead } from './dataReadActivity'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../../integrations/passAuthSession'
import {
  clearStokaSessionCache,
  isStokaCacheDisabled,
  readActiveStokaAuthUserId,
  readCachedStokaRows,
  writeCachedStokaRows,
} from '../sessionDataCache'
import type { BackupRow, OperationLogRow } from '../types'

export const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.stoka)
export function apiUrl(url: string): string {
  return url.startsWith('/api') ? `${apiBasePath}${url.slice('/api'.length)}` : url
}

export const SESSION_EXPIRED_EVENT = 'stoka:session-expired'
export const RESTORE_REAUTH_REQUIRED_EVENT = 'stoka:restore-reauth-required'
export const RESTORE_REAUTH_ERROR_CODE = 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE'
export const STOKA_DATA_CHANGED_EVENT = 'stoka:data-changed'

export type StokaDataChangedEventDetail = {
  calculationRunId?: string
  changedAt: string
  reason?: 'plan-amplification' | 'feishu-sync' | 'shipment-delay' | 'inventory-matrix' | 'customer-plan-matrix' | 'personal-plan' | 'planning-products' | 'planning-customers'
}

function notifySessionExpired(url: string) {
  if (url.includes('/auth/logout')) return
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
}

export interface RequestError extends Error {
  status?: number
  code?: string
  reauthRequired?: boolean
}

export function createRequestError(
  message: string,
  status: number,
  details: { code?: string; reauthRequired?: boolean } = {},
): RequestError {
  return Object.assign(new Error(message), { status, ...details })
}

export const requestErrorStatus = browserRequestErrorStatus

export const requestErrorMessage = browserRequestErrorMessage

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function calculationRunIdFromPayload(payload: unknown) {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'calculation' in payload &&
    typeof (payload as { calculation?: unknown }).calculation === 'object' &&
    (payload as { calculation?: unknown }).calculation !== null &&
    'calculationRunId' in ((payload as { calculation: Record<string, unknown> }).calculation)
  ) {
    const value = (payload as { calculation: { calculationRunId?: unknown } }).calculation.calculationRunId
    return typeof value === 'string' && value ? value : undefined
  }
  return undefined
}

const deliveredChanges = new Set<string>()
export function notifyDataChanged(
  calculationRunId: string,
  reason: 'plan-amplification' | 'feishu-sync' | 'shipment-delay' | 'inventory-matrix' | 'customer-plan-matrix' | 'planning-products' | 'planning-customers',
) {
  if (deliveredChanges.has(calculationRunId)) return
  if (reason === 'plan-amplification') setPlanViewToken(null)
  deliveredChanges.add(calculationRunId)
  if (deliveredChanges.size > 100) deliveredChanges.delete(deliveredChanges.values().next().value!)
  const detail: StokaDataChangedEventDetail = { calculationRunId, reason, changedAt: new Date().toISOString() }
  window.dispatchEvent(new CustomEvent<StokaDataChangedEventDetail>(STOKA_DATA_CHANGED_EVENT, { detail }))
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const finish = isBusinessDataRead(url, init?.method) ? dataReadActivity.begin() : undefined
  try {
    const payload = await requestJsonPayload<T>(url, init)
    finish?.(init?.signal?.aborted ? 'aborted' : 'success')
    return payload
  } catch (error) {
    finish?.(init?.signal?.aborted || isAbortError(error) ? 'aborted' : 'failure')
    throw error
  }
}

const browserTransport = createBrowserTransport({
  apiBasePath,
  getHeaders: (url, init) => planViewHeaders(url, init?.method),
  onSessionExpired: (url) => notifySessionExpired(url),
  onErrorResponse: ({ response, body, message }) => {
    const parsed = body as { code?: unknown; reauthRequired?: unknown } | null
    const code = typeof parsed?.code === 'string' ? parsed.code : undefined
    const reauthRequired = parsed?.reauthRequired === true
    if (code === 'STOKA_PLAN_VIEW_EXPIRED' || code === 'STOKA_PLAN_VIEW_STALE') {
      resetInvalidPlanView('个人计划放大已失效，已恢复全员设置，请重新调整。')
    }
    if (code === RESTORE_REAUTH_ERROR_CODE && reauthRequired) {
      window.dispatchEvent(new Event(RESTORE_REAUTH_REQUIRED_EVENT))
    }
    return createRequestError(message, response.status, { code, reauthRequired })
  },
})

async function requestJsonPayload<T>(url: string, init?: RequestInit): Promise<T> {
  const payload = await browserTransport.requestJson<T>(url, init)
  const calculationRunId = calculationRunIdFromPayload(payload)
  const method = (init?.method ?? 'GET').toUpperCase()
  if (calculationRunId) {
    if (method === 'POST' && url === '/api/plan-amplifications/publish' && Number((payload as { updatedCount?: number }).updatedCount) > 0) {
      notifyDataChanged(calculationRunId, 'plan-amplification')
    } else if (method === 'POST' && url === '/api/feishu-inventory/confirm') {
      notifyDataChanged(calculationRunId, 'feishu-sync')
    }
  }
  return payload
}

async function downloadError(response: Response): Promise<RequestError> {
  const contentType = response.headers.get('Content-Type') ?? ''
  let message = ''

  if (contentType.includes('application/json')) {
    const body = (await response.clone().json().catch(() => null)) as { message?: unknown; error?: unknown } | null
    const bodyMessage = body?.message ?? body?.error
    if (typeof bodyMessage === 'string' && bodyMessage.trim()) {
      message = bodyMessage.trim()
    }
  }

  if (!message && contentType.includes('text/plain')) {
    message = await response.text().catch(() => '')
  }

  return createRequestError(
    requestErrorMessage(new Error(message), '下载失败'),
    response.status,
  )
}

export async function downloadXlsx(url: string, filename: string): Promise<void> {
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json' },
  })
  if (!response.ok) {
    if (response.status === 401) notifySessionExpired(url)
    throw await downloadError(response)
  }

  const blob = await response.blob()
  const resolvedFilename = parseContentDispositionFilename(response.headers.get('Content-Disposition'), filename)
  downloadBlob(blob, resolvedFilename)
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

export async function rows<T>(url: string, init?: RequestInit): Promise<T[]> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const extraHeaders = planViewHeaders(url, method) ?? {}
  const canConditionalCache = method === 'GET' && !isStokaCacheDisabled() && Object.keys(extraHeaders).length === 0
  const authUserId = canConditionalCache ? readActiveStokaAuthUserId() : null
  const cached = authUserId ? readCachedStokaRows<T>(authUserId, url) : null
  if (!canConditionalCache || !authUserId) {
    return requestJson<{ rows: T[] }>(url, init).then((data) => {
      if (canConditionalCache && authUserId) {
        writeCachedStokaRows(authUserId, url, data.rows)
      }
      return data.rows
    })
  }

  const finish = isBusinessDataRead(url, method) ? dataReadActivity.begin() : undefined
  try {
    const response = await fetch(apiUrl(url), {
      credentials: 'include',
      signal: init?.signal,
      headers: {
        Accept: 'application/json',
        ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}),
        ...(init?.headers as Record<string, string> | undefined),
      },
    })
    if (response.status === 304 && cached) {
      writeCachedStokaRows(authUserId, url, cached.rows, cached.etag)
      finish?.(init?.signal?.aborted ? 'aborted' : 'success')
      return cached.rows
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        clearStokaSessionCache()
        if (response.status === 401) notifySessionExpired(url)
      }
      const body = (await response.json().catch(() => null)) as { message?: string; error?: string; code?: string; reauthRequired?: boolean } | null
      const code = typeof body?.code === 'string' ? body.code : undefined
      const reauthRequired = body?.reauthRequired === true
      if (code === RESTORE_REAUTH_ERROR_CODE && reauthRequired) {
        window.dispatchEvent(new Event(RESTORE_REAUTH_REQUIRED_EVENT))
      }
      throw createRequestError(
        requestErrorMessage(new Error(body?.message ?? body?.error ?? ''), '请求失败'),
        response.status,
        { code, reauthRequired },
      )
    }
    const payload = (await response.json()) as { rows: T[] }
    writeCachedStokaRows(authUserId, url, payload.rows, response.headers?.get('ETag') ?? null)
    finish?.(init?.signal?.aborted ? 'aborted' : 'success')
    return payload.rows
  } catch (error) {
    finish?.(init?.signal?.aborted || isAbortError(error) ? 'aborted' : 'failure')
    throw error
  }
}

export async function optionalRows<T>(url: string, init?: RequestInit): Promise<T[]> {
  return rows<T>(url, init).catch((error) => {
    const status = requestErrorStatus(error)
    if (status === 404) return []
    throw error
  })
}

export type OperationLogFilter = {
  objectType?: string
  objectId?: string
  actor?: string
}

export type OperationLogActor = {
  key: string
  kind: 'user' | 'platform' | 'system'
  label: string
}

export function fetchOperationLogs(filter?: OperationLogFilter, signal?: AbortSignal): Promise<OperationLogRow[]> {
  const params = new URLSearchParams()
  if (filter?.objectType) params.set('objectType', filter.objectType)
  if (filter?.objectId) params.set('objectId', filter.objectId)
  if (filter?.actor) params.set('actor', filter.actor)
  const search = params.size > 0 ? `?${params}` : ''
  return rows<OperationLogRow>(`/api/operation-logs${search}`, signal ? { signal } : undefined)
}

export type OperationLogPage = {
  rows: OperationLogRow[]
  pagination: { page: number; pageSize: number; total: number; totalPages: number }
}

export function fetchOperationLogPage(page: number, actor: string, signal?: AbortSignal): Promise<OperationLogPage> {
  const params = new URLSearchParams({ page: String(page), pageSize: '50' })
  if (actor) params.set('actor', actor)
  return requestJson<OperationLogPage>(`/api/operation-logs?${params}`, { signal })
}

export function fetchOperationLogActors(signal?: AbortSignal): Promise<OperationLogActor[]> {
  return rows<OperationLogActor>('/api/operation-logs/actors', signal ? { signal } : undefined)
}

export function fetchBackups(signal?: AbortSignal): Promise<BackupRow[]> {
  return rows<BackupRow>('/api/backups', signal ? { signal } : undefined)
}

export function postJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'POST', body: JSON.stringify(payload) })
}

export function patchJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'PATCH', body: JSON.stringify(payload) })
}

export function putJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'PUT', body: JSON.stringify(payload) })
}

export function deleteJson<T>(url: string): Promise<T> {
  return requestJson<T>(url, { method: 'DELETE' })
}
