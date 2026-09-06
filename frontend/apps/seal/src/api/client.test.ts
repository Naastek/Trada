import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('Seal API client URLs', () => {
  it('uses the Trada public API prefix by default for file URLs', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    vi.resetModules()

    const { casePdfUrl, assetImageUrl } = await import('./client')

    expect(casePdfUrl('case-1', '2026-06-18T00:00:00.000Z')).toBe(
      '/trada/seal/api/cases/case-1/pdf?v=2026-06-18T00%3A00%3A00.000Z',
    )
    expect(assetImageUrl('asset-1')).toBe('/trada/seal/api/assets/asset-1/image')
  })

  it('maps legacy module-prefixed Seal API paths to the configured Trada prefix', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/trada/seal/api')
    vi.resetModules()

    const { requestJson } = await import('./client')
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestJson('/seal/api/bootstrap')).resolves.toEqual({ ok: true })

    expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/bootstrap', expect.objectContaining({ credentials: 'include' }))
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('content-type')).toBe('application/json')
  })

  it('does not rewrite a non-API legacy-looking Seal path', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { requestJson } = await import('./client')

    await requestJson('/seal/apiary')

    expect(fetchMock).toHaveBeenCalledWith('/seal/apiary', expect.objectContaining({ credentials: 'include' }))
  })

  it('keeps concise actionable business errors while hiding server implementation failures', async () => {
    const { requestErrorMessage } = await import('./client')

    expect(requestErrorMessage(
      Object.assign(new Error('该飞书批次正在批量归档，请稍后重试'), { status: 409 }),
      '批量归档失败',
    )).toBe('该飞书批次正在批量归档，请稍后重试')
    expect(requestErrorMessage(
      Object.assign(new Error('Error: SQLITE_BUSY at /private/runtime'), { status: 500 }),
      '批量归档失败',
    )).toBe('批量归档失败')
    expect(requestErrorMessage(
      Object.assign(new Error('合同文件仅支持 PDF、Word 或 PNG/JPEG 图片'), { status: 400 }),
      '合同文件上传失败。',
    )).toBe('合同文件仅支持 PDF、Word 或 PNG/JPEG 图片')
  })

  it.each(['文件保存失败：/srv/private/contracts/demo.pdf', '文件保存失败：C:\\private\\foo.pdf', '保存失败：SQLITE_CONSTRAINT', '保存失败：SQLSTATE 23505', '保存失败：ECONNRESET', '保存失败：TypeError: internal detail'])('hides mixed Chinese technical error detail: %s', async (message) => {
    const { requestErrorMessage } = await import('./client')
    expect(requestErrorMessage(new Error(message), '保存失败，请重试。')).toBe('保存失败，请重试。')
  })

  it('treats an authenticated PassAuth account response as a successful refresh', async () => {
    vi.resetModules()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ account: { username: 'junyu' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const sessionExpiredListener = vi.fn()
    const { refreshPassAuthSession, SESSION_EXPIRED_EVENT } = await import('./client')
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/me',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(sessionExpiredListener).not.toHaveBeenCalled()
  })

  it('dispatches session expiration when PassAuth returns no account', async () => {
    vi.resetModules()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ account: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })))
    const sessionExpiredListener = vi.fn()
    const { refreshPassAuthSession, SESSION_EXPIRED_EVENT } = await import('./client')
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(sessionExpiredListener).toHaveBeenCalledTimes(1)
  })

  it('does not force logout for transient PassAuth refresh failures', async () => {
    vi.resetModules()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'bad gateway' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    })))
    const sessionExpiredListener = vi.fn()
    const { refreshPassAuthSession, SESSION_EXPIRED_EVENT } = await import('./client')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)

    try {
      await refreshPassAuthSession()
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener)
    }

    expect(sessionExpiredListener).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith('PassAuth session refresh failed with status 502; will retry.')
  })

  it('rejects non-2xx PassAuth logout responses', async () => {
    vi.resetModules()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'PassAuth 退出失败' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })))
    const { revokePassAuthSession } = await import('./client')

    await expect(revokePassAuthSession()).rejects.toMatchObject({
      message: 'PassAuth 退出失败',
      status: 503,
    })
  })
})
