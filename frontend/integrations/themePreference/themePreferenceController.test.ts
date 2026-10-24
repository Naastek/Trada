import { describe, expect, it, vi } from 'vitest'
import { createThemePreferenceController, THEME_CACHE_PREFIX } from './themePreferenceController'

type Theme = 'turquoise' | 'indigo' | 'terracotta' | 'graphite'
const ok = (theme: Theme, revision = 0) => Response.json({ theme, revision })
const failure = (status = 500) => new Response(null, { status })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function settled() { await new Promise((resolve) => setTimeout(resolve, 0)) }
function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { items.set(key, value) }),
    removeItem: vi.fn((key: string) => { items.delete(key) }),
    clear: vi.fn(() => items.clear()),
    key: vi.fn((index: number) => [...items.keys()][index] ?? null),
    get length() { return items.size },
  } as Storage
}
function versionedServerWithDelayedFirstPut() {
  let theme: Theme = 'turquoise'
  let revision = 0
  let writes = 0
  let firstCommit: (() => Response) | null = null
  const firstResponse = deferred<Response>()
  const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Promise.resolve(ok(theme, revision))
    writes++
    const expected = Number((init.headers as Record<string, string>)['X-Trada-Theme-Revision'])
    const selected = JSON.parse(String(init.body)).theme as Theme
    const commit = () => {
      if (expected !== revision) return Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 })
      theme = selected
      revision++
      return ok(theme, revision)
    }
    if (writes === 1) { firstCommit = commit; return firstResponse.promise }
    return Promise.resolve(commit())
  }) as unknown as typeof fetch
  return {
    fetchImpl,
    finishFirst() {
      if (!firstCommit) throw new Error('first PUT was not sent')
      const response = firstCommit()
      firstResponse.resolve(response)
      return response
    },
    snapshot: () => ({ theme, revision, writes }),
  }
}

