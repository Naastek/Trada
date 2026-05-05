// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createModuleConnectionDiagnostics } from '../../server/moduleAdminClient'

describe('module connection diagnostics', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('checks token-protected module health without requesting a business profile', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const diagnostics = await createModuleConnectionDiagnostics({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      stokaBaseUrl: '',
      internalToken: 'internal-secret',
    })()

    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8791/internal/platform/health', {
      headers: { 'x-trada-internal-token': 'internal-secret' },
    })
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/profile'), expect.anything())
    expect(diagnostics[0]).toMatchObject({
      moduleKey: 'formdesk',
      status: 'ok',
      errorCategory: null,
      message: '连接正常',
    })
  })

  it('does not expose raw module response messages or connection errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'failed with internal-secret at /var/lib/db' }), { status: 500 }))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED http://token@example.test/internal/platform'))
    vi.stubGlobal('fetch', fetchMock)

    const diagnostics = await createModuleConnectionDiagnostics({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      stokaBaseUrl: 'http://127.0.0.1:3000/internal/platform',
      internalToken: 'internal-secret',
    })()

    expect(diagnostics[0]).toMatchObject({
      moduleKey: 'formdesk',
      status: 'module_error',
      message: '模块内部健康检查返回错误',
    })
    expect(diagnostics[1]).toMatchObject({
      moduleKey: 'stoka',
      status: 'connection',
      message: '模块内部健康检查连接失败',
    })
    expect(JSON.stringify(diagnostics)).not.toContain('internal-secret')
    expect(JSON.stringify(diagnostics)).not.toContain('/var/lib/db')
    expect(JSON.stringify(diagnostics)).not.toContain('token@example')
  })
})
