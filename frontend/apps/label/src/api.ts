import { createBrowserTransport, isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'
import type { Catalog, Template } from './model'
import {
  clearLabelSessionCache,
  readCachedLabelBootstrapEntry,
  readCachedLabelCatalogEntry,
  writeCachedLabelBootstrap,
  writeCachedLabelCatalog,
} from './sessionDataCache'
import { readShellSessionSnapshot } from './shellSessionSnapshot'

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

const labelApiRoot = TRADA_API_BASE_PATHS.label.replace(/\/$/, '')
let latestBootstrapEtag: string | null = null
let latestTemplateEtag: string | null = null

export function takeLatestLabelEtags(): { bootstrapEtag: string | null; templateEtag: string | null } {
  return { bootstrapEtag: latestBootstrapEtag, templateEtag: latestTemplateEtag }
}

async function conditionalGet<T>(
  path: string,
  etag: string | undefined,
  onNotModified: (() => T) | null,
  onSuccess?: (payload: T, nextEtag: string | null) => void,
): Promise<T> {
  if (isReadOnlyPreviewActive()) {
    return request<T>(path)
  }
  const response = await fetch(`${labelApiRoot}${path}`, {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(etag && onNotModified ? { 'If-None-Match': etag } : {}),
    },
  })
  if (response.status === 304 && onNotModified) {
    return onNotModified()
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      clearLabelSessionCache()
      if (response.status === 401) expire()
    }
    const body = response.status < 500
      ? ((await response.json().catch(() => null)) as { message?: string } | null)
      : null
    throw new ApiError(body?.message ?? '', response.status)
  }
  const payload = (await response.json()) as T
  onSuccess?.(payload, response.headers?.get('ETag') ?? null)
  return payload
}

export const api = {
  bootstrap: () => {
    const authUserId = readShellSessionSnapshot()?.authUserId
    const cached = readCachedLabelBootstrapEntry(authUserId)
    return conditionalGet<{ actor: { authUserId: string; displayName: string; isPlatformAdmin: boolean } }>(
      '/bootstrap',
      cached?.bootstrapEtag,
      cached ? () => ({
        actor: {
          authUserId: cached.payload.actor.authUserId,
          displayName: cached.payload.actor.displayName,
          isPlatformAdmin: cached.payload.actor.isPlatformAdmin === true,
        },
      }) : null,
      (_payload, nextEtag) => { latestBootstrapEtag = nextEtag },
    )
  },
  authorizePrint: () => request<{ authorized: true }>('/print-authorizations', { method: 'POST' }),
  catalog: () => {
    const authUserId = readShellSessionSnapshot()?.authUserId
    const cached = readCachedLabelCatalogEntry(authUserId)
    return conditionalGet<Catalog>(
      '/catalog',
      cached?.etag,
      cached ? () => {
        if (authUserId) writeCachedLabelCatalog(authUserId, cached.catalog, cached.etag)
        return cached.catalog
      } : null,
      (payload, nextEtag) => {
        const currentAuthUserId = readShellSessionSnapshot()?.authUserId ?? authUserId
        if (currentAuthUserId) writeCachedLabelCatalog(currentAuthUserId, payload, nextEtag)
      },
    )
  },
  template: () => {
    const authUserId = readShellSessionSnapshot()?.authUserId
    const cached = readCachedLabelBootstrapEntry(authUserId)
    return conditionalGet<{ template: Template | null; version: number }>(
      '/template',
      cached?.templateEtag,
      cached ? () => ({ template: cached.payload.template, version: cached.payload.version }) : null,
      (_payload, nextEtag) => { latestTemplateEtag = nextEtag },
    )
  },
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
