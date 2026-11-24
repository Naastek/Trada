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
  const createObjectURL = vi.fn<(object: Blob) => string>(() => url)
  const revokeObjectURL = vi.fn<(url: string) => void>()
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

    expect(apiUrl('/api/customer-orders/template')).toBe('/trada/stoka/api/customer-orders/template')
  })

  it('maps Stoka API routes to the configured production prefix', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/trada/stoka/api')
    vi.resetModules()

    const { apiUrl } = await import('./client')

    expect(apiUrl('/api/customer-orders/template')).toBe('/trada/stoka/api/customer-orders/template')
  })
})

describe('downloadXlsx', () => {
  it('downloads a template through authenticated fetch and a temporary object URL', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/trada/stoka/api')
    vi.resetModules()
    const fetchMock = vi.fn(async () => response(new TextEncoder().encode('xlsx-bytes')))
    const clickMock = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const { createObjectURL, revokeObjectURL } = stubObjectUrl('blob:template')
    vi.stubGlobal('fetch', fetchMock)

    const { downloadXlsx } = await import('./client')

    await downloadXlsx('/api/customer-orders/template', 'stoka-customer-order-template.xlsx')

    expect(fetchMock).toHaveBeenCalledWith('/trada/stoka/api/customer-orders/template', {
      credentials: 'include',
      headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json' },
    })
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const downloadedBlob = createObjectURL.mock.calls[0]?.[0]
    expect(downloadedBlob?.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    await expect(downloadedBlob?.text()).resolves.toBe('xlsx-bytes')
    expect(clickMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:template')
    expect(document.querySelector('a[download="stoka-customer-order-template.xlsx"]')).not.toBeInTheDocument()
  })

  it('throws a request error with the JSON message when the download fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response(JSON.stringify({ message: '没有模板下载权限' }), 403, 'application/json')),
    )

    const { downloadXlsx } = await import('./client')

    await expect(downloadXlsx('/api/customer-orders/template', 'stoka-customer-order-template.xlsx')).rejects.toMatchObject({
      message: '没有模板下载权限',
      status: 403,
    })
  })

  it('preserves a plain-text business message when the download fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response('模板生成失败', 500, 'text/plain')),
    )

    const { downloadXlsx } = await import('./client')

    await expect(downloadXlsx('/api/customer-orders/template', 'stoka-customer-order-template.xlsx')).rejects.toMatchObject({
      message: '模板生成失败',
      status: 500,
    })
  })
  it('hides proxy markup and browser errors while preserving the HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('<html>502 网关错误</html>', 502, 'text/html')))
    const { downloadXlsx, requestErrorMessage } = await import('./client')

    await expect(downloadXlsx('/api/customer-orders/template', 'orders.xlsx')).rejects.toMatchObject({
      message: '下载失败',
      status: 502,
    })
    expect(requestErrorMessage(new TypeError('Failed to fetch'), '趋势加载失败')).toBe('趋势加载失败')
  })
})

describe('requestJson data change events', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('emits a Stoka data changed event for a committed Feishu synchronization', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      row: { id: 'INV-001' },
      calculation: { calculationRunId: 'RUN-123' },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const events: CustomEvent[] = []
    const { requestJson, STOKA_DATA_CHANGED_EVENT } = await import('./client')
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, (event) => events.push(event as CustomEvent))

    await requestJson('/api/feishu-inventory/confirm', { method: 'POST', body: JSON.stringify({}) })

    expect(events).toHaveLength(1)
    expect(events[0].detail).toMatchObject({ calculationRunId: 'RUN-123' })
    expect(events[0].detail.changedAt).toEqual(expect.any(String))
  })

  it('does not emit data changed events for GET responses or import previews', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      calculation: { calculationRunId: 'RUN-IGNORED' },
      rows: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const events: CustomEvent[] = []
    const { requestJson, STOKA_DATA_CHANGED_EVENT } = await import('./client')
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, (event) => events.push(event as CustomEvent))

    await requestJson('/api/coverage/overview')
    await requestJson('/api/inventories/import/preview', { method: 'POST', body: new FormData() })
    await requestJson('/api/parameters/x', { method: 'PATCH', body: '{}' })
    await requestJson('/api/plan-amplifications', { method: 'PATCH', body: '{}' })

    expect(events).toHaveLength(0)
  })

  it('preserves the restore re-auth contract and emits its dedicated hard-gate event', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
      message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
      reauthRequired: true,
    }), {
      status: 423,
      headers: { 'Content-Type': 'application/json' },
    })))
    const reauthListener = vi.fn()
    const {
      requestJson,
      RESTORE_REAUTH_REQUIRED_EVENT,
    } = await import('./client')
    window.addEventListener(RESTORE_REAUTH_REQUIRED_EVENT, reauthListener)

    try {
      await expect(requestJson('/api/backups', { method: 'POST' })).rejects.toMatchObject({
        code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
        message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
        reauthRequired: true,
        status: 423,
      })
    } finally {
      window.removeEventListener(RESTORE_REAUTH_REQUIRED_EVENT, reauthListener)
    }

    expect(reauthListener).toHaveBeenCalledTimes(1)
  })
})

describe('refreshPassAuthSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('treats an authenticated PassAuth account response as a successful refresh', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ account: { username: 'planner' } }), {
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
})

describe('owned operational reads and logout', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('does not turn an optional 500 response into an empty successful list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '日志服务异常' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })))
    const { optionalRows } = await import('./client')

    await expect(optionalRows('/api/operation-logs')).rejects.toMatchObject({
      message: '日志服务异常',
      status: 500,
    })
  })

  it('encodes object-scoped operation-log filters together', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/api')
    vi.resetModules()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rows: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const client = await import('./client')
    const fetchOperationLogs = (client as typeof client & {
      fetchOperationLogs?: (filter: { objectType: string; objectId: string }) => Promise<unknown[]>
    }).fetchOperationLogs

    expect(fetchOperationLogs).toEqual(expect.any(Function))
    await fetchOperationLogs?.({ objectType: 'customer_order', objectId: 'ORDER / 001' })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs?objectType=customer_order&objectId=ORDER+%2F+001',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('loads the current actor choices and encodes an actor filter', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/api')
    vi.resetModules()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rows: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchOperationLogActors, fetchOperationLogs } = await import('./client')

    await fetchOperationLogActors()
    await fetchOperationLogs({ actor: 'platform:AUTH / 001' })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/operation-logs/actors',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/operation-logs?actor=platform%3AAUTH+%2F+001',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('rejects PassAuth logout failures instead of reporting success', async () => {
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
