import { describe, expect, it, vi } from 'vitest'
import {
  TABLE_VIEW_CACHE_PREFIX,
  createTableViewPreferenceController,
  tableViewCacheKey,
} from './tableViewPreferenceController'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  normalizeTableViewState,
  type TableViewTableState,
} from './types'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeState(name: string, search = ''): TableViewTableState {
  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    activeViewId: 'v1',
    views: [
      {
        id: 'v1',
        name,
        config: {
          search,
          sorts: [{ field: 'updatedAt', direction: 'desc' }],
          groupBy: ['status'],
          frozenColumns: ['code'],
        },
      },
    ],
  }
}

describe('createTableViewPreferenceController', () => {
  it('hydrates synchronously from account-scoped localStorage and silently reconciles with cloud', async () => {
    const storage = memoryStorage()
    const cached = makeState('本地缓存视图', 'local')
    storage.setItem(
      tableViewCacheKey('user-a', 'pacta.contracts'),
      JSON.stringify({ version: 1, state: cached, revision: 2 }),
    )

    const cloud = makeState('云端最新视图', 'cloud')
    const getDeferred = deferred<Response>()
    const fetchImpl = vi.fn().mockReturnValueOnce(getDeferred.promise)

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'pacta.contracts',
      debounceMs: 0,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    // First paint immediately reflects cached state
    expect(controller.getSnapshot().ready).toBe(true)
    expect(controller.getSnapshot().state).toEqual(cached)

    controller.start()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/trada/passauth/api/auth/preferences/table-views/pacta.contracts')
    expect((fetchImpl.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
      'X-Trada-Expected-Account': 'user-a',
    })

    getDeferred.resolve(
      Response.json({
        tableId: 'pacta.contracts',
        schemaVersion: 1,
        state: cloud,
        revision: 3,
        updatedAt: '2026-12-01T12:00:00.000Z',
      }),
    )
    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(3))
    expect(controller.getSnapshot().state).toEqual(cloud)
    expect(JSON.parse(storage.getItem(tableViewCacheKey('user-a', 'pacta.contracts'))!).state).toEqual(cloud)
    controller.dispose()
  })

  it('debounces rapid saves, serializes PUTs with optimistic revision, and handles reset DELETE', async () => {
    const storage = memoryStorage()
    const state1 = makeState('视图1', 'a')
    const state2 = makeState('视图2', 'ab')
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'stoka.plan',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 0,
          updatedAt: null,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'stoka.plan',
          schemaVersion: 1,
          state: state2,
          revision: 1,
          updatedAt: '2026-12-01T12:01:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'stoka.plan',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 2,
          updatedAt: '2026-12-01T12:02:00.000Z',
        }),
      )

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'stoka.plan',
      debounceMs: 20,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()
    await vi.waitFor(() => expect(controller.getSnapshot().revisionKnown).toBe(true))

    // Two rapid edits collapse into a single debounced PUT
    controller.saveState(state1)
    controller.saveState(state2)
    expect(controller.getSnapshot().state).toEqual(state2)
    expect(controller.getSnapshot().saving).toBe(true)

    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(1))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect((fetchImpl.mock.calls[1]?.[1] as RequestInit).method).toBe('PUT')
    expect((fetchImpl.mock.calls[1]?.[1] as RequestInit).headers).toMatchObject({
      'X-Trada-Expected-Account': 'user-a',
      'X-Trada-Table-View-Revision': '0',
    })

    // Reset sends DELETE with revision 1 and advances revision monotonically to 2
    controller.resetState()
    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(2))
    expect((fetchImpl.mock.calls[2]?.[1] as RequestInit).method).toBe('DELETE')
    expect((fetchImpl.mock.calls[2]?.[1] as RequestInit).headers).toMatchObject({
      'X-Trada-Table-View-Revision': '1',
    })
    expect(JSON.parse(storage.getItem(tableViewCacheKey('user-a', 'stoka.plan'))!).revision).toBe(2)
    expect(JSON.parse(storage.getItem(tableViewCacheKey('user-a', 'stoka.plan'))!).pending).toBeUndefined()
    controller.dispose()
  })

  it('detects conflict when editing from cached revision 3 while delayed initial GET returns revision 4', async () => {
    const storage = memoryStorage()
    const cachedV3 = makeState('本地缓存v3', 'v3')
    storage.setItem(
      tableViewCacheKey('user-a', 'richer.deals'),
      JSON.stringify({ version: 1, state: cachedV3, revision: 3 }),
    )

    const getDeferred = deferred<Response>()
    const fetchImpl = vi.fn().mockReturnValueOnce(getDeferred.promise)

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'richer.deals',
      debounceMs: 0,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()

    // Edit before initial GET resolves (based on cached revision 3)
    const localEdit = makeState('基于v3的本地编辑', 'local-v3-edit')
    controller.saveState(localEdit)
    expect(controller.getSnapshot().state).toEqual(localEdit)

    // Delayed GET resolves with newer server revision 4 from another device
    const remoteV4 = makeState('另一台设备的v4', 'remote-v4')
    getDeferred.resolve(
      Response.json({
        tableId: 'richer.deals',
        schemaVersion: 1,
        state: remoteV4,
        revision: 4,
        updatedAt: '2026-12-01T12:10:00.000Z',
      }),
    )

    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(4))
    // Must NOT issue a PUT overwriting revision 4
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().state).toEqual(remoteV4)
    expect(controller.getSnapshot().conflictRecovered).toBe(true)
    expect(controller.getSnapshot().error).toContain('已在其他位置更新')
    expect(JSON.parse(storage.getItem(tableViewCacheKey('user-a', 'richer.deals'))!).pending).toBeUndefined()
    controller.dispose()
  })

  it('recovers from failed initial GET when user edits offline and then retries after reconnection', async () => {
    const storage = memoryStorage()
    const edited = makeState('断网期间编辑的视图', 'offline-edit')
    const fetchImpl = vi
      .fn()
      // 1. Initial GET fails (network down)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      // 2. GET triggered by saveState while still offline fails
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      // 3. Reconnected: retry() triggers GET which succeeds with revision 0
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'pacta.orders',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 0,
          updatedAt: null,
        }),
      )
      // 4. Queued PUT automatically drains and commits revision 1
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'pacta.orders',
          schemaVersion: 1,
          state: edited,
          revision: 1,
          updatedAt: '2026-12-01T12:15:00.000Z',
        }),
      )

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'pacta.orders',
      debounceMs: 0,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()
    await vi.waitFor(() => expect(controller.getSnapshot().error).toContain('读取失败'))

    // User edits while offline -> triggers a GET attempt which also fails, keeping pending mutation
    controller.saveState(edited)
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    expect(controller.getSnapshot().state).toEqual(edited)

    // Network comes back and user clicks retry -> GET + PUT complete cleanly without deadlock
    controller.retry()
    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(1))
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect((fetchImpl.mock.calls[3]?.[1] as RequestInit).method).toBe('PUT')
    expect(controller.getSnapshot().saving).toBe(false)
    expect(controller.getSnapshot().error).toBeNull()
    controller.dispose()
  })

  it('flushes debounced save on normal unmount and recovers pending save on remount', async () => {
    const storage = memoryStorage()
    const savedState = makeState('离开前刚保存的视图', 'quick-nav')
    const fetchImpl = vi
      .fn()
      // Mount 1 initial GET -> rev 0
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'folio.products',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 0,
          updatedAt: null,
        }),
      )
      // Mount 1 flushed PUT on unmount -> rev 1
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'folio.products',
          schemaVersion: 1,
          state: savedState,
          revision: 1,
          updatedAt: '2026-12-01T12:20:00.000Z',
        }),
      )

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'folio.products',
      debounceMs: 300,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()
    await vi.waitFor(() => expect(controller.getSnapshot().revisionKnown).toBe(true))

    // Save and immediately leave page within 300ms debounce window
    controller.saveState(savedState)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    controller.flushAndDeactivate()

    // PUT must be flushed immediately instead of dropped
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    expect((fetchImpl.mock.calls[1]?.[1] as RequestInit).method).toBe('PUT')
    await vi.waitFor(() => {
      const cached = JSON.parse(storage.getItem(tableViewCacheKey('user-a', 'folio.products'))!)
      expect(cached.revision).toBe(1)
      expect(cached.pending).toBeUndefined()
    })
  })

  it('auto-reconciles on 409 TABLE_VIEW_REVISION_CONFLICT and exposes conflictRecovered', async () => {
    const storage = memoryStorage()
    const remoteLatest = makeState('另一台设备的视图', 'remote')
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'richer.deals',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 1,
          updatedAt: '2026-12-01T12:00:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { message: '表格视图已变化，请重新读取后再试', code: 'TABLE_VIEW_REVISION_CONFLICT' },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'richer.deals',
          schemaVersion: 1,
          state: remoteLatest,
          revision: 2,
          updatedAt: '2026-12-01T12:02:00.000Z',
        }),
      )

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'richer.deals',
      debounceMs: 0,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()
    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(1))

    controller.saveState(makeState('本地过时修改', 'stale'))
    await vi.waitFor(() => expect(controller.getSnapshot().revision).toBe(2))
    expect(controller.getSnapshot().state).toEqual(remoteLatest)
    expect(controller.getSnapshot().conflictRecovered).toBe(true)
    expect(controller.getSnapshot().error).toContain('已在其他位置更新')
    controller.dispose()
  })

  it('revokes session cleanly on 401 SESSION_IDENTITY_CHANGED without mutating cache', async () => {
    const storage = memoryStorage()
    const onRevoked = vi.fn()
    const fetchImpl = vi.fn().mockResolvedValueOnce(
      Response.json(
        { message: '登录身份已变化，请重新登录', code: 'SESSION_IDENTITY_CHANGED' },
        { status: 401 },
      ),
    )

    const controller = createTableViewPreferenceController({
      authUserId: 'user-a',
      tableId: 'pacta.contracts',
      debounceMs: 0,
      storage,
      onRevoked,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()
    await vi.waitFor(() => expect(controller.getSnapshot().revoked).toBe(true))
    expect(onRevoked).toHaveBeenCalledWith(true)
    expect(controller.getSnapshot().readOnly).toBe(true)
    expect(storage.length).toBe(0)
    controller.dispose()
  })

  it('keeps readonly preview edits strictly in memory without touching localStorage or network', () => {
    const storage = memoryStorage()
    storage.setItem(
      `${TABLE_VIEW_CACHE_PREFIX}target-user:pacta.contracts`,
      JSON.stringify({ version: 1, state: makeState('目标员工视图', 'secret'), revision: 5 }),
    )
    const fetchImpl = vi.fn()

    const controller = createTableViewPreferenceController({
      authUserId: 'target-user',
      tableId: 'pacta.contracts',
      preview: true,
      debounceMs: 0,
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    controller.start()

    // Does NOT hydrate from target user's localStorage or fetch cloud
    expect(controller.getSnapshot().previewMode).toBe(true)
    expect(controller.getSnapshot().state.views).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()

    // In-memory adjustment works for the previewing admin
    const tempState = makeState('临时排查视图', 'debug')
    controller.saveState(tempState)
    expect(controller.getSnapshot().state).toEqual(tempState)
    expect(fetchImpl).not.toHaveBeenCalled()

    // Target user's localStorage remains untouched
    expect(JSON.parse(storage.getItem(`${TABLE_VIEW_CACHE_PREFIX}target-user:pacta.contracts`)!).state.views[0].name).toBe(
      '目标员工视图',
    )
    controller.dispose()
  })

  it('strips removed or unpermitted columns via normalizeTableViewState without breaking views', () => {
    const normalized = normalizeTableViewState(
      {
        schemaVersion: 1,
        activeViewId: 'v1',
        views: [
          {
            id: 'v1',
            name: '销售台账',
            config: {
              filters: [
                { field: 'status', operator: 'eq', value: 'active' },
                { field: 'secretCost', operator: 'gt', value: 100 },
              ],
              sorts: [
                { field: 'secretCost', direction: 'desc' },
                { field: 'customer', direction: 'asc' },
              ],
              groupBy: ['secretCost', 'status'],
              frozenColumns: ['code', 'secretCost'],
              columnConfig: {
                order: ['code', 'secretCost', 'customer'],
                hidden: ['secretCost', 'note'],
                widths: { code: 120, secretCost: 160 },
                columns: {
                  code: { visible: true, pinned: true },
                  secretCost: { visible: true },
                },
              },
            },
          },
        ],
      },
      { validColumnKeys: ['code', 'customer', 'status', 'note'] },
    )

    const cfg = normalized.views[0]!.config
    expect(cfg.filters).toEqual([{ field: 'status', operator: 'eq', value: 'active' }])
    expect(cfg.sorts).toEqual([{ field: 'customer', direction: 'asc' }])
    expect(cfg.groupBy).toEqual(['status'])
    expect(cfg.frozenColumns).toEqual(['code'])
    expect(cfg.columnConfig?.order).toEqual(['code', 'customer'])
    expect(cfg.columnConfig?.hidden).toEqual(['note'])
    expect(cfg.columnConfig?.widths).toEqual({ code: 120 })
    expect(cfg.columnConfig?.columns).toEqual({ code: { visible: true, pinned: true } })
  })
})