describe('account theme preference controller', () => {
  it('keeps authenticated workspace pending until a bounded server GET succeeds and scopes cache', async () => {
    const response = deferred<Response>()
    const fetchImpl = vi.fn(() => response.promise) as unknown as typeof fetch
    const storage = memoryStorage()
    storage.setItem('trada.theme', 'graphite')
    storage.setItem(`${THEME_CACHE_PREFIX}other`, JSON.stringify({ version: 1, theme: 'terracotta' }))
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    subject.start()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', ready: false })
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/preferences\/theme$/), expect.objectContaining({ credentials: 'include', cache: 'no-store', method: 'GET', signal: expect.any(AbortSignal), headers: expect.objectContaining({ 'X-Trada-Expected-Account': 'actor' }) }))
    response.resolve(ok('indigo'))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'indigo', ready: true, revisionKnown: true })
    expect(storage.getItem(`${THEME_CACHE_PREFIX}actor`)).toBe(JSON.stringify({ version: 1, theme: 'indigo' }))
    expect(storage.getItem(`${THEME_CACHE_PREFIX}other`)).toBe(JSON.stringify({ version: 1, theme: 'terracotta' }))
    subject.dispose()
  })

  it('uses only valid actor cache on ordinary GET failure and retries from the server', async () => {
    const storage = memoryStorage()
    storage.setItem(`${THEME_CACHE_PREFIX}actor`, JSON.stringify({ version: 1, theme: 'terracotta' }))
    const fetchImpl = vi.fn().mockResolvedValueOnce(failure()).mockResolvedValueOnce(ok('graphite')) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    subject.start()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'terracotta', ready: true, revisionKnown: false, error: expect.stringContaining('重试') })
    subject.select('indigo')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    subject.retry()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', error: null })
    subject.dispose()
  })

  it('ignores damaged cache and never reads, writes, GETs or PUTs in preview', async () => {
    const storage = memoryStorage()
    storage.setItem(`${THEME_CACHE_PREFIX}actor`, JSON.stringify({ version: 3, theme: 'indigo' }))
    const fetchImpl = vi.fn().mockResolvedValue(failure()) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    subject.start()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', ready: true })
    subject.dispose()
    vi.mocked(storage.getItem).mockClear()
    vi.mocked(storage.setItem).mockClear()
    vi.mocked(fetchImpl).mockClear()
    const preview = createThemePreferenceController({ authUserId: 'preview-target', preview: true, fetchImpl, storage })
    preview.start()
    preview.select('graphite')
    preview.retry()
    await preview.refresh()
    expect(preview.snapshot()).toMatchObject({ theme: 'turquoise', ready: true })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    preview.dispose()
  })

  it('serializes PUTs, coalesces unsent choices, and keeps latest optimistic preview', async () => {
    const firstPut = deferred<Response>()
    const secondPut = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise')).mockImplementationOnce(() => firstPut.promise).mockImplementationOnce(() => secondPut.promise) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    subject.select('terracotta')
    subject.select('graphite')
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', saving: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    firstPut.resolve(ok('indigo', 1))
    await settled()
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(vi.mocked(fetchImpl).mock.calls[2][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ theme: 'graphite' }), headers: expect.objectContaining({ 'X-Trada-Expected-Account': 'actor', 'X-Trada-Theme-Revision': '1' }) })
    expect(vi.mocked(fetchImpl).mock.calls[2][1]).not.toHaveProperty('signal')
    expect(vi.mocked(fetchImpl).mock.calls[1][1]).toMatchObject({ headers: expect.objectContaining({ 'X-Trada-Theme-Revision': '0' }) })
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', saving: true })
    secondPut.resolve(ok('graphite', 2))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', saving: false, error: null })
    subject.dispose()
  })

  it('rolls back to the last confirmed PUT on final failure, then retries failed choice', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise')).mockResolvedValueOnce(ok('indigo', 1)).mockResolvedValueOnce(failure(403)).mockResolvedValueOnce(ok('terracotta', 2)) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    await settled()
    subject.select('terracotta')
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'indigo', saving: false, error: expect.stringContaining('保存未被接受') })
    subject.retry()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'terracotta', error: null })
    subject.dispose()
  })

  it('does not let an older PUT failure cancel a newer queued choice', async () => {
    const firstPut = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise')).mockImplementationOnce(() => firstPut.promise).mockResolvedValueOnce(ok('terracotta')) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    subject.select('terracotta')
    firstPut.resolve(failure(400))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'terracotta', saving: false, error: null })
    subject.dispose()
  })

  it('treats an interrupted PUT as unknown, stops the queued write, and retries by GET', async () => {
    const put = deferred<Response>()
    const storage = memoryStorage()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise')).mockImplementationOnce(() => put.promise).mockResolvedValueOnce(ok('indigo')) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    subject.start()
    await settled()
    subject.select('indigo')
    subject.select('terracotta')
    put.reject(new TypeError('connection lost after request was sent'))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'terracotta', uncertain: true, saving: false, error: expect.stringContaining('无法确认') })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(storage.getItem(`${THEME_CACHE_PREFIX}actor`)).toBe(JSON.stringify({ version: 1, theme: 'turquoise' }))
    subject.select('graphite')
    await subject.refresh()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    subject.retry()
    await settled()
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(vi.mocked(fetchImpl).mock.calls[2][1]).toMatchObject({ method: 'GET' })
    expect(subject.snapshot()).toMatchObject({ theme: 'indigo', uncertain: false, error: null })
    subject.dispose()
  })

  it.each([failure(500), Response.json({ unexpected: true })])('does not claim rollback after an ambiguous HTTP result', async (result) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise')).mockResolvedValueOnce(result) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('graphite')
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', uncertain: true, error: expect.stringContaining('重新读取') })
    subject.dispose()
  })

  it('rereads after 409 and drops queued clicks instead of overwriting a newer device value', async () => {
    const conflict = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise', 0)).mockImplementationOnce(() => conflict.promise)
      .mockResolvedValueOnce(ok('graphite', 1)) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    subject.select('terracotta')
    conflict.resolve(Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 }))
    await settled()
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(vi.mocked(fetchImpl).mock.calls[2][1]).toMatchObject({ method: 'GET' })
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', revisionKnown: true, uncertain: false,
      error: expect.stringContaining('其他位置更新') })
    subject.dispose()
  })

  it('uses CAS so a disconnected old PUT cannot overwrite a later confirmed choice', async () => {
    let serverTheme: Theme = 'turquoise'
    let serverRevision = 0
    let oldCommit: (() => Response) | null = null
    let writes = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
      if (init.method === 'GET') return Promise.resolve(ok(serverTheme, serverRevision))
      writes++
      const headers = init.headers as Record<string, string>
      const expected = Number(headers['X-Trada-Theme-Revision'])
      const choice = JSON.parse(String(init.body)).theme as Theme
      const commit = () => {
        if (expected !== serverRevision) return Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 })
        serverTheme = choice
        serverRevision++
        return ok(serverTheme, serverRevision)
      }
      if (writes === 1) {
        oldCommit = commit
        return Promise.reject(new TypeError('response connection dropped'))
      }
      return Promise.resolve(commit())
    }) as unknown as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    await settled()
    expect(subject.snapshot().uncertain).toBe(true)
    subject.retry()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', revisionKnown: true, uncertain: false })
    subject.select('graphite')
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'graphite', uncertain: false })
    expect(serverRevision).toBe(1)
    expect(oldCommit).not.toBeNull()
    const lateResponse = oldCommit!()
    expect(lateResponse.status).toBe(409)
    expect(serverTheme).toBe('graphite')
    expect(serverRevision).toBe(1)
    expect(writes).toBe(2)
    subject.dispose()
  })

  it('does not allow a PUT after a GET with an invalid server revision', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: -1 })) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    expect(subject.snapshot()).toMatchObject({ ready: true, revisionKnown: false, error: expect.stringContaining('重试') })
    subject.select('graphite')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    subject.dispose()
  })

  it('rejects old GET and old failure after newer selection, and ignores completion after unmount', async () => {
    const staleRefresh = deferred<Response>()
    const put = deferred<Response>()
    let reads = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
      if (init.method === 'PUT') return put.promise
      return ++reads === 1 ? Promise.resolve(ok('turquoise')) : staleRefresh.promise
    }) as unknown as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    // A selection is only possible after initial read. A stale refresh can overlap a later selection.
    await settled()
    void subject.refresh()
    subject.select('indigo')
    staleRefresh.resolve(ok('terracotta'))
    await settled()
    expect(subject.snapshot().theme).toBe('indigo')
    subject.dispose()
    put.resolve(ok('indigo'))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', ready: false })
  })

  it('resets on 401 and prevents later responses from restoring a revoked theme', async () => {
    const onRevoked = vi.fn()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('indigo')).mockResolvedValueOnce(failure(401)) as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage(), onRevoked })
    subject.start()
    await settled()
    subject.select('graphite')
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', revoked: true, saving: false })
    expect(onRevoked).toHaveBeenCalledTimes(1)
    subject.select('terracotta')
    await subject.refresh()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    subject.dispose()
  })

  it('isolates a new actor from an old slow read and refuses cache content as server confirmation', async () => {
    const oldGet = deferred<Response>()
    const storage = memoryStorage()
    storage.setItem(`${THEME_CACHE_PREFIX}new`, JSON.stringify({ version: 1, theme: 'graphite' }))
    const fetchImpl = vi.fn().mockImplementationOnce(() => oldGet.promise).mockResolvedValueOnce(ok('terracotta')) as typeof fetch
    const oldActor = createThemePreferenceController({ authUserId: 'old', fetchImpl, storage })
    oldActor.start()
    oldActor.dispose()
    const newActor = createThemePreferenceController({ authUserId: 'new', fetchImpl, storage })
    newActor.start()
    await settled()
    oldGet.resolve(ok('indigo'))
    await settled()
    expect(oldActor.snapshot().theme).toBe('turquoise')
    expect(newActor.snapshot()).toMatchObject({ theme: 'terracotta', ready: true })
    newActor.dispose()
  })

  it('does not wait indefinitely for an old mounted PUT before a new same-actor GET', async () => {
    const oldPut = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise', 0)).mockImplementationOnce(() => oldPut.promise).mockResolvedValueOnce(ok('turquoise', 0)) as typeof fetch
    const storage = memoryStorage()
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    oldRoot.start()
    await settled()
    oldRoot.select('graphite')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage })
    newRoot.start()
    try {
      await settled()
      expect(fetchImpl).toHaveBeenCalledTimes(3)
      expect(newRoot.snapshot()).toMatchObject({ theme: 'turquoise', ready: true, revisionKnown: true })
    } finally {
      newRoot.dispose()
      oldPut.resolve(Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 }))
      await settled()
    }
  })

  it('lets a remount receive GET 401 while the old controller PUT is still pending', async () => {
    const oldPut = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise', 0)).mockImplementationOnce(() => oldPut.promise)
      .mockResolvedValueOnce(new Response(null, { status: 401 })) as typeof fetch
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    newRoot.start()
    try {
      await settled()
      expect(newRoot.snapshot()).toMatchObject({ ready: true, revoked: true, notifyRevocation: true })
    } finally {
      newRoot.dispose()
      oldPut.resolve(Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 }))
      await settled()
    }
  })

  it('rereads after an old mounted PUT succeeds, even when the new mount makes no selection', async () => {
    const oldPut = deferred<Response>()
    let serverTheme: Theme = 'turquoise'
    let serverRevision = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
      if (init.method === 'PUT') return oldPut.promise
      return Promise.resolve(ok(serverTheme, serverRevision))
    }) as unknown as typeof fetch
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    newRoot.start()
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'turquoise', ready: true })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    try {
      serverTheme = 'indigo'
      serverRevision = 1
      oldPut.resolve(ok('indigo', 1))
      await settled()
      expect(fetchImpl).toHaveBeenCalledTimes(4)
      expect(vi.mocked(fetchImpl).mock.calls[3][1]).toMatchObject({ method: 'GET' })
      expect(newRoot.snapshot()).toMatchObject({ theme: 'indigo', ready: true, revisionKnown: true })
    } finally { newRoot.dispose() }
  })

  it('ignores a stale new-mount GET after an old PUT settlement triggers a newer GET', async () => {
    const oldPut = deferred<Response>()
    const staleGet = deferred<Response>()
    let reads = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
      if (init.method === 'PUT') return oldPut.promise
      reads++
      if (reads === 1) return Promise.resolve(ok('turquoise', 0))
      if (reads === 2) return staleGet.promise
      return Promise.resolve(ok('indigo', 1))
    }) as unknown as typeof fetch
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    newRoot.start()
    oldPut.resolve(ok('indigo', 1))
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'indigo', ready: true })
    staleGet.resolve(ok('turquoise', 0))
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'indigo', ready: true })
    newRoot.dispose()
  })

  it('defers settlement refresh while the new controller has a PUT in flight', async () => {
    const oldPut = deferred<Response>()
    const newPut = deferred<Response>()
    let reads = 0
    let writes = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => {
      if (init.method === 'PUT') return ++writes === 1 ? oldPut.promise : newPut.promise
      return Promise.resolve(++reads <= 2 ? ok('turquoise', 0) : ok('indigo', 1))
    }) as unknown as typeof fetch
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    newRoot.start()
    await settled()
    newRoot.select('graphite')
    oldPut.resolve(ok('indigo', 1))
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'graphite', saving: true })
    expect(reads).toBe(2)
    newPut.resolve(Response.json({ code: 'THEME_REVISION_CONFLICT' }, { status: 409 }))
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'indigo', saving: false, error: expect.stringContaining('其他位置更新') })
    expect(reads).toBe(3)
    newRoot.dispose()
  })

  it('removes a disposed new controller from old-write settlement notifications', async () => {
    const oldPut = deferred<Response>()
    const fetchImpl = vi.fn().mockResolvedValueOnce(ok('turquoise', 0)).mockImplementationOnce(() => oldPut.promise)
      .mockResolvedValueOnce(ok('turquoise', 0)) as typeof fetch
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    newRoot.start()
    await settled()
    newRoot.dispose()
    oldPut.resolve(ok('indigo', 1))
    await settled()
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('rereads an old PUT settlement after the same controller is restarted by effect replay', async () => {
    const oldPut = deferred<Response>()
    let serverTheme: Theme = 'turquoise'
    let serverRevision = 0
    const fetchImpl = vi.fn((_path: string, init: RequestInit) => init.method === 'PUT'
      ? oldPut.promise : Promise.resolve(ok(serverTheme, serverRevision))) as unknown as typeof fetch
    const subject = createThemePreferenceController({ authUserId: 'actor', fetchImpl, storage: memoryStorage() })
    subject.start()
    await settled()
    subject.select('indigo')
    subject.dispose()
    subject.start()
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'turquoise', ready: true })
    serverTheme = 'indigo'
    serverRevision = 1
    oldPut.resolve(ok('indigo', 1))
    await settled()
    expect(subject.snapshot()).toMatchObject({ theme: 'indigo', ready: true })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    subject.dispose()
  })

  it('rejects an old mount PUT that commits after the new mount saves a later choice', async () => {
    const server = versionedServerWithDelayedFirstPut()
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl: server.fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl: server.fetchImpl, storage: memoryStorage() })
    newRoot.start()
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ ready: true, revisionKnown: true })
    newRoot.select('graphite')
    await settled()
    expect(server.snapshot()).toEqual({ theme: 'graphite', revision: 1, writes: 2 })
    expect(server.finishFirst().status).toBe(409)
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'graphite', error: null })
    expect(server.snapshot()).toEqual({ theme: 'graphite', revision: 1, writes: 2 })
    newRoot.dispose()
  })

  it('handles an old mount PUT that commits after the new GET but before its PUT', async () => {
    const server = versionedServerWithDelayedFirstPut()
    const oldRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl: server.fetchImpl, storage: memoryStorage() })
    oldRoot.start()
    await settled()
    oldRoot.select('indigo')
    oldRoot.dispose()
    const newRoot = createThemePreferenceController({ authUserId: 'actor', fetchImpl: server.fetchImpl, storage: memoryStorage() })
    newRoot.start()
    await settled()
    expect(newRoot.snapshot()).toMatchObject({ theme: 'turquoise', ready: true })
    expect(server.finishFirst().status).toBe(200)
    // The server committed, but the old response has not yet signalled this mount.
    newRoot.select('graphite')
    await settled()
    expect(server.snapshot()).toEqual({ theme: 'indigo', revision: 1, writes: 2 })
    expect(newRoot.snapshot()).toMatchObject({ theme: 'indigo', ready: true, uncertain: false,
      error: expect.stringContaining('其他位置更新') })
    newRoot.dispose()
  })
})
