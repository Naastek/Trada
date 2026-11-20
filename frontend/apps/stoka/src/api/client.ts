import { planViewHeaders, resetInvalidPlanView, setPlanViewToken } from '../planViewContext'
import { dataReadActivity, isBusinessDataRead } from './dataReadActivity'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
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
  reason?: 'plan-amplification' | 'feishu-sync' | 'shipment-delay' | 'personal-plan'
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

export function requestErrorStatus(error: unknown): number | null {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : null
}

const technicalErrorDetail = /(?:[<>]|error|exception|stack|sqlite|sqlstate|sql|node|errno|econn|enotfound|typeerror|referenceerror|http|undefined|null)/i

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
export function notifyDataChanged(calculationRunId: string, reason: 'plan-amplification' | 'feishu-sync' | 'shipment-delay') {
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

async function requestJsonPayload<T>(url: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    ...init,
    headers: {
      Accept: 'application/json',
      ...planViewHeaders(url, init?.method),
      ...(init?.body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      code?: unknown
      message?: unknown
      reauthRequired?: unknown
    } | null
    const code = typeof body?.code === 'string' ? body.code : undefined
    const reauthRequired = body?.reauthRequired === true
    if (code === 'STOKA_PLAN_VIEW_EXPIRED' || code === 'STOKA_PLAN_VIEW_STALE') {
      resetInvalidPlanView('个人计划放大已失效，已恢复全员设置，请重新调整。')
    }
    if (response.status === 401) notifySessionExpired(url)
    if (code === RESTORE_REAUTH_ERROR_CODE && reauthRequired) {
      window.dispatchEvent(new Event(RESTORE_REAUTH_REQUIRED_EVENT))
    }
    throw createRequestError(
      typeof body?.message === 'string' ? body.message : '请求失败',
      response.status,
      { code, reauthRequired },
    )
  }
  const payload = (await response.json()) as T
  const calculationRunId = calculationRunIdFromPayload(payload)
  const method = (init?.method ?? 'GET').toUpperCase()
  if (calculationRunId) {
    if (method === 'POST' && url === '/api/plan-amplifications/publish' && Number((payload as { updatedCount?: number }).updatedCount) > 0) {
      notifyDataChanged(calculationRunId, 'plan-amplification')
    } else if (method === 'POST' && ['/api/feishu-bitable/sync', '/api/feishu-inventory/confirm'].includes(url)) {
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
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    URL.revokeObjectURL(objectUrl)
  }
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

export async function rows<T>(url: string, init?: RequestInit): Promise<T[]> {
  return requestJson<{ rows: T[] }>(url, init).then((data) => data.rows)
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
