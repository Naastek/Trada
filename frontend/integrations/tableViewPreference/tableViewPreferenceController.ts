import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  createEmptyTableViewState,
  isValidTableId,
  isValidTableViewStateShape,
  normalizeTableViewState,
  type TableViewPersistenceAdapter,
  type TableViewPersistenceSnapshot,
  type TableViewPreferenceSnapshot,
  type TableViewTableState,
} from './types'

export const TABLE_VIEW_CACHE_PREFIX = 'trada.tableViews.v1:'
const TABLE_VIEW_BASE_ENDPOINT = `${TRADA_API_BASE_PATHS.passauth}/auth/preferences/table-views`
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_DEBOUNCE_MS = 300

const writeSettledListeners = new Map<string, Set<(origin: symbol) => void>>()

function listenerKey(authUserId: string, tableId: string) {
  return `${authUserId}\u001f${tableId}`
}

function listenForWriteSettlement(authUserId: string, tableId: string, listener: (origin: symbol) => void) {
  const key = listenerKey(authUserId, tableId)
  let listeners = writeSettledListeners.get(key)
  if (!listeners) {
    listeners = new Set()
    writeSettledListeners.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) writeSettledListeners.delete(key)
  }
}

function signalWriteSettled(authUserId: string, tableId: string, origin: symbol) {
  for (const listener of writeSettledListeners.get(listenerKey(authUserId, tableId)) ?? []) {
    listener(origin)
  }
}

export function tableViewCacheKey(authUserId: string, tableId: string) {
  return `${TABLE_VIEW_CACHE_PREFIX}${authUserId}:${tableId}`
}

interface CachedPendingMutation {
  kind: 'put' | 'delete'
  baseRevision: number
}

interface CachedTableViewRecord {
  version: number
  state: TableViewTableState
  revision?: number
  pending?: CachedPendingMutation
}

interface HydratedCache {
  state: TableViewTableState
  revision: number | null
  pending: CachedPendingMutation | null
}

function isValidPending(value: unknown): value is CachedPendingMutation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    (record.kind === 'put' || record.kind === 'delete') &&
    typeof record.baseRevision === 'number' &&
    Number.isSafeInteger(record.baseRevision) &&
    record.baseRevision >= 0
  )
}

function readCachedRecord(storage: Storage | null, authUserId: string, tableId: string): HydratedCache | null {
  try {
    const raw = storage?.getItem(tableViewCacheKey(authUserId, tableId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const candidate = parsed as Partial<CachedTableViewRecord>
    if (candidate.version !== TABLE_VIEW_SCHEMA_VERSION || !isValidTableViewStateShape(candidate.state)) {
      return null
    }
    const revision =
      typeof candidate.revision === 'number' && Number.isSafeInteger(candidate.revision) && candidate.revision >= 0
        ? candidate.revision
        : null
    const pending = isValidPending(candidate.pending) ? candidate.pending : null
    return {
      state: normalizeTableViewState(candidate.state),
      revision,
      pending,
    }
  } catch {
    return null
  }
}

function writeCachedRecord(
  storage: Storage | null,
  authUserId: string,
  tableId: string,
  state: TableViewTableState,
  revision?: number | null,
  pending?: CachedPendingMutation | null,
) {
  try {
    const record: CachedTableViewRecord = {
      version: TABLE_VIEW_SCHEMA_VERSION,
      state,
      ...(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? { revision } : {}),
      ...(pending ? { pending } : {}),
    }
    storage?.setItem(tableViewCacheKey(authUserId, tableId), JSON.stringify(record))
  } catch {
    // Storage quota or private browsing may block localStorage; cloud sync still works.
  }
}

class TableViewRequestError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(message)
  }
}

function isValidSnapshotResponse(value: unknown, expectedTableId: string): value is TableViewPreferenceSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    record.tableId === expectedTableId &&
    record.schemaVersion === TABLE_VIEW_SCHEMA_VERSION &&
    typeof record.revision === 'number' &&
    Number.isSafeInteger(record.revision) &&
    record.revision >= 0 &&
    (record.updatedAt === null || typeof record.updatedAt === 'string') &&
    isValidTableViewStateShape(record.state)
  )
}

