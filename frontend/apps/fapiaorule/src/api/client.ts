import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

const apiBasePath = import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || TRADA_API_BASE_PATHS.fapiaorule
export const SESSION_EXPIRED_EVENT = 'fapiaorule:session-expired'

export interface RuleCategory { name: string; form: string; keywords: string[]; required_attachments: string[]; note?: string; is_custom: boolean; overridden?: boolean }
export interface StatePayload {
  policy: Record<string, unknown>
  categories: RuleCategory[]
  ambiguous_item_rules: Array<{ keywords: string[]; candidates: string[]; reason: string }>
  context_resolvers: Array<{ keywords: string[]; category: string }>
}
export interface AuditEntry { id: string; action: string; categoryName: string | null; summary: string; when: string; who: { authUserId: string; displayName: string } }
export interface TestResult { category: string; status: string; confidence: string; matched_keywords: string[]; candidates: string[]; reason: string }

interface RequestError extends Error { status?: number }
function error(message: string, status: number): RequestError { return Object.assign(new Error(message), { status }) }
export function requestErrorStatus(value: unknown) { return typeof value === 'object' && value !== null && 'status' in value && typeof (value as { status?: unknown }).status === 'number' ? (value as { status: number }).status : null }
function apiUrl(path: string) { return path.startsWith('/api') ? `${apiBasePath}${path.slice('/api'.length)}` : path }
function expired(path: string) { if (!path.includes('/auth/logout')) window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)) }

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...init?.headers },
  })
  if (!response.ok) {
    if (response.status === 401) expired(path)
    const body = await response.json().catch(() => null) as { message?: string } | null
    throw error(body?.message ?? '请求失败', response.status)
  }
  return response.json() as Promise<T>
}

export const fetchState = (signal?: AbortSignal) => requestJson<StatePayload>('/api/rules/state', { signal })
export const fetchAudit = () => requestJson<{ audit: AuditEntry[] }>('/api/audit')
export const saveCategory = (input: { name: string; original_name?: string; form: string; keywords: string; note: string }) => requestJson<{ category: RuleCategory }>('/api/rules/categories', { method: 'PUT', body: JSON.stringify(input) })
export const deleteCategory = (name: string) => requestJson<{ deleted: string }>(`/api/rules/categories/${encodeURIComponent(name)}`, { method: 'DELETE' })
export const resetBuiltInOverride = (name: string) => requestJson<StatePayload>(`/api/rules/categories/${encodeURIComponent(name)}/reset`, { method: 'POST' })
export const testRules = (input: { filename: string; text: string }) => requestJson<{ result: TestResult }>('/api/rules/test', { method: 'POST', body: JSON.stringify(input) })
export const importRules = (file: File) => { const form = new FormData(); form.append('file', file); return requestJson<{ categories: RuleCategory[] }>('/api/rules/import', { method: 'POST', body: form }) }

export async function downloadRules(kind: 'custom' | 'effective') {
  const response = await fetch(apiUrl(`/api/rules/export/${kind}`), { credentials: 'include', headers: { Accept: 'application/json' } })
  if (!response.ok) { if (response.status === 401) expired(`/api/rules/export/${kind}`); const body = await response.json().catch(() => null) as { message?: string } | null; throw error(body?.message ?? '下载失败', response.status) }
  return response.blob()
}

export async function refreshPassAuthSession(signal?: AbortSignal) {
  try {
    const payload = await requestJson<{ account?: unknown }>(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { signal })
    if (!payload.account || typeof payload.account !== 'object') expired('/api/session')
  } catch (cause) { if (requestErrorStatus(cause) !== 401 && !(cause instanceof DOMException && cause.name === 'AbortError')) console.warn('PassAuth session refresh failed; will retry.') }
}

export async function revokePassAuthSession() {
  const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, { method: 'POST', credentials: 'include' })
  if (!response.ok) { const body = await response.json().catch(() => null) as { message?: string } | null; throw error(body?.message ?? 'PassAuth 退出失败', response.status) }
}
