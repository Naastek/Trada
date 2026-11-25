import { createBrowserTransport } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'
import type { Catalog, Template } from './model'

export const SESSION_EXPIRED_EVENT = 'label:session-expired'
export const TOAST_EVENT = 'label:toast'
export const toast = createToastDispatcher(TOAST_EVENT)
export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }

function expire() { window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)) }

const transport = createBrowserTransport({
  apiBasePath: TRADA_API_BASE_PATHS.label,
  pathMode: 'relative',
  jsonContentType: 'always',
  ignoreErrorBodyOn5xx: true,
  defaultErrorMessage: '',
  onSessionExpired: expire,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})

function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  return transport.requestJson<T>(path, init)
}

export const api = {
  bootstrap: () => request<{ actor: { authUserId: string; displayName: string; isPlatformAdmin: boolean } }>('/bootstrap'),
  authorizePrint: () => request<{ authorized: true }>('/print-authorizations', { method: 'POST' }),
  catalog: () => request<Catalog>('/catalog'),
  template: () => request<{ template: Template | null; version: number }>('/template'),
  save: (template: Template, version: number) => request<{ template: Template; version: number }>('/template', { method: 'PUT', body: JSON.stringify({ template, version }) }),
  refreshPassAuthSession: (signal: AbortSignal) => sharedRefreshPassAuthSession({
    signal,
    onExpired: expire,
    throwOnError: true,
    errorMessage: '会话检查失败',
  }),
  logout: () => sharedRevokePassAuthSession({
    fallbackMessage: '退出失败，请重试。',
  }),
}
