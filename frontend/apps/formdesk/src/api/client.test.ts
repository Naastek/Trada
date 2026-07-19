import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadDocumentPdf,
  downloadDocumentPdfs,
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
  const downloadAnchors: HTMLAnchorElement[] = []

  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const element = originalCreateElement(tagName)

    if (tagName.toLowerCase() === 'a') {
      downloadAnchor = element as HTMLAnchorElement
      downloadAnchors.push(downloadAnchor)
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

  return { anchorClick, getDownloadAnchor: () => downloadAnchor, getDownloadAnchors: () => downloadAnchors }
}

function mockDirectoryExport(existingFilenames: string[] = []) {
  const filenames = new Set(existingFilenames)
  const createdFilenames: string[] = []
  const writtenBlobs: Blob[] = []
  const getFileHandle = vi.fn(async (filename: string, options?: { create?: boolean }) => {
    if (!options?.create) {
      if (filenames.has(filename)) {
        return {} as FileSystemFileHandle
      }
      throw new DOMException('File does not exist', 'NotFoundError')
    }

    filenames.add(filename)
    createdFilenames.push(filename)
    return {
      createWritable: vi.fn(async () => ({
        close: vi.fn(async () => undefined),
        write: vi.fn(async (blob: Blob) => {
          writtenBlobs.push(blob)
        }),
      })),
    } as unknown as FileSystemFileHandle
  })
  const showDirectoryPicker = vi.fn(async () => ({ getFileHandle }) as unknown as FileSystemDirectoryHandle)
  vi.stubGlobal('showDirectoryPicker', showDirectoryPicker)

  return { createdFilenames, getFileHandle, showDirectoryPicker, writtenBlobs }
}

describe('FormDesk API client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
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

  it('chooses a folder before preparing and writing one pickup PDF plus every indexed delivery PDF', async () => {
    const { anchorClick } = mockPdfDownload()
    const { createdFilenames, showDirectoryPicker, writtenBlobs } = mockDirectoryExport()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const payload = JSON.parse(String(init?.body)) as { deliveryIndex?: number }
      const isDelivery = String(url).endsWith('/delivery')
      const index = payload.deliveryIndex
      const filename = isDelivery ? `delivery-${index}.pdf` : 'pickup.pdf'
      return new Response('pdf', {
        status: 200,
        headers: {
          'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
          ...(typeof index === 'number' ? { 'X-Formdesk-Delivery-Index': String(index) } : {}),
        },
      })
    })

    await expect(downloadDocumentPdfs([
      { ...documentPdfRequest, side: 'pickup' },
      { ...documentPdfRequest, deliveryIndex: 0 },
      { ...documentPdfRequest, deliveryIndex: 1 },
    ])).resolves.toBeUndefined()

    expect(showDirectoryPicker).toHaveBeenCalledWith({ id: 'formdesk-pdf-export', mode: 'readwrite' })
    expect(showDirectoryPicker.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(anchorClick).not.toHaveBeenCalled()
    expect(createdFilenames).toEqual([
      'pickup.pdf',
      'delivery-0.pdf',
      'delivery-1.pdf',
    ])
    expect(writtenBlobs).toHaveLength(3)
  })

  it('does not write any files when one prepared delivery PDF has the wrong index', async () => {
    const { anchorClick } = mockPdfDownload()
    const { createdFilenames, writtenBlobs } = mockDirectoryExport()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { deliveryIndex?: number }
      return new Response('pdf', {
        status: 200,
        headers: typeof payload.deliveryIndex === 'number'
          ? { 'X-Formdesk-Delivery-Index': payload.deliveryIndex === 1 ? '0' : String(payload.deliveryIndex) }
          : {},
      })
    })

    await expect(downloadDocumentPdfs([
      { ...documentPdfRequest, side: 'pickup' },
      { ...documentPdfRequest, deliveryIndex: 0 },
      { ...documentPdfRequest, deliveryIndex: 1 },
    ])).rejects.toThrow(multiVehicleDeliveryExportUnsupportedMessage)
    expect(anchorClick).not.toHaveBeenCalled()
    expect(createdFilenames).toEqual([])
    expect(writtenBlobs).toEqual([])
  })

  it('uses a non-conflicting filename instead of overwriting an existing exported PDF', async () => {
    const { createdFilenames } = mockDirectoryExport(['送货单.pdf'])
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('pdf', { status: 200 }))

    await downloadDocumentPdfs([documentPdfRequest])

    expect(createdFilenames).toEqual(['送货单 (2).pdf'])
  })

  it('rejects before requesting PDFs when the browser cannot write multiple files to a selected folder', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')

    await expect(downloadDocumentPdfs([documentPdfRequest])).rejects.toThrow(
      '当前浏览器不支持同时导出多个 PDF，请使用最新版 Chrome 或 Edge 后重试',
    )
    expect(fetchMock).not.toHaveBeenCalled()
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
