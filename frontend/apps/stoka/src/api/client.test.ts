// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

function restoreObjectUrlMethods() {
  if (createObjectUrlDescriptor) {
    Object.defineProperty(URL, 'createObjectURL', createObjectUrlDescriptor)
  } else {
    delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL
  }

  if (revokeObjectUrlDescriptor) {
    Object.defineProperty(URL, 'revokeObjectURL', revokeObjectUrlDescriptor)
  } else {
    delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL
  }
}

function stubObjectUrl(url = 'blob:stoka-template') {
  const createObjectURL = vi.fn(() => url)
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

function response(body: BodyInit, status = 200, contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  return new Response(body, {
    status,
    headers: { 'Content-Type': contentType },
  })
}

describe('apiUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
    restoreObjectUrlMethods()
    document.body.innerHTML = ''
  })

  it('uses the module-prefixed Stoka API path by default', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    vi.resetModules()

    const { apiUrl } = await import('./client')

    expect(apiUrl('/api/inventories/template')).toBe('/stoka/api/inventories/template')
  })

  it('maps Stoka API routes to the configured production prefix', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/stoka/api')
    vi.resetModules()

    const { apiUrl } = await import('./client')

    expect(apiUrl('/api/inventories/template')).toBe('/stoka/api/inventories/template')
  })
})

describe('downloadXlsx', () => {
  it('downloads a template through authenticated fetch and a temporary object URL', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/stoka/api')
    vi.resetModules()
    const fetchMock = vi.fn(async () => response(new Blob(['xlsx-bytes'])))
    const clickMock = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const { createObjectURL, revokeObjectURL } = stubObjectUrl('blob:template')
    vi.stubGlobal('fetch', fetchMock)

    const { downloadXlsx } = await import('./client')

    await downloadXlsx('/api/inventories/template', 'stoka-inventory-template.xlsx')

    expect(fetchMock).toHaveBeenCalledWith('/stoka/api/inventories/template', { credentials: 'include' })
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(clickMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:template')
    expect(document.querySelector('a[download="stoka-inventory-template.xlsx"]')).not.toBeInTheDocument()
  })

  it('throws a request error with the JSON message when the download fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response(JSON.stringify({ message: '没有模板下载权限' }), 403, 'application/json')),
    )

    const { downloadXlsx } = await import('./client')

    await expect(downloadXlsx('/api/inventories/template', 'stoka-inventory-template.xlsx')).rejects.toMatchObject({
      message: '没有模板下载权限',
      status: 403,
    })
  })

  it('throws a request error with a text body when the failed response is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response('模板生成失败', 500, 'text/plain')),
    )

    const { downloadXlsx } = await import('./client')

    await expect(downloadXlsx('/api/inventories/template', 'stoka-inventory-template.xlsx')).rejects.toMatchObject({
      message: '模板生成失败',
      status: 500,
    })
  })
})
