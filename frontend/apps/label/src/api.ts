import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { createToastDispatcher } from '@trada/ui/toast'
import type { Catalog, Template } from './model'
export const SESSION_EXPIRED_EVENT = 'label:session-expired'
export const TOAST_EVENT = 'label:toast'
export const toast = createToastDispatcher(TOAST_EVENT)
export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }
function expire() { window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)) }
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${TRADA_API_BASE_PATHS.label}${path}`, { ...init, credentials: 'include', headers: { 'content-type': 'application/json', ...init.headers } })
  if (response.status === 401) expire()
  if (!response.ok) {
    const body = response.status < 500 ? await response.json().catch(() => null) : null
    throw new ApiError(typeof body?.message === 'string' ? body.message.trim() : '', response.status)
  }
  return response.json() as Promise<T>
}
export const api = {
  bootstrap: () => request<{ actor: { authUserId: string; displayName: string; isPlatformAdmin: boolean } }>('/bootstrap'),
  authorizePrint: () => request<{ authorized: true }>('/print-authorizations', { method: 'POST' }),
  catalog: () => request<Catalog>('/catalog'),
  template: () => request<{ template: Template | null; version: number }>('/template'),
  save: (template: Template, version: number) => request<{ template: Template; version: number }>('/template', { method: 'PUT', body: JSON.stringify({ template, version }) }),
  async refreshPassAuthSession(signal: AbortSignal) { const r = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { credentials: 'include', signal }); if (r.status === 401) { expire(); return }; if (!r.ok) throw new Error('会话检查失败'); const b = await r.json(); if (!b.account) expire() },
  async logout() { const r = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, { method: 'POST', credentials: 'include' }); if (!r.ok) throw new Error('退出失败，请重试。') },
}
