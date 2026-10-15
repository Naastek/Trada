export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl, type BrowserPreviewController, type BrowserPreviewState } from './browserPreview.js'

export interface BrowserTransportError extends Error {
  status: number
}

export interface BrowserTransportOptions {
  apiBasePath: string
  fetchImpl?: typeof fetch
  jsonContentType?: 'always' | 'when-body'
  onSessionExpired?: () => void
}

export interface BrowserTransport {
  apiUrl(path: string): string
  requestJson<T>(path: string, init?: RequestInit): Promise<T>
}

function createRequestError(message: string, status: number): BrowserTransportError {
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

function isLogoutPath(path: string) {
  const queryOrHashIndex = path.search(/[?#]/)
  const pathname = queryOrHashIndex === -1 ? path : path.slice(0, queryOrHashIndex)
  return pathname === '/auth/logout' || pathname.endsWith('/auth/logout')
}

function isAppApiPath(path: string) {
  return /^\/api(?:[/?#]|$)/.test(path)
}

function jsonHeaders(init: RequestInit | undefined, jsonContentType: 'always' | 'when-body'): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }

  const body = init?.body
  if (typeof body === 'string' || (jsonContentType === 'always' && (body === undefined || body === null))) {
    headers['Content-Type'] = 'application/json'
  }

  if (!init?.headers) {
    return headers
  }

  new Headers(init.headers).forEach((value, key) => {
    const existingKey = Object.keys(headers).find((headerName) => headerName.toLowerCase() === key.toLowerCase())
    if (existingKey) {
      delete headers[existingKey]
    }
    headers[key] = value
  })

  return headers
}

async function errorMessage(response: Response, fallback: string) {
  try {
    const body = await response.json() as { message?: unknown }
    return typeof body?.message === 'string' && body.message.trim() ? body.message : fallback
  } catch {
    return fallback
  }
}

export function createBrowserTransport({
  apiBasePath,
  fetchImpl,
  jsonContentType = 'when-body',
  onSessionExpired,
}: BrowserTransportOptions): BrowserTransport {
  const normalizedApiBasePath = apiBasePath.replace(/\/$/, '')

  function apiUrl(path: string) {
    return isAppApiPath(path) ? `${normalizedApiBasePath}${path.slice('/api'.length)}` : path
  }

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const request = fetchImpl ?? globalThis.fetch
    const response = await request(apiUrl(path), {
      ...init,
      credentials: 'include',
      headers: jsonHeaders(init, jsonContentType),
    })

    if (!response.ok) {
      if (response.status === 401 && !isLogoutPath(path)) {
        onSessionExpired?.()
      }

      throw createRequestError(await errorMessage(response, '请求失败'), response.status)
    }

    if (response.status === 204 || (init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return undefined as T
    }

    return await response.json() as T
  }

  return { apiUrl, requestJson }
}
