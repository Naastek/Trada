import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadDocumentBundle,
  downloadDocumentPdf,
  refreshPassAuthSession,
  requestErrorStatus,
  requestJson,
  revokePassAuthSession,
  SESSION_EXPIRED_EVENT,
} from './client'

const multiVehicleDeliveryExportUnsupportedMessage =
  '服务端版本过旧或不支持多车送货单导出，已中止导出，请联系管理员更新后重试'

const documentPdfRequest = {
  draft: {} as Parameters<typeof downloadDocumentPdf>[0]['draft'],
  side: 'delivery' as const,
  signatureLayers: { pickup: [], delivery: [] },
}

function mockPdfDownload() {
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  const originalCreateElement = document.createElement.bind(document)
  let downloadAnchor: HTMLAnchorElement | null = null

  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const element = originalCreateElement(tagName)

    if (tagName.toLowerCase() === 'a') {
      downloadAnchor = element as HTMLAnchorElement
    }

    return element
  }) as typeof document.createElement)
  if (!URL.createObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => '' })
  }
  if (!URL.revokeObjectURL) {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
  }
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:formdesk-pdf')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

  return { anchorClick, getDownloadAnchor: () => downloadAnchor }
}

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

  it.each([
    ['is missing', new Headers()],
    ['does not match', new Headers({ 'X-Formdesk-Delivery-Index': '0' })],
  ])('rejects a multi-vehicle delivery PDF when the compatibility header %s', async (_description, headers) => {
    const { anchorClick } = mockPdfDownload()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('pdf', { status: 200, headers }))

    await expect(downloadDocumentPdf({ ...documentPdfRequest, deliveryIndex: 1 })).rejects.toThrow(
      multiVehicleDeliveryExportUnsupportedMessage,
    )
    expect(anchorClick).not.toHaveBeenCalled()
  })

  it('downloads a multi-vehicle delivery PDF only after a matching compatibility header and preserves its filename', async () => {
    const { anchorClick, getDownloadAnchor } = mockPdfDownload()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('pdf', {
        status: 200,
        headers: {
          'Content-Disposition': "attachment; filename*=UTF-8''%E9%80%81%E8%B4%A7%E5%8D%95-%E8%8B%8F%E5%B7%9E-%E8%BD%A62-%E6%B2%AAA54321.pdf",
          'X-Formdesk-Delivery-Index': '1',
        },
      }),
    )

    await expect(downloadDocumentPdf({ ...documentPdfRequest, deliveryIndex: 1 })).resolves.toBeUndefined()

    expect(anchorClick).toHaveBeenCalledTimes(1)
    expect(getDownloadAnchor()).toHaveProperty('download', '送货单-苏州-车2-沪A54321.pdf')
  })

  it('downloads a multi-vehicle bundle once when the server confirms every delivery PDF', async () => {
    const { anchorClick, getDownloadAnchor } = mockPdfDownload()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('zip', {
        status: 200,
        headers: {
          'Content-Disposition': "attachment; filename*=UTF-8''%E5%88%B6%E5%8D%95%E5%AF%BC%E5%87%BA-%E5%A4%A9%E6%B4%A5-2026-04-27.zip",
          'X-Formdesk-Delivery-Count': '2',
        },
      }),
    )

    await expect(downloadDocumentBundle({
      draft: documentPdfRequest.draft,
      expectedDeliveryCount: 2,
      signatureLayers: documentPdfRequest.signatureLayers,
    })).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/document-export/pdf-bundle',
      expect.objectContaining({
        body: expect.stringContaining('"expectedDeliveryCount":2'),
        method: 'POST',
      }),
    )
    expect(anchorClick).toHaveBeenCalledTimes(1)
    expect(getDownloadAnchor()).toHaveProperty('download', '制单导出-天津-2026-04-27.zip')
  })

  it('does not download a bundle when the server delivery count differs', async () => {
    const { anchorClick } = mockPdfDownload()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('zip', { status: 200, headers: { 'X-Formdesk-Delivery-Count': '1' } }),
    )

    await expect(downloadDocumentBundle({
      draft: documentPdfRequest.draft,
      expectedDeliveryCount: 2,
      signatureLayers: documentPdfRequest.signatureLayers,
    })).rejects.toThrow('服务端返回的送货单数量不正确')
    expect(anchorClick).not.toHaveBeenCalled()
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

  it('rejects a non-success PassAuth logout response', async () => {
    vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ message: '退出失败' }), { status: 503 }))

    await expect(revokePassAuthSession()).rejects.toThrow('退出失败')
  })

  it('rejects a PassAuth logout network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network down'))

    await expect(revokePassAuthSession()).rejects.toThrow('network down')
  })
})
