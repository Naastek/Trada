import { requestErrorStatus } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

const sessionPath = `${TRADA_API_BASE_PATHS.passauth}/auth/session`
const mePath = `${TRADA_API_BASE_PATHS.passauth}/auth/me`
const logoutPath = `${TRADA_API_BASE_PATHS.passauth}/auth/logout`

function createSessionError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

export async function checkPassAuthSession(renew: boolean, signal: AbortSignal): Promise<{ trusted: boolean } | null> {
  const response = await fetch(sessionPath, {
    method: renew ? 'POST' : 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('无法核验 PassAuth 会话')
  const result = await response.json()
  if (typeof result?.trusted !== 'boolean') throw new Error('PassAuth 会话状态无效')
  return { trusted: result.trusted }
}

export interface RefreshPassAuthSessionOptions {
  onExpired: () => void
  signal?: AbortSignal
  throwOnError?: boolean
  errorMessage?: string
  createError?: (message: string, status: number) => Error
}

export async function refreshPassAuthSession({
  onExpired,
  signal,
  throwOnError = false,
  errorMessage = '会话检查失败，请重试。',
  createError = createSessionError,
}: RefreshPassAuthSessionOptions): Promise<void> {
  try {
    const response = await fetch(mePath, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    })

    if (response.status === 401) {
      onExpired()
      return
    }

    if (!response.ok) {
      if (throwOnError) {
        throw createError(errorMessage, response.status)
      }
      console.warn(`PassAuth session refresh failed with status ${response.status}; will retry.`)
      return
    }

    const payload = (await response.json()) as { account?: unknown } | null
    if (!payload || typeof payload !== 'object' || !payload.account || typeof payload.account !== 'object') {
      onExpired()
    }
  } catch (error) {
    if (throwOnError) {
      throw error
    }
    const status = requestErrorStatus(error)
    if (status === 401 || (error instanceof DOMException && error.name === 'AbortError')) {
      return
    }
    console.warn(
      status
        ? `PassAuth session refresh failed with status ${status}; will retry.`
        : 'PassAuth session refresh failed; will retry.',
    )
  }
}

export interface RevokePassAuthSessionOptions {
  fallbackMessage?: string
  createError?: (message: string, status: number) => Error
  formatMessage?: (rawMessage: unknown, fallback: string) => string
}

export async function revokePassAuthSession({
  fallbackMessage = 'PassAuth 退出失败',
  createError = createSessionError,
  formatMessage,
}: RevokePassAuthSessionOptions = {}): Promise<void> {
  const response = await fetch(logoutPath, {
    method: 'POST',
    credentials: 'include',
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null
    const message = formatMessage
      ? formatMessage(body?.message, fallbackMessage)
      : (typeof body?.message === 'string' && body.message.trim() ? body.message : fallbackMessage)
    throw createError(message, response.status)
  }
}
