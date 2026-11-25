export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl, type BrowserPreviewController, type BrowserPreviewState } from './browserPreview.js'

export interface BrowserTransportError extends Error {
  status: number
}

export interface BrowserTransportErrorContext {
  path: string
  init?: RequestInit
  response: Response
  body: unknown
  message: string
}

export interface BrowserTransportOptions {
  apiBasePath: string
  fetchImpl?: typeof fetch
  credentials?: RequestCredentials
  jsonContentType?: 'always' | 'when-body'
  pathMode?: 'api-prefix' | 'relative'
  defaultErrorMessage?: string
  ignoreErrorBodyOn5xx?: boolean
  sanitizeErrorMessages?: boolean
  getHeaders?: (path: string, init?: RequestInit) => HeadersInit | undefined
  shouldNotifySessionExpired?: (path: string, response: Response) => boolean
  onSessionExpired?: (path: string) => void
  onErrorResponse?: (context: BrowserTransportErrorContext) => Error | void
}

export interface BrowserTransport {
  apiUrl(path: string): string
  requestRaw(path: string, init?: RequestInit, fallbackErrorMessage?: string): Promise<Response>
  requestJson<T>(path: string, init?: RequestInit): Promise<T>
  requestBlob(path: string, init?: RequestInit, fallbackErrorMessage?: string): Promise<Blob>
  downloadFile(path: string, fallbackName: string, init?: RequestInit): Promise<void>
}

const TECHNICAL_ERROR_DETAIL =
  /(?:[<>]|\r|\n|\b(?:error|exception|stack|sqlite\w*|sqlstate|sql|node|errno|econn\w*|enotfound|typeerror|referenceerror|http\w*|undefined|null)\b|(?:^|[\s：:（(])(?:\/(?:[^/\s]+\/)*[^/\s]+|[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+))/i

export function sanitizeErrorMessage(value: unknown, fallback = '请求失败，请稍后重试。'): string {
  const message = typeof value === 'string' ? value.trim() : ''
  if (!message || message.length > 160 || TECHNICAL_ERROR_DETAIL.test(message)) {
    return fallback
  }
  return /[\u3400-\u9fff]/.test(message) ? message : fallback
}

export function requestErrorMessage(error: unknown, fallback = '请求失败，请稍后重试。'): string {
  const message =
    error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
      ? error.message
      : undefined
  return sanitizeErrorMessage(message, fallback)
}

export function parseContentDispositionFilename(disposition: string | null, fallbackName: string): string {
  if (!disposition) return fallbackName

  const utf8Match = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i)
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim()).trim()
      if (decoded) return decoded
    } catch {
      // Fall through to plain filename or fallbackName.
    }
  }

  const quotedMatch = disposition.match(/filename\s*=\s*"([^"]+)"/i)
  if (quotedMatch?.[1]?.trim()) {
    return quotedMatch[1].trim()
  }

  const plainMatch = disposition.match(/filename\s*=\s*([^;]+)/i)
  if (plainMatch?.[1]?.trim()) {
    return plainMatch[1].trim().replace(/^["']|["']$/g, '')
  }

  return fallbackName
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = globalThis.URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body?.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    globalThis.URL.revokeObjectURL(url)
  }
}

