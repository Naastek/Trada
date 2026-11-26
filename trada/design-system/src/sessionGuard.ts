import { useEffect, useRef, useState } from 'react'

export const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000
export const SESSION_KEEPALIVE_INTERVAL_MS = 10 * 60 * 1000
export const SESSION_REVOKED_EVENT = 'trada:session-revoked'
export const SESSION_REVOKED_STORAGE_KEY = 'trada:session-revoked-at'

const ACTIVITY_EVENT_NAMES = ['pointerdown', 'click', 'keydown', 'wheel', 'touchstart'] as const
const SESSION_EXPIRED_ALLOW_SELECTOR = '[data-session-expired-allow="true"]'

export interface IdleSessionGuardOptions {
  enabled?: boolean
  idleTimeoutMs?: number
  keepAliveIntervalMs?: number
  sessionExpiredEventName?: string
  keepAlive?: (signal: AbortSignal) => Promise<unknown> | unknown
  passAuthKeepAlive?: (signal: AbortSignal) => Promise<unknown> | unknown
  checkSession?: (renew: boolean, signal: AbortSignal) => Promise<{ trusted: boolean } | null>
}

function isAllowedAfterExpiration(event: Event) {
  const target = event.target

  return target instanceof Element && Boolean(target.closest(SESSION_EXPIRED_ALLOW_SELECTOR))
}

function stopExpiredInteraction(event: Event) {
  if (isAllowedAfterExpiration(event)) {
    return
  }

  event.preventDefault()
  event.stopPropagation()

  if (typeof event.stopImmediatePropagation === 'function') {
    event.stopImmediatePropagation()
  }
}

export function notifySessionRevoked() {
  if (typeof window === 'undefined') return

  window.dispatchEvent(new window.Event(SESSION_REVOKED_EVENT))
  try {
    const nonce = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
    window.localStorage.setItem(SESSION_REVOKED_STORAGE_KEY, `${Date.now()}:${nonce}`)
  } catch {
    // Storage can be unavailable in restricted browser modes; the current-tab event still applies.
  }
}

