import { afterEach, describe, expect, it, vi } from 'vitest'

import { refreshPassAuthSession, requestErrorStatus, requestJson, SESSION_EXPIRED_EVENT } from './client'

describe('FormDesk API client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends JSON requests with credentials included', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))

    await expect(
      requestJson<{ ok: boolean }>('/api/example', {
        method: 'POST',
        body: JSON.stringify({ name: 'FormDesk' }),
      }),
    ).resolves.toEqual({ ok: true })

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/example',
      expect.objectContaining({
        body: '{"name":"FormDesk"}',
        credentials: 'include',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        method: 'POST',
      }),
    )
  })

  it('dispatches session expiration for non-logout 401 responses', async () => {
    const sessionExpiredListener = vi.fn()
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ message: '需要重新登录' }), { status: 401 }))

    try {
      await requestJson('/api/me')
      throw new Error('requestJson should reject')
    } catch (error) {
      expect(error).toBeInstanceOf(Error)
      expect(error instanceof Error ? error.message : '').toBe('需要重新登录')
      expect(requestErrorStatus(error)).toBe(401)
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(sessionExpiredListener).toHaveBeenCalledTimes(1)
  })

  it('treats an authenticated PassAuth account response as a successful refresh', async () => {
    const sessionExpiredListener = vi.fn()
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ account: { username: 'junyu' } }), { status: 200 }))

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(fetch).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/me',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(sessionExpiredListener).not.toHaveBeenCalled()
  })

  it('dispatches session expiration when PassAuth returns no account', async () => {
    const sessionExpiredListener = vi.fn()
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ account: null }), { status: 200 }))

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(sessionExpiredListener).toHaveBeenCalledTimes(1)
  })

  it('does not force logout for transient PassAuth refresh failures', async () => {
    const sessionExpiredListener = vi.fn()
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ message: 'bad gateway' }), { status: 502 }))

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(sessionExpiredListener).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith('PassAuth session refresh failed with status 502; will retry.')
  })
})