export async function downloadResponseBlob(response: Response, fallbackName: string): Promise<void> {
  const blob = await response.blob()
  const filename = parseContentDispositionFilename(response.headers.get('Content-Disposition'), fallbackName)
  downloadBlob(blob, filename)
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

function isAbsoluteTradaOrHttpPath(path: string) {
  return /^\/trada(?:[/?#]|$)/.test(path) || /^https?:\/\//i.test(path)
}

function mergeHeaders(
  base: Record<string, string>,
  ...sources: Array<HeadersInit | undefined>
): Record<string, string> {
  const headers: Record<string, string> = { ...base }
  const setHeader = (key: string, value: string) => {
    const existingKey = Object.keys(headers).find((headerName) => headerName.toLowerCase() === key.toLowerCase())
    if (existingKey) {
      delete headers[existingKey]
    }
    headers[key] = value
  }
  for (const source of sources) {
    if (!source) continue
    if (source instanceof Headers) {
      source.forEach((value, key) => setHeader(key, value))
    } else if (Array.isArray(source)) {
      for (const [key, value] of source) {
        setHeader(key, value)
      }
    } else {
      for (const [key, value] of Object.entries(source)) {
        if (value !== undefined) setHeader(key, value)
      }
    }
  }
  return headers
}

function jsonHeaders(
  init: RequestInit | undefined,
  jsonContentType: 'always' | 'when-body',
  extraHeaders?: HeadersInit,
): Record<string, string> {
  const base: Record<string, string> = { Accept: 'application/json' }
  const body = init?.body
  if (typeof body === 'string' || (jsonContentType === 'always' && (body === undefined || body === null))) {
    base['Content-Type'] = 'application/json'
  }
  return mergeHeaders(base, extraHeaders, init?.headers)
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

export function createBrowserTransport({
  apiBasePath,
  fetchImpl,
  credentials = 'include',
  jsonContentType = 'when-body',
  pathMode = 'api-prefix',
  defaultErrorMessage = '请求失败',
  ignoreErrorBodyOn5xx = false,
  sanitizeErrorMessages = false,
  getHeaders,
  shouldNotifySessionExpired,
  onSessionExpired,
  onErrorResponse,
}: BrowserTransportOptions): BrowserTransport {
  const normalizedApiBasePath = apiBasePath.replace(/\/$/, '')

  function apiUrl(path: string) {
    if (pathMode === 'relative') {
      if (isAbsoluteTradaOrHttpPath(path)) return path
      if (isAppApiPath(path)) return `${normalizedApiBasePath}${path.slice('/api'.length)}`
      return path.startsWith('/') ? `${normalizedApiBasePath}${path}` : `${normalizedApiBasePath}/${path}`
    }
    return isAppApiPath(path) ? `${normalizedApiBasePath}${path.slice('/api'.length)}` : path
  }

  async function sendRaw(
    path: string,
    init: RequestInit | undefined,
    fallbackErrorMessage: string,
    includeJsonDefaults: boolean,
  ): Promise<Response> {
    const request = fetchImpl ?? globalThis.fetch
    const extraHeaders = getHeaders?.(path, init)
    const headers = includeJsonDefaults
      ? jsonHeaders(init, jsonContentType, extraHeaders)
      : mergeHeaders({}, extraHeaders, init?.headers)
    const response = await request(apiUrl(path), {
      ...init,
      credentials: init?.credentials ?? credentials,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    })

    if (!response.ok) {
      const notify = shouldNotifySessionExpired
        ? shouldNotifySessionExpired(path, response)
        : response.status === 401 && !isLogoutPath(path)
      if (notify) {
        onSessionExpired?.(path)
      }

      const body = await parseErrorBody(response, ignoreErrorBodyOn5xx)
      const message = extractBodyMessage(body, fallbackErrorMessage, sanitizeErrorMessages)
      const customError = onErrorResponse?.({ path, init, response, body, message })
      if (customError instanceof Error) {
        throw customError
      }
      throw createRequestError(message, response.status)
    }

    return response
  }

  async function requestRaw(
    path: string,
    init?: RequestInit,
    fallbackErrorMessage = defaultErrorMessage,
  ): Promise<Response> {
    return sendRaw(path, init, fallbackErrorMessage, true)
  }

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await sendRaw(path, init, defaultErrorMessage, true)

    if (response.status === 204 || (init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return undefined as T
    }

    return await response.json() as T
  }

  async function requestBlob(
    path: string,
    init?: RequestInit,
    fallbackErrorMessage = '文件下载失败',
  ): Promise<Blob> {
    const response = await sendRaw(path, init, fallbackErrorMessage, false)
    return response.blob()
  }

  async function downloadFile(path: string, fallbackName: string, init?: RequestInit): Promise<void> {
    const response = await sendRaw(path, init, '文件下载失败', false)
    await downloadResponseBlob(response, fallbackName)
  }

  return { apiUrl, requestRaw, requestJson, requestBlob, downloadFile }
}