export function useIdleSessionGuard({
  enabled = true,
  idleTimeoutMs = SESSION_IDLE_TIMEOUT_MS,
  keepAliveIntervalMs = SESSION_KEEPALIVE_INTERVAL_MS,
  sessionExpiredEventName,
  keepAlive,
  passAuthKeepAlive,
  checkSession: readSessionPolicy,
}: IdleSessionGuardOptions = {}) {
  const [sessionExpired, setSessionExpired] = useState(false)
  const expiredRef = useRef(false)
  const keepAliveRef = useRef(keepAlive)
  const passAuthKeepAliveRef = useRef(passAuthKeepAlive)

  useEffect(() => {
    keepAliveRef.current = keepAlive
  }, [keepAlive])

  useEffect(() => {
    passAuthKeepAliveRef.current = passAuthKeepAlive
  }, [passAuthKeepAlive])

  useEffect(() => {
    expiredRef.current = sessionExpired
  }, [sessionExpired])

  useEffect(() => {
    if (!enabled) {
      expiredRef.current = false
      setSessionExpired(false)
      return undefined
    }

    let lastActivityAt = Date.now()
    let lastKeepAliveAt = Date.now()
    let idleTimer: number | null = null
    let trusted: boolean | undefined
    let lastTrustedRenewalAt = Number.NEGATIVE_INFINITY
    let sessionCheckInFlight = false
    const sessionCheckController = new AbortController()
    let keepAliveInFlight = false
    let keepAliveAbortController: AbortController | null = null

    function clearIdleTimer() {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer)
        idleTimer = null
      }
    }

    function markExpired() {
      clearIdleTimer()
      expiredRef.current = true
      setSessionExpired(true)
    }

    function handleAppSessionExpired() {
      notifySessionRevoked()
    }

    function handleStorage(event: StorageEvent) {
      if (event.key === SESSION_REVOKED_STORAGE_KEY && event.newValue !== null) {
        markExpired()
      }
    }

    async function checkSession(renew = false) {
      const signal = sessionCheckController.signal
      if (!readSessionPolicy || expiredRef.current || sessionCheckInFlight || signal.aborted) return
      sessionCheckInFlight = true
      try {
        const policy = await readSessionPolicy(renew, signal)
        if (signal.aborted || expiredRef.current) return
        if (policy === null) {
          notifySessionRevoked()
          return
        }
        trusted = policy.trusted
        if (renew && trusted) lastTrustedRenewalAt = Date.now()
        scheduleIdleTimer()
      } catch {
        // Temporary network failure leaves the current policy in effect.
      } finally {
        sessionCheckInFlight = false
      }
    }

    function handleVisibility() {
      if (document.visibilityState === 'visible' && trusted !== false) void checkSession()
    }

    function scheduleIdleTimer() {
      clearIdleTimer()
      if (expiredRef.current || trusted) return

      const elapsedMs = Date.now() - lastActivityAt
      const remainingMs = Math.max(0, idleTimeoutMs - elapsedMs)

      idleTimer = window.setTimeout(() => {
        if (Date.now() - lastActivityAt >= idleTimeoutMs) {
          markExpired()
          return
        }

        scheduleIdleTimer()
      }, remainingMs)
    }

    function renewActiveSession() {
      const keepAliveTask = keepAliveRef.current
      const passAuthKeepAliveTask = passAuthKeepAliveRef.current

      if (
        expiredRef.current ||
        document.visibilityState !== 'visible' ||
        lastActivityAt <= lastKeepAliveAt ||
        keepAliveInFlight ||
        (!keepAliveTask && !passAuthKeepAliveTask)
      ) {
        return
      }

      lastKeepAliveAt = Date.now()
      keepAliveInFlight = true
      const abortController = new AbortController()
      keepAliveAbortController = abortController

      const tasks = [keepAliveTask, passAuthKeepAliveTask].filter(
        (task): task is (signal: AbortSignal) => Promise<unknown> | unknown => Boolean(task),
      )

      void Promise.all(tasks.map(async (task) => {
        try {
          await task(abortController.signal)
        } catch {
          // Keepalive is best-effort; a 401 response should dispatch the configured expiration event.
        }
      })).finally(() => {
        keepAliveInFlight = false
        if (keepAliveAbortController === abortController) {
          keepAliveAbortController = null
        }
      })
    }

    function handleActivity(event: Event) {
      if (expiredRef.current) {
        stopExpiredInteraction(event)
        return
      }

      if (!trusted && Date.now() - lastActivityAt >= idleTimeoutMs) {
        markExpired()
        stopExpiredInteraction(event)
        return
      }

      lastActivityAt = Date.now()
      scheduleIdleTimer()
      if (trusted && event.isTrusted && document.visibilityState === 'visible' &&
          lastActivityAt - lastTrustedRenewalAt >= keepAliveIntervalMs) {
        void checkSession(true)
      }

      if (lastActivityAt - lastKeepAliveAt >= keepAliveIntervalMs) {
        renewActiveSession()
      }
    }

    const keepAliveTimer = window.setInterval(renewActiveSession, keepAliveIntervalMs)

    const listenerOptions = { capture: true }

    for (const eventName of ACTIVITY_EVENT_NAMES) {
      window.addEventListener(eventName, handleActivity, listenerOptions)
    }

    if (sessionExpiredEventName) {
      window.addEventListener(sessionExpiredEventName, handleAppSessionExpired)
    }
    window.addEventListener(SESSION_REVOKED_EVENT, markExpired)
    window.addEventListener('storage', handleStorage)

    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('focus', handleVisibility)
    scheduleIdleTimer()
    void checkSession()

    return () => {
      sessionCheckController.abort()
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('focus', handleVisibility)
      clearIdleTimer()
      window.clearInterval(keepAliveTimer)
      keepAliveAbortController?.abort()

      for (const eventName of ACTIVITY_EVENT_NAMES) {
        window.removeEventListener(eventName, handleActivity, listenerOptions)
      }

      if (sessionExpiredEventName) {
        window.removeEventListener(sessionExpiredEventName, handleAppSessionExpired)
      }
      window.removeEventListener(SESSION_REVOKED_EVENT, markExpired)
      window.removeEventListener('storage', handleStorage)
    }
  }, [enabled, idleTimeoutMs, keepAliveIntervalMs, sessionExpiredEventName, readSessionPolicy])

  return sessionExpired
}

export interface UnsavedChangesGuardOptions {
  /** Optional returnValue for beforeunload (default ''). */
  returnValue?: string
  /** Optional extra callback when beforeunload fires while dirty. */
  onBeforeUnload?: (event: BeforeUnloadEvent) => void
  /** Optional extra callback when trada:before-page-refresh fires while dirty. */
  onBeforePageRefresh?: (event: Event) => void
}

type UnsavedGuardEntry = {
  isDirty: () => boolean
}

type UnsavedRegistry = {
  entries: Set<UnsavedGuardEntry>
  listeners: Set<() => void>
  lastDirty: boolean
  bypassActive: boolean
  bypassTimer: number | null
}

const UNSAVED_REGISTRY_SYMBOL = Symbol.for('trada.sessionGuard.unsavedRegistry')
let fallbackUnsavedRegistry: UnsavedRegistry | null = null

function createUnsavedRegistry(): UnsavedRegistry {
  return {
    entries: new Set(),
    listeners: new Set(),
    lastDirty: false,
    bypassActive: false,
    bypassTimer: null,
  }
}

