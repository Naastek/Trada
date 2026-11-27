import { isReadOnlyPreviewActive, sanitizeErrorMessage } from '@trada/shared/browserTransport'
import { clearAllSwrCaches, type SessionSwrCache } from './sessionDataCache'

export interface ConditionalJsonRequestOptions<T> {
  url: string
  cache: SessionSwrCache<T>
  authUserId?: string | null
  signal?: AbortSignal
  defaultErrorMessage?: string
  ignoreErrorBodyOn5xx?: boolean
  sanitizeErrorMessages?: boolean
  onSessionExpired?: () => void
  onErrorResponse?: (context: { response: Response; body: unknown; message: string }) => Error | void
  resolveAuthUserId?: (data: T) => string | null | undefined
  transform?: (raw: unknown) => T
}

async function parseErrorBody(response: Response, ignoreOn5xx: boolean): Promise<unknown> {
  if (ignoreOn5xx && response.status >= 500) {
    return null
  }
  try {
    return await response.json()
  } catch {
    return null
  }
}

function extractBodyMessage(body: unknown, fallback: string, sanitize: boolean): string {
  const raw =
    typeof body === 'object' && body !== null && 'message' in body && typeof (body as { message?: unknown }).message === 'string'
      ? (body as { message: string }).message.trim()
      : ''
  if (sanitize) {
    return sanitizeErrorMessage(raw || undefined, fallback)
  }
  return raw || fallback
}

function createFallbackError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

/**
 * Performs a GET JSON request with HTTP ETag / If-None-Match conditional revalidation backed by
 * a persistent authUserId-scoped local cache.
 *
 * - Normal mode with cached ETag: sends `If-None-Match`; on `304 Not Modified`, refreshes cache
 *   timestamp and returns the cached data directly without transferring or parsing the JSON body.
 * - `200 OK`: parses JSON, stores data + `ETag` into local cache, and returns the fresh payload.
 * - `readonlyPreview`: bypasses cache read/write and omits `If-None-Match`.
 * - `401` / `403`: immediately clears cached data and propagates the error via `onErrorResponse`.
 */
export async function requestConditionalJson<T>(options: ConditionalJsonRequestOptions<T>): Promise<T> {
  const {
    url,
    cache,
    authUserId,
    signal,
    defaultErrorMessage = '请求失败，请稍后重试。',
    ignoreErrorBodyOn5xx = false,
    sanitizeErrorMessages = false,
    onSessionExpired,
    onErrorResponse,
    resolveAuthUserId,
    transform,
  } = options

  const readonlyPreview = isReadOnlyPreviewActive()
  if (readonlyPreview) {
    cache.clear()
  }
  const cached = readonlyPreview ? null : cache.readWithMeta(authUserId)

  const sendFetch = async (includeIfNoneMatch: boolean): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (includeIfNoneMatch && cached?.etag) {
      headers['If-None-Match'] = cached.etag
    }
    return globalThis.fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers,
      signal,
    })
  }

  let response = await sendFetch(!readonlyPreview && Boolean(cached?.etag))

  if (response.status === 304) {
    if (!readonlyPreview && cached) {
      const returnedEtag = response.headers?.get?.('etag') ?? cached.etag
      cache.touch(cached.authUserId ?? authUserId, returnedEtag)
      return cached.data
    }
    // Unexpected 304 without a usable local entry: retry unconditionally once.
    response = await sendFetch(false)
  }

  if (!response.ok) {
    if (response.status === 401) {
      clearAllSwrCaches()
      onSessionExpired?.()
    } else if (response.status === 403) {
      cache.clear()
    }
    const body = await parseErrorBody(response, ignoreErrorBodyOn5xx)
    const message = extractBodyMessage(body, defaultErrorMessage, sanitizeErrorMessages)
    const customError = onErrorResponse?.({ response, body, message })
    if (customError instanceof Error) {
      throw customError
    }
    throw createFallbackError(message, response.status)
  }

  const raw: unknown = await response.json()
  const data = transform ? transform(raw) : (raw as T)
  const etag = response.headers?.get?.('etag') ?? null

  if (!readonlyPreview) {
    const resolvedUserId = resolveAuthUserId ? resolveAuthUserId(data) : authUserId
    cache.write(data, resolvedUserId, etag)
  }

  return data
}
