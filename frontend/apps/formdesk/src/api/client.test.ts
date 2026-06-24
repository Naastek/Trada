import { afterEach, describe, expect, it, vi } from 'vitest'

import { requestErrorStatus, requestJson, SESSION_EXPIRED_EVENT } from './client'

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
})