function getUnsavedRegistry(): UnsavedRegistry {
  if (typeof window === 'undefined') {
    if (!fallbackUnsavedRegistry) fallbackUnsavedRegistry = createUnsavedRegistry()
    return fallbackUnsavedRegistry
  }
  const host = window as Window & { [UNSAVED_REGISTRY_SYMBOL]?: UnsavedRegistry }
  if (!host[UNSAVED_REGISTRY_SYMBOL]) {
    host[UNSAVED_REGISTRY_SYMBOL] = createUnsavedRegistry()
  }
  return host[UNSAVED_REGISTRY_SYMBOL]
}

function evaluateUnsavedRegistry(registry: UnsavedRegistry): boolean {
  for (const entry of registry.entries) {
    if (entry.isDirty()) return true
  }
  return false
}

function syncUnsavedRegistry(registry: UnsavedRegistry): boolean {
  const dirty = evaluateUnsavedRegistry(registry)
  if (dirty !== registry.lastDirty) {
    registry.lastDirty = dirty
    for (const listener of [...registry.listeners]) {
      listener()
    }
  }
  return dirty
}

/** Returns whether any active `useUnsavedChangesGuard` on the current window currently reports unsaved edits. */
export function hasActiveUnsavedChanges(): boolean {
  return syncUnsavedRegistry(getUnsavedRegistry())
}

/**
 * Temporarily allows the next reload to proceed without triggering `useUnsavedChangesGuard`'s
 * `beforeunload` prompt (used after explicit in-app confirmation).
 */
export function allowBeforeUnloadOnce(durationMs = 2000): void {
  const registry = getUnsavedRegistry()
  registry.bypassActive = true
  if (typeof window === 'undefined') return
  if (registry.bypassTimer !== null) {
    window.clearTimeout(registry.bypassTimer)
  }
  const clearBypass = () => {
    registry.bypassActive = false
    if (registry.bypassTimer !== null) {
      window.clearTimeout(registry.bypassTimer)
      registry.bypassTimer = null
    }
    window.removeEventListener('pageshow', clearBypass)
  }
  window.addEventListener('pageshow', clearBypass, { once: true })
  registry.bypassTimer = window.setTimeout(clearBypass, durationMs)
}

/** Subscribes to live unsaved-change state across all `useUnsavedChangesGuard` registrations on the current window. */
export function useHasUnsavedChanges(): boolean {
  const [dirty, setDirty] = useState(() => hasActiveUnsavedChanges())

  useEffect(() => {
    const registry = getUnsavedRegistry()
    const sync = () => setDirty(syncUnsavedRegistry(registry))
    registry.listeners.add(sync)
    sync()

    let scheduledSync: number | null = null
    const scheduleSync = () => {
      if (scheduledSync !== null) return
      scheduledSync = window.setTimeout(() => {
        scheduledSync = null
        sync()
      }, 0)
    }

    window.addEventListener('input', scheduleSync, true)
    window.addEventListener('change', scheduleSync, true)
    window.addEventListener('pointerup', scheduleSync, true)

    return () => {
      registry.listeners.delete(sync)
      if (scheduledSync !== null) window.clearTimeout(scheduledSync)
      window.removeEventListener('input', scheduleSync, true)
      window.removeEventListener('change', scheduleSync, true)
      window.removeEventListener('pointerup', scheduleSync, true)
    }
  }, [])

  return dirty
}

/**
 * Protects unsaved drafts against both browser unload (`beforeunload`)
 * and mobile pull-to-refresh (`trada:before-page-refresh`).
 */
export function useUnsavedChangesGuard(
  dirty: boolean | (() => boolean),
  options: UnsavedChangesGuardOptions = {},
) {
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const optionsRef = useRef(options)
  optionsRef.current = options
  const active = typeof dirty === 'function' ? true : dirty

  const entryRef = useRef<UnsavedGuardEntry | null>(null)
  if (!entryRef.current) {
    entryRef.current = {
      isDirty: () => Boolean(typeof dirtyRef.current === 'function' ? dirtyRef.current() : dirtyRef.current),
    }
  }

  useEffect(() => {
    if (!active) return undefined

    const registry = getUnsavedRegistry()
    const entry = entryRef.current!
    const isDirty = () => entry.isDirty()

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (registry.bypassActive || !isDirty()) return
      event.preventDefault()
      event.returnValue = optionsRef.current.returnValue ?? ''
      optionsRef.current.onBeforeUnload?.(event)
    }

    const handleBeforePageRefresh = (event: Event) => {
      if (registry.bypassActive || !isDirty()) return
      event.preventDefault()
      optionsRef.current.onBeforePageRefresh?.(event)
    }

    registry.entries.add(entry)
    syncUnsavedRegistry(registry)
    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('trada:before-page-refresh', handleBeforePageRefresh)
    return () => {
      registry.entries.delete(entry)
      syncUnsavedRegistry(registry)
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('trada:before-page-refresh', handleBeforePageRefresh)
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    syncUnsavedRegistry(getUnsavedRegistry())
  })
}
