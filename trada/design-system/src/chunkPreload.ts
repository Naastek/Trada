import { useCallback, useEffect, useMemo, useRef } from 'react'

export type ChunkLoader = () => Promise<unknown>

export interface ChunkPreloadItem {
  key: string
  load: ChunkLoader
  /** Lower number runs first in the background idle queue (default: 0). */
  priority?: number
}

export interface UseIdleChunkPreloadOptions {
  /** Must become true only after the first screen is mounted and initial bootstrap/auth data is ready. */
  enabled: boolean
  /** Currently active view/page key; skipped from background preloading. */
  activeKey?: string | null
  /** Visible menu/view items for the current account, in priority order. */
  items: readonly ChunkPreloadItem[]
  /** Delay (ms) after `enabled` becomes true before starting background preloads (default: 400). */
  initialDelayMs?: number
  /** Timeout (ms) passed to `requestIdleCallback` (default: 2000). */
  idleTimeoutMs?: number
  /** Delay (ms) between consecutive background chunk preloads (default: 120). */
  stepDelayMs?: number
}

export interface ChunkPreloadController {
  preload: (key: string) => void
  getPreloadProps: (key: string) => {
    onMouseEnter: () => void
    onFocus: () => void
  }
}

interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

interface NavigatorWithConnection extends Navigator {
  connection?: NetworkInformationLike
}

const DEFAULT_INITIAL_DELAY_MS = 400
const DEFAULT_IDLE_TIMEOUT_MS = 2000
const DEFAULT_STEP_DELAY_MS = 120
const FALLBACK_IDLE_DELAY_MS = 50

/**
 * Returns false when the browser is offline, hidden, in data-saver mode,
 * or on a slow 2G/slow-2g connection so background preloading pauses/skips.
 */
export function isBackgroundPreloadAllowed(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false
  }
  if (document.hidden) {
    return false
  }
  if (typeof navigator !== 'undefined') {
    if (navigator.onLine === false) {
      return false
    }
    const connection = (navigator as NavigatorWithConnection).connection
    if (connection?.saveData === true) {
      return false
    }
    if (connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g') {
      return false
    }
  }
  return true
}

function sortPreloadItems(items: readonly ChunkPreloadItem[]): ChunkPreloadItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const priorityDiff = (a.item.priority ?? 0) - (b.item.priority ?? 0)
      return priorityDiff !== 0 ? priorityDiff : a.index - b.index
    })
    .map(({ item }) => item)
}

/**
 * Schedules background idle chunk preloading after first-screen mount and bootstrap,
 * while exposing immediate hover/focus preheating for sidebar navigation items.
 */
export function useIdleChunkPreload({
  enabled,
  activeKey = null,
  items,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  stepDelayMs = DEFAULT_STEP_DELAY_MS,
}: UseIdleChunkPreloadOptions): ChunkPreloadController {
  const startedKeysRef = useRef(new Set<string>())
  const idleFailedKeysRef = useRef(new Set<string>())
  const itemsRef = useRef(items)
  const activeKeyRef = useRef(activeKey)
  itemsRef.current = items
  activeKeyRef.current = activeKey

  const loaderMap = useMemo(() => {
    const map = new Map<string, ChunkLoader>()
    for (const item of items) {
      if (!map.has(item.key)) {
        map.set(item.key, item.load)
      }
    }
    return map
  }, [items])

  const loaderMapRef = useRef(loaderMap)
  loaderMapRef.current = loaderMap

  const itemsSignature = useMemo(
    () => items.map((item) => `${item.key}:${item.priority ?? 0}`).join('|'),
    [items],
  )

  useEffect(() => {
    if (enabled && activeKey) {
      startedKeysRef.current.add(activeKey)
    }
  }, [enabled, activeKey])

  const preload = useCallback((key: string) => {
    if (!key || key === activeKeyRef.current) return
    if (startedKeysRef.current.has(key)) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const load = loaderMapRef.current.get(key)
    if (!load) return

    startedKeysRef.current.add(key)
    void Promise.resolve()
      .then(() => load())
      .catch(() => {
        startedKeysRef.current.delete(key)
      })
  }, [])

  const getPreloadProps = useCallback(
    (key: string) => ({
      onMouseEnter: () => preload(key),
      onFocus: () => preload(key),
    }),
    [preload],
  )

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined
    }

    let cancelled = false
    let stepTimer: number | null = null
    let idleHandle: number | null = null
    let usingNativeIdle = false

    const clearScheduled = () => {
      if (stepTimer !== null) {
        window.clearTimeout(stepTimer)
        stepTimer = null
      }
      if (idleHandle !== null) {
        if (usingNativeIdle && typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(idleHandle)
        } else {
          window.clearTimeout(idleHandle)
        }
        idleHandle = null
        usingNativeIdle = false
      }
    }

    const pickNextItem = (): ChunkPreloadItem | null => {
      const sorted = sortPreloadItems(itemsRef.current)
      for (const item of sorted) {
        if (item.key === activeKeyRef.current) continue
        if (startedKeysRef.current.has(item.key)) continue
        if (idleFailedKeysRef.current.has(item.key)) continue
        return item
      }
      return null
    }

    const scheduleIdleStep = () => {
      if (cancelled || !isBackgroundPreloadAllowed()) return
      if (!pickNextItem()) return

      const runStep = () => {
        idleHandle = null
        usingNativeIdle = false
        if (cancelled || !isBackgroundPreloadAllowed()) return

        const next = pickNextItem()
        if (!next) return

        startedKeysRef.current.add(next.key)
        void Promise.resolve()
          .then(() => next.load())
          .catch(() => {
            startedKeysRef.current.delete(next.key)
            idleFailedKeysRef.current.add(next.key)
          })
          .finally(() => {
            if (!cancelled) {
              scheduleNext(stepDelayMs)
            }
          })
      }

      if (typeof window.requestIdleCallback === 'function') {
        usingNativeIdle = true
        idleHandle = window.requestIdleCallback(runStep, { timeout: idleTimeoutMs })
      } else {
        usingNativeIdle = false
        idleHandle = window.setTimeout(runStep, FALLBACK_IDLE_DELAY_MS)
      }
    }

    const scheduleNext = (waitMs: number) => {
      if (cancelled) return
      if (!pickNextItem()) return
      if (!isBackgroundPreloadAllowed()) return
      if (stepTimer !== null || idleHandle !== null) return

      if (waitMs <= 0) {
        scheduleIdleStep()
      } else {
        stepTimer = window.setTimeout(() => {
          stepTimer = null
          scheduleIdleStep()
        }, waitMs)
      }
    }

    const handleResume = () => {
      if (cancelled) return
      if (!isBackgroundPreloadAllowed()) {
        clearScheduled()
        return
      }
      scheduleNext(stepDelayMs)
    }

    document.addEventListener('visibilitychange', handleResume)
    window.addEventListener('online', handleResume)

    scheduleNext(initialDelayMs)

    return () => {
      cancelled = true
      clearScheduled()
      document.removeEventListener('visibilitychange', handleResume)
      window.removeEventListener('online', handleResume)
    }
  }, [enabled, itemsSignature, initialDelayMs, idleTimeoutMs, stepDelayMs])

  return useMemo(() => ({ preload, getPreloadProps }), [preload, getPreloadProps])
}