async function requestTableView(
  fetchImpl: typeof fetch,
  authUserId: string,
  tableId: string,
  method: 'GET' | 'PUT' | 'DELETE',
  state?: TableViewTableState,
  revision?: number,
  signal?: AbortSignal,
): Promise<TableViewPreferenceSnapshot> {
  if ((method === 'PUT' || method === 'DELETE') && (revision === undefined || !Number.isSafeInteger(revision) || revision < 0)) {
    throw new TableViewRequestError('请先读取表格视图配置。')
  }
  const url = `${TABLE_VIEW_BASE_ENDPOINT}/${encodeURIComponent(tableId)}`
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Trada-Expected-Account': authUserId,
  }
  if (method === 'PUT') {
    headers['Content-Type'] = 'application/json'
    headers['X-Trada-Table-View-Revision'] = String(revision)
  } else if (method === 'DELETE') {
    headers['X-Trada-Table-View-Revision'] = String(revision)
  }

  const response = await fetchImpl(url, {
    method,
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    headers,
    ...(method === 'PUT' && state ? { body: JSON.stringify({ schemaVersion: TABLE_VIEW_SCHEMA_VERSION, state }) } : {}),
    // Aborting PUT/DELETE does not establish that the server did not commit it.
    ...(method === 'GET'
      ? {
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
            : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }
      : {}),
  })

  if (!response.ok) {
    let code: string | null = null
    let message: string | null = null
    try {
      const body: unknown = await response.json()
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const record = body as { code?: unknown; message?: unknown }
        if (typeof record.code === 'string') code = record.code
        if (typeof record.message === 'string') message = record.message
      }
    } catch {
      // Status remains authoritative when error body is unavailable.
    }
    throw new TableViewRequestError(
      message ?? (response.status === 401 ? '登录已失效' : '表格视图同步失败，请重试。'),
      response.status,
      code,
    )
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new TableViewRequestError('表格视图响应无效，请重试。')
  }
  if (!isValidSnapshotResponse(payload, tableId)) {
    throw new TableViewRequestError('表格视图响应格式无效，请重试。')
  }
  return payload
}

export interface TableViewPreferenceControllerOptions {
  authUserId: string | null
  tableId: string
  preview?: boolean
  debounceMs?: number
  fetchImpl?: typeof fetch
  storage?: Storage | null
  onRevoked?: (localOnly: boolean) => void
}

export interface TableViewPreferenceController extends TableViewPersistenceAdapter {
  start: () => void
  isActive: () => boolean
  /** Normal unmount: flushes any debounced local mutation before deactivating. */
  flushAndDeactivate: () => void
  /** Hard teardown (account switch / logout): aborts and drops queued mutations. */
  dispose: () => void
  revoke: (notify?: boolean, localOnly?: boolean) => void
  refresh: (initial?: boolean, reconcileUnknown?: boolean, conflict?: boolean, background?: boolean) => Promise<void>
}

const PREVIEW_READONLY_REASON = '只读模拟中：视图调整仅在当前页面临时生效，不会保存到云端'

type QueuedMutation =
  | { kind: 'put'; state: TableViewTableState; sequence: number; baseRevision: number }
  | { kind: 'delete'; sequence: number; baseRevision: number }

/**
 * Per-(authUserId, tableId) sync controller.
 * - Local-First: synchronously hydrates from account-scoped localStorage for instant first paint.
 * - Cloud Sync: debounces rapid UI changes and serializes optimistic-CAS PUT/DELETE to PassAuth.
 * - Conflict Safety: tracks the cached baseRevision for edits made before initial GET completes,
 *   and persists a pending marker in localStorage so rapid page navigation never drops saves.
 * - Preview Guard: in readonly preview mode, never reads/writes localStorage or calls cloud APIs;
 *   view adjustments stay purely in memory for the current session.
 */
