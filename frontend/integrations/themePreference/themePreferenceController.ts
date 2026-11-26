import type { ThemeId } from '@trada/ui/theme'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

export const DEFAULT_THEME: ThemeId = 'turquoise'
export const THEME_CACHE_PREFIX = 'trada.theme.v1:'
const THEME_ENDPOINT = `${TRADA_API_BASE_PATHS.passauth}/auth/preferences/theme`
const REQUEST_TIMEOUT_MS = 15_000
const writeSettledListeners = new Map<string, Set<(origin: symbol) => void>>()

function listenForWriteSettlement(authUserId: string, listener: (origin: symbol) => void) {
  let listeners = writeSettledListeners.get(authUserId)
  if (!listeners) { listeners = new Set(); writeSettledListeners.set(authUserId, listeners) }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) writeSettledListeners.delete(authUserId)
  }
}

function signalWriteSettled(authUserId: string, origin: symbol) {
  for (const listener of writeSettledListeners.get(authUserId) ?? []) listener(origin)
}

export type ThemePreferenceState = {
  theme: ThemeId
  ready: boolean
  saving: boolean
  uncertain: boolean
  revisionKnown: boolean
  error: string | null
  silentError?: boolean
  revoked: boolean
  notifyRevocation: boolean
  localOnlyRevocation: boolean
}

type ThemePreferenceOptions = {
  authUserId: string | null
  preview?: boolean
  fetchImpl?: typeof fetch
  storage?: Storage | null
  onRevoked?: (localOnly: boolean) => void
}

class ThemeRequestError extends Error {
  constructor(message: string, readonly status: number | null = null, readonly code: string | null = null) { super(message) }
}

export function isThemeId(value: unknown): value is ThemeId {
  return value === 'turquoise' || value === 'indigo' || value === 'terracotta' || value === 'graphite'
}

function storageKey(authUserId: string) { return `${THEME_CACHE_PREFIX}${authUserId}` }

function readCachedTheme(storage: Storage | null, authUserId: string): ThemeId | null {
  try {
    const value = storage?.getItem(storageKey(authUserId))
    if (!value) return null
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const candidate = parsed as Record<string, unknown>
    return candidate.version === 1 && isThemeId(candidate.theme) && Object.keys(candidate).length === 2 ? candidate.theme : null
  } catch { return null }
}

function writeCachedTheme(storage: Storage | null, authUserId: string, theme: ThemeId) {
  try { storage?.setItem(storageKey(authUserId), JSON.stringify({ version: 1, theme })) } catch { /* Storage is optional. */ }
}

async function requestTheme(fetchImpl: typeof fetch, authUserId: string, method: 'GET' | 'PUT', theme?: ThemeId, revision?: number, signal?: AbortSignal) {
  if (method === 'PUT' && (revision === undefined || !Number.isSafeInteger(revision) || revision < 0)) {
    throw new ThemeRequestError('请先读取主题设置。')
  }
  const response = await fetchImpl(THEME_ENDPOINT, {
    method,
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    headers: method === 'PUT'
      ? { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Trada-Expected-Account': authUserId, 'X-Trada-Theme-Revision': String(revision) }
      : { Accept: 'application/json', 'X-Trada-Expected-Account': authUserId },
    ...(theme ? { body: JSON.stringify({ theme }) } : {}),
    // Aborting PUT does not establish that the server did not commit it.
    ...(method === 'GET' ? { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS) } : {}),
  })
  if (!response.ok) {
    let code: string | null = null
    try {
      const body: unknown = await response.json()
      if (body && typeof body === 'object' && !Array.isArray(body) && typeof (body as { code?: unknown }).code === 'string') {
        code = (body as { code: string }).code
      }
    } catch { /* Status remains authoritative when error body is unavailable. */ }
    throw new ThemeRequestError(response.status === 401 ? '登录已失效' : '主题偏好请求失败，请重试。', response.status, code)
  }
  let payload: unknown
  try { payload = await response.json() } catch { throw new ThemeRequestError('主题偏好响应无效，请重试。') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !isThemeId((payload as { theme?: unknown }).theme) ||
    !Number.isSafeInteger((payload as { revision?: unknown }).revision) || (payload as { revision: number }).revision < 0) {
    throw new ThemeRequestError('主题偏好响应无效，请重试。')
  }
  return payload as { theme: ThemeId; revision: number }
}

