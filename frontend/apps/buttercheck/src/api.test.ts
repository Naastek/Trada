import { describe, expect, it, vi } from 'vitest'

import { ApiError, BUTTERCHECK_WORKSPACE_INVALID_EVENT, buttercheckApi, protectedBlob, resolveResourceUrl } from './api'

describe('ButterCheck protected resources', () => {
  it('maps backend root API evidence paths into this app deployment prefix', () => {
    expect(resolveResourceUrl('/api/tasks/task-1/files/file-1/evidence/evidence-1')).toContain('/buttercheck/api/tasks/task-1/files/file-1/evidence/evidence-1')
  })

  it('refuses remote evidence addresses', () => {
    expect(() => resolveResourceUrl('https://example.test/evidence.png')).toThrow(ApiError)
  })

  it('does not treat a failed server-side session clear as success', async () => {
    const fetchMock = vi.fn(async () => new Response('failed', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(buttercheckApi.clearSession(1)).rejects.toBeInstanceOf(ApiError)
  })

  it('allows a page-exit clear to use a keepalive request', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await buttercheckApi.clearSession(9, { keepalive: true })
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'DELETE', keepalive: true, headers: expect.objectContaining({ 'X-Buttercheck-Generation': '9' }) }))
  })

  it('starts a new session only from the bootstrap generation it observed', async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) => { void args; return new Response(JSON.stringify({ actor: {}, tasks: [], sessionGeneration: 8 }), { status: 200 }) })
    vi.stubGlobal('fetch', fetchMock)
    await buttercheckApi.startSession(7)
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ expectedGeneration: 7 }) })
  })

  it('sends the active generation when loading protected evidence', async () => {
    const fetchMock = vi.fn(async () => new Response('image', { status: 200, headers: { 'Content-Type': 'image/png' } }))
    vi.stubGlobal('fetch', fetchMock)
    await protectedBlob('/api/tasks/task-1/files/file-1/evidence/e1', 12)
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: { 'X-Buttercheck-Generation': '12' } }))
  })

  it('only emits workspace invalidation for server-declared generation failures', async () => {
    const invalid = vi.fn()
    window.addEventListener(BUTTERCHECK_WORKSPACE_INVALID_EVENT, invalid)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '当前核对页面已失效，请重新开始' }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '修订版本已更新' }), { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(buttercheckApi.task('task-1', 3)).rejects.toBeInstanceOf(ApiError)
    await expect(buttercheckApi.task('task-1', 3)).rejects.toBeInstanceOf(ApiError)
    expect(invalid).toHaveBeenCalledTimes(1)
    window.removeEventListener(BUTTERCHECK_WORKSPACE_INVALID_EVENT, invalid)
  })
})
