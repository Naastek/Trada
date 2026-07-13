import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules() })

describe('FapiaoRule API client', () => {
  it('maps /api requests to the Trada FapiaoRule API base', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { requestJson } = await import('./client')
    await expect(requestJson('/api/rules/state')).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith('/trada/fapiaorule/api/rules/state', expect.objectContaining({ credentials: 'include' }))
  })

  it('dispatches the session-expiry event for 401 API responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })))
    const listener = vi.fn()
    const { requestJson, SESSION_EXPIRED_EVENT } = await import('./client')
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    try { await expect(requestJson('/api/rules/state')).rejects.toMatchObject({ message: '请先登录 PassAuth', status: 401 }) }
    finally { window.removeEventListener(SESSION_EXPIRED_EVENT, listener) }
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
