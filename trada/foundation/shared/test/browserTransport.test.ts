import { afterEach, describe, expect, it, vi } from 'vitest'

import { createBrowserTransport, requestErrorStatus } from '../src/browserTransport'

describe('browser transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps only /api paths, includes credentials, and preserves caller headers', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const transport = createBrowserTransport({ apiBasePath: '/trada/expenses/api', fetchImpl })

    await expect(transport.requestJson<{ ok: boolean }>('/api/rules', {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
      headers: { 'X-Request-Id': 'request-1' },
    })).resolves.toEqual({ ok: true })

    expect(fetchImpl).toHaveBeenCalledWith('/trada/expenses/api/rules', expect.objectContaining({ credentials: 'include' }))
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit
    const headers = new Headers(init.headers)
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('x-request-id')).toBe('request-1')
    expect(transport.apiUrl('/api?include=archived')).toBe('/trada/expenses/api?include=archived')
    expect(transport.apiUrl('/api#latest')).toBe('/trada/expenses/api#latest')
    expect(transport.apiUrl('/trada/passauth/api/auth/me')).toBe('/trada/passauth/api/auth/me')
    expect(transport.apiUrl('/apiary')).toBe('/apiary')
  })

  it('leaves non-JSON request bodies to the browser while still adding JSON headers for JSON strings', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const transport = createBrowserTransport({ apiBasePath: '/trada/expenses/api', fetchImpl, jsonContentType: 'always' })
    const form = new FormData()
    form.append('file', new Blob(['invoice']), 'invoice.pdf')

    await transport.requestJson('/api/upload', { method: 'POST', body: form })
    await transport.requestJson('/api/blob', { method: 'POST', body: new Blob(['invoice']) })
    await transport.requestJson('/api/search', { method: 'POST', body: new URLSearchParams({ page: '1' }) })
    await transport.requestJson('/api/buffer', { method: 'POST', body: new Uint8Array([1, 2]).buffer })
    await transport.requestJson('/api/json', { method: 'POST', body: JSON.stringify({ ok: true }) })

    for (const callIndex of [0, 1, 2, 3]) {
      const init = fetchImpl.mock.calls[callIndex]?.[1] as RequestInit
      expect(new Headers(init.headers).get('content-type')).toBeNull()
    }
    expect(new Headers((fetchImpl.mock.calls[4]?.[1] as RequestInit).headers).get('content-type')).toBe('application/json')
  })

  it('returns undefined for a successful HEAD or 204 response', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const transport = createBrowserTransport({ apiBasePath: '/trada/expenses/api', fetchImpl })

    await expect(transport.requestJson<void>('/api/health', { method: 'HEAD' })).resolves.toBeUndefined()
    await expect(transport.requestJson<void>('/api/upload', { method: 'POST' })).resolves.toBeUndefined()
  })

  it('keeps response status, uses a non-JSON fallback, and only ignores a precise logout pathname', async () => {
    const onSessionExpired = vi.fn()
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('upstream unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '需要重新登录' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '退出失败' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '目标会话已过期' }), { status: 401 }))
    const transport = createBrowserTransport({ apiBasePath: '/trada/formdesk/api', fetchImpl, onSessionExpired })

    const nonJsonError = await transport.requestJson('/api/bootstrap').catch((error: unknown) => error)
    expect(nonJsonError).toMatchObject({ message: '请求失败', status: 503 })
    expect(requestErrorStatus(nonJsonError)).toBe(503)
    await expect(transport.requestJson('/api/bootstrap')).rejects.toMatchObject({ message: '需要重新登录', status: 401 })
    await expect(transport.requestJson('/auth/logout?next=/api')).rejects.toMatchObject({ message: '退出失败', status: 401 })
    await expect(transport.requestJson('/api/bootstrap?target=/auth/logout')).rejects.toMatchObject({ message: '目标会话已过期', status: 401 })

    expect(onSessionExpired).toHaveBeenCalledTimes(2)
  })

  it('still reports a 401 when a caller has replaced global URL with a non-constructor mock', async () => {
    const onSessionExpired = vi.fn()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: '需要重新登录' }), { status: 401 }))
    const transport = createBrowserTransport({ apiBasePath: '/trada/seal/api', fetchImpl, onSessionExpired })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:mock' })

    await expect(transport.requestJson('/api/bootstrap')).rejects.toMatchObject({ status: 401 })
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })
})