/** Per-mounted-workspace controller. PUTs remain serialized even after a newer selection. */
export function createThemePreferenceController(options: ThemePreferenceOptions) {
  const { authUserId, preview = false, onRevoked } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const storage = options.storage === undefined
    ? (() => { try { return globalThis.localStorage } catch { return null } })()
    : options.storage
  const listeners = new Set<() => void>()
  const cacheAllowed = Boolean(authUserId) && !preview
  const initialCached = cacheAllowed && authUserId ? readCachedTheme(storage, authUserId) : null
  let state: ThemePreferenceState = { theme: initialCached ?? DEFAULT_THEME, ready: preview || initialCached !== null, saving: false, uncertain: false, revisionKnown: false, error: null, silentError: false, revoked: false, notifyRevocation: false, localOnlyRevocation: false }
  let active = false
  let epoch = 0
  let readSequence = 0
  let mutationSequence = 0
  let confirmed: ThemeId = initialCached ?? DEFAULT_THEME
  let confirmedRevision: number | null = null
  let queued: { theme: ThemeId; sequence: number } | null = null
  let inFlight = false
  let failedTheme: ThemeId | null = null
  let readAbort: AbortController | null = null
  let refreshAfterWrite = false
  let stopListeningForWrites: (() => void) | null = null
  let listeningOrigin: symbol | null = null

  function publish(next: ThemePreferenceState) {
    state = next
    for (const listener of listeners) listener()
  }
  function current(requestEpoch: number) { return active && requestEpoch === epoch && !state.revoked }
  function revoke(notify = true, localOnly = false) {
    if (state.revoked) return
    epoch++
    readAbort?.abort()
    readAbort = null
    queued = null
    failedTheme = null
    refreshAfterWrite = false
    confirmed = DEFAULT_THEME
    confirmedRevision = null
    publish({ theme: DEFAULT_THEME, ready: true, saving: false, uncertain: false, revisionKnown: false, error: null, revoked: true, notifyRevocation: notify, localOnlyRevocation: localOnly })
    if (notify) onRevoked?.(localOnly)
  }
  async function refresh(initial = false, reconcileUnknown = false, conflict = false, background = false) {
    if (!active || !cacheAllowed || !authUserId || state.revoked) return
    if (state.uncertain && !reconcileUnknown) return
    if (inFlight || queued) { refreshAfterWrite = true; return }
    readAbort?.abort()
    const controller = new AbortController()
    readAbort = controller
    const requestEpoch = epoch
    const sequence = ++readSequence
    const selectionAtStart = mutationSequence
    try {
      const result = await requestTheme(fetchImpl, authUserId, 'GET', undefined, undefined, controller.signal)
      if (!current(requestEpoch) || sequence !== readSequence || selectionAtStart !== mutationSequence) return
      confirmed = result.theme
      confirmedRevision = result.revision
      writeCachedTheme(storage, authUserId, result.theme)
      publish({ theme: result.theme, ready: true, saving: false, uncertain: false, revisionKnown: true,
        error: conflict ? '主题已在其他位置更新，已读取最新设置。' : null,
        silentError: false,
        revoked: false, notifyRevocation: false, localOnlyRevocation: false })
    } catch (error) {
      if (!current(requestEpoch) || controller.signal.aborted) return
      if (error instanceof ThemeRequestError && error.status === 401) { revoke(true, error.code === 'SESSION_IDENTITY_CHANGED'); return }
      if (sequence !== readSequence) return
      if (state.uncertain) {
        publish({ ...state, error: conflict ? '主题已在其他位置更新，重新读取失败，请重试。' : '保存结果暂时无法确认，重新读取失败，请重试。', silentError: false })
        return
      }
      if (selectionAtStart !== mutationSequence) return
      const fallback = initial ? readCachedTheme(storage, authUserId) ?? DEFAULT_THEME : state.theme
      confirmed = fallback
      publish({ ...state, theme: fallback, ready: true, revisionKnown: confirmedRevision !== null,
        error: '主题偏好读取失败，当前使用上次设置或默认主题。请重试。', silentError: background })
    } finally {
      if (readAbort === controller) readAbort = null
    }
  }
  async function drain() {
    if (inFlight || !queued || !active || state.revoked || !authUserId) return
    inFlight = true
    const drainEpoch = epoch
    while (queued && active && !state.revoked) {
      const request = queued
      queued = null
      const requestEpoch = epoch
      const writeOrigin = listeningOrigin ?? Symbol('theme-write')
      let issuedWrite = false
      try {
        // Cross-mount waits can be unbounded when an older PUT never settles.
        // Server revision CAS makes either arrival order safe; this controller still serializes its own writes.
        const write = requestTheme(fetchImpl, authUserId, 'PUT', request.theme, confirmedRevision ?? undefined)
        issuedWrite = true
        const saved = await write
        if (!current(requestEpoch)) break
        // Serialized writes mean this is the server's latest confirmed value even if a newer click is queued.
        confirmed = saved.theme
        confirmedRevision = saved.revision
        writeCachedTheme(storage, authUserId, saved.theme)
        if (!queued && request.sequence === mutationSequence) {
          failedTheme = null
          publish({ ...state, theme: saved.theme, saving: false, revisionKnown: true, error: null })
        }
      } catch (error) {
        if (!current(requestEpoch)) break
        if (error instanceof ThemeRequestError && error.status === 401) { revoke(true, error.code === 'SESSION_IDENTITY_CHANGED'); break }
        if (error instanceof ThemeRequestError && error.status === 409 && error.code === 'THEME_REVISION_CONFLICT') {
          queued = null
          failedTheme = null
          refreshAfterWrite = false
          publish({ ...state, saving: false, uncertain: true, error: '主题已在其他位置更新，正在读取最新设置。' })
          break
        }
        const rejected = error instanceof ThemeRequestError && error.status !== null && error.status >= 400 && error.status < 500
        if (!rejected) {
          // A network failure, 5xx, or malformed success can follow a server commit.
          // Do not roll back visually or send a newer queued write before reconciliation.
          queued = null
          failedTheme = null
          refreshAfterWrite = false
          publish({ ...state, saving: false, uncertain: true, error: '保存结果暂时无法确认，请重新读取。' })
          break
        }
        if (!queued && request.sequence === mutationSequence) {
          failedTheme = request.theme
          publish({ ...state, theme: confirmed, saving: false, uncertain: false, revisionKnown: confirmedRevision !== null,
            error: '主题保存未被接受，已恢复上次确认的设置。请重试。' })
        }
      } finally {
        // Other mounted controllers only receive a refresh signal, never this response as confirmation.
        if (issuedWrite) signalWriteSettled(authUserId, writeOrigin)
      }
    }
    if (drainEpoch !== epoch) return
    inFlight = false
    if (state.uncertain && state.error === '主题已在其他位置更新，正在读取最新设置。') {
      void refresh(false, true, true)
      return
    }
    if (current(epoch) && refreshAfterWrite) { refreshAfterWrite = false; void refresh() }
  }
  function select(theme: ThemeId) {
    if (!isThemeId(theme) || !active || !cacheAllowed || !state.ready || state.revoked || state.uncertain || confirmedRevision === null || !authUserId) return
    if (theme === state.theme && !state.error) return
    const sequence = ++mutationSequence
    readAbort?.abort()
    queued = { theme, sequence }
    failedTheme = null
    publish({ ...state, theme, saving: true, uncertain: false, error: null })
    void drain()
  }
  function retry() {
    if (!active || state.revoked) return
    if (state.uncertain) { void refresh(false, true, Boolean(state.error?.startsWith('主题已在其他位置更新'))); return }
    if (failedTheme) { select(failedTheme); return }
    void refresh()
  }
  function start() {
    if (active) return
    active = true
    epoch++
    if (cacheAllowed && authUserId) {
      const origin = Symbol('theme-preference-mount')
      listeningOrigin = origin
      stopListeningForWrites = listenForWriteSettlement(authUserId, (writeOrigin) => {
        if (writeOrigin !== origin && active && !state.revoked) void refresh()
      })
      void refresh(true)
    }
  }
  function dispose() {
    active = false
    epoch++
    stopListeningForWrites?.()
    stopListeningForWrites = null
    listeningOrigin = null
    readAbort?.abort()
    readAbort = null
    queued = null
    refreshAfterWrite = false
    failedTheme = null
    inFlight = false
    confirmed = DEFAULT_THEME
    confirmedRevision = null
    publish({ theme: DEFAULT_THEME, ready: preview, saving: false, uncertain: false, revisionKnown: false, error: null, revoked: false, notifyRevocation: false, localOnlyRevocation: false })
  }
  return { snapshot: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, start, dispose, refresh, select, retry, revoke }
}