export function createTableViewPreferenceController(
  options: TableViewPreferenceControllerOptions,
): TableViewPreferenceController {
  const { authUserId, tableId, preview = false, onRevoked } = options
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const storage =
    options.storage === undefined
      ? (() => {
          try {
            return globalThis.localStorage
          } catch {
            return null
          }
        })()
      : options.storage

  const validTable = isValidTableId(tableId)
  const cloudAllowed = Boolean(authUserId) && !preview && validTable
  const initialCached = cloudAllowed && authUserId ? readCachedRecord(storage, authUserId, tableId) : null
  const initialState = initialCached?.state ?? createEmptyTableViewState()
  const initialPending = initialCached?.pending ?? null

  const listeners = new Set<() => void>()
  let state: TableViewPersistenceSnapshot = {
    tableId,
    state: initialState,
    revision: null,
    ready: preview || !validTable || !authUserId || initialCached !== null,
    saving: Boolean(initialPending),
    syncing: false,
    readOnly: !validTable || (!authUserId && !preview),
    readOnlyReason: preview
      ? PREVIEW_READONLY_REASON
      : !validTable
        ? '表格标识无效，无法保存视图'
        : !authUserId
          ? '当前模式无法保存个人表格视图'
          : undefined,
    previewMode: preview,
    uncertain: false,
    revisionKnown: false,
    conflictRecovered: false,
    error: null,
    silentError: false,
    revoked: false,
    notifyRevocation: false,
    localOnlyRevocation: false,
  }

  let active = false
  let flushingOnDeactivate = false
  let epoch = 0
  let readSequence = 0
  let mutationSequence = initialPending ? 1 : 0
  let confirmedState: TableViewTableState = initialState
  let confirmedRevision: number | null = null
  let cachedBaseRevision: number = initialPending?.baseRevision ?? initialCached?.revision ?? 0
  let queued: QueuedMutation | null = initialPending
    ? initialPending.kind === 'put'
      ? { kind: 'put', state: initialState, sequence: 1, baseRevision: initialPending.baseRevision }
      : { kind: 'delete', sequence: 1, baseRevision: initialPending.baseRevision }
    : null
  let failedMutation:
    | { kind: 'put'; state: TableViewTableState }
    | { kind: 'delete' }
    | null = null
  let inFlight = false
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let readAbort: AbortController | null = null
  let refreshAfterWrite = false
  let stopListeningForWrites: (() => void) | null = null
  let listeningOrigin: symbol | null = null

  function publish(next: TableViewPersistenceSnapshot) {
    state = next
    for (const listener of listeners) listener()
  }

  function clearDebounceTimer() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  function canCommitWrite(requestEpoch: number) {
    return (active || flushingOnDeactivate) && requestEpoch === epoch && !state.revoked
  }

  function current(requestEpoch: number) {
    return active && requestEpoch === epoch && !state.revoked
  }

  function currentBaseRevision(): number {
    if (confirmedRevision !== null) return confirmedRevision
    if (queued) return queued.baseRevision
    return cachedBaseRevision
  }

  function revoke(notify = true, localOnly = false) {
    if (state.revoked) return
    epoch++
    flushingOnDeactivate = false
    clearDebounceTimer()
    readAbort?.abort()
    readAbort = null
    queued = null
    failedMutation = null
    refreshAfterWrite = false
    confirmedState = createEmptyTableViewState()
    confirmedRevision = null
    publish({
      tableId,
      state: createEmptyTableViewState(),
      revision: null,
      ready: true,
      saving: false,
      syncing: false,
      readOnly: true,
      readOnlyReason: '登录已失效，请重新登录',
      previewMode: preview,
      uncertain: false,
      revisionKnown: false,
      conflictRecovered: false,
      error: null,
      silentError: false,
      revoked: true,
      notifyRevocation: notify,
      localOnlyRevocation: localOnly,
    })
    if (notify) onRevoked?.(localOnly)
  }

  async function refresh(initial = false, reconcileUnknown = false, conflict = false, background = false) {
    if (!active || !cloudAllowed || !authUserId || state.revoked) return
    if (state.uncertain && !reconcileUnknown) return
    // Allow GET when revision is still unknown even if a local mutation is queued,
    // so an offline/failed initial GET can recover and reconcile with the server revision.
    if (inFlight || (queued && confirmedRevision !== null)) {
      refreshAfterWrite = true
      return
    }

    readAbort?.abort()
    const abortController = new AbortController()
    readAbort = abortController
    const requestEpoch = epoch
    const sequence = ++readSequence

    if (!background) {
      publish({ ...state, syncing: true })
    }

    try {
      const result = await requestTableView(fetchImpl, authUserId, tableId, 'GET', undefined, undefined, abortController.signal)
      if (!current(requestEpoch) || sequence !== readSequence) return

      confirmedState = result.state
      confirmedRevision = result.revision
      cachedBaseRevision = result.revision

      // Reconcile any local mutation queued before the server revision was known.
      if (queued) {
        if (queued.baseRevision === result.revision) {
          publish({
            ...state,
            revision: result.revision,
            ready: true,
            syncing: false,
            revisionKnown: true,
            error: null,
            silentError: false,
          })
          scheduleDrain(0)
          return
        }

        // Another device updated the table past the revision this offline/early edit was based on.
        // Do NOT overwrite the newer server state; recover with server state and notify conflict.
        queued = null
        failedMutation = null
        writeCachedRecord(storage, authUserId, tableId, result.state, result.revision, null)
        publish({
          tableId,
          state: result.state,
          revision: result.revision,
          ready: true,
          saving: false,
          syncing: false,
          readOnly: false,
          readOnlyReason: undefined,
          previewMode: false,
          uncertain: false,
          revisionKnown: true,
          conflictRecovered: true,
          error: '表格视图已在其他位置更新，已读取最新配置。',
          silentError: false,
          revoked: false,
          notifyRevocation: false,
          localOnlyRevocation: false,
        })
        return
      }

      writeCachedRecord(storage, authUserId, tableId, result.state, result.revision, null)
      publish({
        tableId,
        state: result.state,
        revision: result.revision,
        ready: true,
        saving: false,
        syncing: false,
        readOnly: false,
        readOnlyReason: undefined,
        previewMode: false,
        uncertain: false,
        revisionKnown: true,
        conflictRecovered: conflict,
        error: conflict ? '表格视图已在其他位置更新，已读取最新配置。' : null,
        silentError: false,
        revoked: false,
        notifyRevocation: false,
        localOnlyRevocation: false,
      })
    } catch (error) {
      if (!current(requestEpoch) || abortController.signal.aborted) return
      if (error instanceof TableViewRequestError && error.status === 401) {
        revoke(true, error.code === 'SESSION_IDENTITY_CHANGED')
        return
      }
      if (sequence !== readSequence) return
      if (state.uncertain) {
        publish({
          ...state,
          syncing: false,
          readOnly: true,
          readOnlyReason: '请先重新读取表格视图配置',
          error: conflict
            ? '表格视图已在其他位置更新，重新读取失败，请重试。'
            : '保存结果暂时无法确认，重新读取失败，请重试。',
          silentError: false,
        })
        return
      }
      if (queued) {
        publish({
          ...state,
          ready: true,
          syncing: false,
          saving: false,
          revisionKnown: false,
          error: '表格视图云端读取失败，待同步修改已暂存本地，请重试。',
          silentError: false,
        })
        return
      }
      const fallback = initial ? readCachedRecord(storage, authUserId, tableId)?.state ?? createEmptyTableViewState() : state.state
      confirmedState = fallback
      publish({
        ...state,
        state: fallback,
        ready: true,
        syncing: false,
        revisionKnown: confirmedRevision !== null,
        error: '表格视图云端读取失败，当前使用本地缓存或默认视图。',
        silentError: background,
      })
    } finally {
      if (readAbort === abortController) readAbort = null
    }
  }

  function scheduleDrain(delayMs: number) {
    clearDebounceTimer()
    if ((!active && !flushingOnDeactivate) || !cloudAllowed || state.revoked || !queued || confirmedRevision === null || inFlight) {
      return
    }
    if (delayMs <= 0) {
      void drain()
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void drain()
    }, delayMs)
  }

  async function drain() {
    if (inFlight || !queued || (!active && !flushingOnDeactivate) || !cloudAllowed || state.revoked || !authUserId || confirmedRevision === null) {
      return
    }
    inFlight = true
    const drainEpoch = epoch
    while (queued && (active || flushingOnDeactivate) && !state.revoked && confirmedRevision !== null) {
      const request = queued
      queued = null
      const requestEpoch = epoch
      const writeOrigin = listeningOrigin ?? Symbol('table-view-write')
      let issuedWrite = false
      try {
        const writePromise: Promise<TableViewPreferenceSnapshot> =
          request.kind === 'put'
            ? requestTableView(fetchImpl, authUserId, tableId, 'PUT', request.state, confirmedRevision)
            : requestTableView(fetchImpl, authUserId, tableId, 'DELETE', undefined, confirmedRevision)
        issuedWrite = true
        const saved: TableViewPreferenceSnapshot = await writePromise
        if (!canCommitWrite(requestEpoch)) break

        confirmedState = saved.state
        confirmedRevision = saved.revision
        cachedBaseRevision = saved.revision
        writeCachedRecord(storage, authUserId, tableId, saved.state, saved.revision, null)

        if (active && !queued && request.sequence === mutationSequence) {
          failedMutation = null
          publish({
            ...state,
            state: saved.state,
            revision: saved.revision,
            saving: false,
            syncing: false,
            uncertain: false,
            revisionKnown: true,
            conflictRecovered: false,
            error: null,
            silentError: false,
          })
        }
      } catch (error) {
        if (!canCommitWrite(requestEpoch)) break
        if (error instanceof TableViewRequestError && error.status === 401) {
          revoke(true, error.code === 'SESSION_IDENTITY_CHANGED')
          break
        }
        if (error instanceof TableViewRequestError && error.status === 409 && error.code === 'TABLE_VIEW_REVISION_CONFLICT') {
          queued = null
          failedMutation = null
          refreshAfterWrite = false
          writeCachedRecord(storage, authUserId, tableId, confirmedState, confirmedRevision, null)
          if (active) {
            publish({
              ...state,
              saving: false,
              syncing: false,
              uncertain: true,
              readOnly: true,
              readOnlyReason: '正在读取最新表格视图配置',
              error: '表格视图已在其他位置更新，正在读取最新配置。',
              silentError: false,
            })
          }
          break
        }
        const rejected = error instanceof TableViewRequestError && error.status !== null && error.status >= 400 && error.status < 500
        if (!rejected) {
          queued = null
          failedMutation = null
          refreshAfterWrite = false
          if (active) {
            publish({
              ...state,
              saving: false,
              syncing: false,
              uncertain: true,
              readOnly: true,
              readOnlyReason: '请先重新读取表格视图配置',
              error: '保存结果暂时无法确认，请重新读取。',
              silentError: false,
            })
          }
          break
        }
        if (active && !queued && request.sequence === mutationSequence) {
          failedMutation = request.kind === 'put' ? { kind: 'put', state: request.state } : { kind: 'delete' }
          writeCachedRecord(storage, authUserId, tableId, confirmedState, confirmedRevision, null)
          publish({
            ...state,
            state: confirmedState,
            revision: confirmedRevision,
            saving: false,
            syncing: false,
            uncertain: false,
            revisionKnown: confirmedRevision !== null,
            error: error instanceof TableViewRequestError ? error.message : '表格视图保存未被接受，已恢复上次确认的配置。',
            silentError: false,
          })
        }
      } finally {
        if (issuedWrite) signalWriteSettled(authUserId, tableId, writeOrigin)
      }
    }

    if (drainEpoch !== epoch) return
    inFlight = false
    if (flushingOnDeactivate) {
      flushingOnDeactivate = false
      return
    }
    if (state.uncertain && state.error === '表格视图已在其他位置更新，正在读取最新配置。') {
      void refresh(false, true, true)
      return
    }
    if (current(epoch) && refreshAfterWrite) {
      refreshAfterWrite = false
      void refresh(false, false, false, true)
    }
  }

  function saveState(nextRawState: TableViewTableState) {
    if (!validTable || state.revoked) return
    const normalized = normalizeTableViewState(nextRawState)

    // Readonly preview mode: strictly in-memory only; never touch localStorage or cloud API.
    if (preview) {
      publish({
        ...state,
        state: normalized,
        ready: true,
        saving: false,
        error: null,
      })
      return
    }

    if (!active || !cloudAllowed || !authUserId || state.uncertain) return
    const sequence = ++mutationSequence
    const baseRevision = currentBaseRevision()
    queued = { kind: 'put', state: normalized, sequence, baseRevision }
    failedMutation = null
    writeCachedRecord(storage, authUserId, tableId, normalized, baseRevision, { kind: 'put', baseRevision })
    publish({
      ...state,
      state: normalized,
      ready: true,
      saving: true,
      uncertain: false,
      conflictRecovered: false,
      error: null,
      silentError: false,
    })

    if (confirmedRevision !== null) {
      scheduleDrain(debounceMs)
    } else if (!readAbort) {
      void refresh(false)
    }
  }

  function resetState() {
    if (!validTable || state.revoked) return
    const empty = createEmptyTableViewState()

    if (preview) {
      publish({
        ...state,
        state: empty,
        ready: true,
        saving: false,
        error: null,
      })
      return
    }

    if (!active || !cloudAllowed || !authUserId || state.uncertain) return
    const sequence = ++mutationSequence
    const baseRevision = currentBaseRevision()
    queued = { kind: 'delete', sequence, baseRevision }
    failedMutation = null
    writeCachedRecord(storage, authUserId, tableId, empty, baseRevision, { kind: 'delete', baseRevision })
    publish({
      ...state,
      state: empty,
      ready: true,
      saving: true,
      uncertain: false,
      conflictRecovered: false,
      error: null,
      silentError: false,
    })

    if (confirmedRevision !== null) {
      scheduleDrain(0)
    } else if (!readAbort) {
      void refresh(false)
    }
  }

  function retry() {
    if (!active || state.revoked || preview || !cloudAllowed) return
    if (state.uncertain) {
      void refresh(false, true, Boolean(state.error?.startsWith('表格视图已在其他位置更新')))
      return
    }
    if (queued && confirmedRevision === null) {
      publish({ ...state, saving: true, error: null, silentError: false })
      void refresh(false)
      return
    }
    if (failedMutation) {
      const mutation = failedMutation
      failedMutation = null
      if (mutation.kind === 'put') saveState(mutation.state)
      else resetState()
      return
    }
    void refresh(false)
  }

  function start() {
    if (active) return
    active = true
    flushingOnDeactivate = false
    epoch++
    if (cloudAllowed && authUserId) {
      const origin = Symbol('table-view-preference-mount')
      listeningOrigin = origin
      stopListeningForWrites = listenForWriteSettlement(authUserId, tableId, (writeOrigin) => {
        if (writeOrigin !== origin && active && !state.revoked) {
          void refresh(false, false, false, true)
        }
      })
      // Re-hydrate any pending mutation persisted by an earlier unmounted instance.
      if (!queued && !inFlight) {
        const cached = readCachedRecord(storage, authUserId, tableId)
        if (cached?.pending) {
          cachedBaseRevision = cached.pending.baseRevision
          const sequence = ++mutationSequence
          queued =
            cached.pending.kind === 'put'
              ? { kind: 'put', state: cached.state, sequence, baseRevision: cached.pending.baseRevision }
              : { kind: 'delete', sequence, baseRevision: cached.pending.baseRevision }
          publish({ ...state, state: cached.state, ready: true, saving: true })
        }
      }
      void refresh(true, false, false, initialCached !== null)
    }
  }

  function flushAndDeactivate() {
    if (!active) return
    active = false
    clearDebounceTimer()
    stopListeningForWrites?.()
    stopListeningForWrites = null
    listeningOrigin = null
    readAbort?.abort()
    readAbort = null
    refreshAfterWrite = false

    // Flush any debounced mutation for the same account instead of dropping it on page navigation.
    if (cloudAllowed && authUserId && !state.revoked && queued && confirmedRevision !== null) {
      flushingOnDeactivate = true
      void drain()
      return
    }

    // Pending mutations without a known revision stay in localStorage (`pending`) for the next mount.
    epoch++
    flushingOnDeactivate = false
  }

  function dispose() {
    active = false
    flushingOnDeactivate = false
    epoch++
    clearDebounceTimer()
    stopListeningForWrites?.()
    stopListeningForWrites = null
    listeningOrigin = null
    readAbort?.abort()
    readAbort = null
    queued = null
    refreshAfterWrite = false
    failedMutation = null
    inFlight = false
    confirmedState = createEmptyTableViewState()
    confirmedRevision = null
  }

  return {
    tableId,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    saveState,
    resetState,
    refresh,
    retry,
    start,
    isActive: () => active,
    flushAndDeactivate,
    dispose,
    revoke,
  }
}
