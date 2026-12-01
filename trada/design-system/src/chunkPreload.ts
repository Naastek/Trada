import { useCallback, useEffect, useMemo, useRef } from 'react'

export type ChunkLoader = () => Promise<unknown>
export type DataPrefetcher = () => Promise<unknown>

export interface ChunkPreloadItem {
  key: string
  load: ChunkLoader
  /** Optional read-only data prefetcher warmed on hover-intent / focus and after idle chunk preloads. */
  prefetchData?: DataPrefetcher
  /** Optional deduplication key for `prefetchData` when multiple nav items share the same payload (defaults to `key`). */
  dataKey?: string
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
  /** Hover-intent debounce (ms) before firing `prefetchData` on mouse enter (default: 80). */
  hoverIntentMs?: number
  /** Deduplication cooldown (ms) per `dataKey` before allowing another data prefetch (default: 15000). */
  dataPrefetchCooldownMs?: number
}

export interface ChunkPreloadController {
  preload: (key: string) => void
  getPreloadProps: (key: string) => {
    onMouseEnter: () => void
    onMouseLeave: () => void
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
const DEFAULT_HOVER_INTENT_MS = 80
const DEFAULT_DATA_PREFETCH_COOLDOWN_MS = 15_000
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
 * Schedules background idle chunk preloading and optional read-only data prefetching
 * after first-screen mount and bootstrap, while exposing immediate hover/focus preheating
 * (with hover-intent debounce for data prefetching) for sidebar navigation items.
 */
export function useIdleChunkPreload({
  enabled,
  activeKey = null,
  items,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  stepDelayMs = DEFAULT_STEP_DELAY_MS,
  hoverIntentMs = DEFAULT_HOVER_INTENT_MS,
  dataPrefetchCooldownMs = DEFAULT_DATA_PREFETCH_COOLDOWN_MS,
}: UseIdleChunkPreloadOptions): ChunkPreloadController {
  const startedKeysRef = useRef(new Set<string>())
  const idleFailedKeysRef = useRef(new Set<string>())
  const inFlightDataKeysRef = useRef(new Set<string>())
  const completedDataAtRef = useRef(new Map<string, number>())
  const idlePrefetchedDataKeysRef = useRef(new Set<string>())
  const hoverTimersRef = useRef(new Map<string, number>())
  const itemsRef = useRef(items)
  const activeKeyRef = useRef(activeKey)
  itemsRef.current = items
  activeKeyRef.current = activeKey

  const itemMap = useMemo(() => {
    const map = new Map<string, ChunkPreloadItem>()
    for (const item of items) {
      if (!map.has(item.key)) {
        map.set(item.key, item)
      }
    }
    return map
  }, [items])

  const itemMapRef = useRef(itemMap)
  itemMapRef.current = itemMap

  const itemsSignature = useMemo(
    () =>
      items
        .map((item) => `${item.key}:${item.priority ?? 0}:${item.prefetchData ? item.dataKey ?? item.key : ''}`)
        .join('|'),
    [items],
  )

  useEffect(() => {
    if (enabled && activeKey) {
      startedKeysRef.current.add(activeKey)
    }
  }, [enabled, activeKey])

  useEffect(() => {
    return () => {
      for (const timer of hoverTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      hoverTimersRef.current.clear()
    }
  }, [])

  const preloadChunkOnly = useCallback((key: string) => {
    if (!key || key === activeKeyRef.current) return
    if (startedKeysRef.current.has(key)) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const item = itemMapRef.current.get(key)
    if (!item) return

    startedKeysRef.current.add(key)
    void Promise.resolve()
      .then(() => item.load())
      .catch(() => {
        startedKeysRef.current.delete(key)
      })
  }, [])

  const runDataPrefetch = useCallback(
    (item: ChunkPreloadItem): Promise<void> | null => {
      if (!item.prefetchData) return null
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
      const dedupeKey = item.dataKey ?? item.key
      if (inFlightDataKeysRef.current.has(dedupeKey)) return null
      const lastCompletedAt = completedDataAtRef.current.get(dedupeKey)
      if (lastCompletedAt !== undefined && Date.now() - lastCompletedAt < dataPrefetchCooldownMs) {
        return null
      }

      inFlightDataKeysRef.current.add(dedupeKey)
      return Promise.resolve()
        .then(() => item.prefetchData?.())
        .then(() => {
          completedDataAtRef.current.set(dedupeKey, Date.now())
        })
        .catch(() => undefined)
        .finally(() => {
          inFlightDataKeysRef.current.delete(dedupeKey)
        })
    },
    [dataPrefetchCooldownMs],
  )

  const preloadDataByKey = useCallback(
    (key: string) => {
      if (!key || key === activeKeyRef.current) return
      const item = itemMapRef.current.get(key)
      if (!item?.prefetchData) return
      void runDataPrefetch(item)
    },
    [runDataPrefetch],
  )

  const cancelHoverIntent = useCallback((key: string) => {
    const existing = hoverTimersRef.current.get(key)
    if (existing !== undefined) {
      window.clearTimeout(existing)
      hoverTimersRef.current.delete(key)
    }
  }, [])

  const preload = useCallback(
    (key: string) => {
      preloadChunkOnly(key)
      preloadDataByKey(key)
    },
    [preloadChunkOnly, preloadDataByKey],
  )

  const getPreloadProps = useCallback(
    (key: string) => ({
      onMouseEnter: () => {
        preloadChunkOnly(key)
        if (!key || key === activeKeyRef.current) return
        const item = itemMapRef.current.get(key)
        if (!item?.prefetchData) return
        cancelHoverIntent(key)
        if (hoverIntentMs <= 0 || typeof window === 'undefined') {
          preloadDataByKey(key)
          return
        }
        const timer = window.setTimeout(() => {
          hoverTimersRef.current.delete(key)
          preloadDataByKey(key)
        }, hoverIntentMs)
        hoverTimersRef.current.set(key, timer)
      },
      onMouseLeave: () => {
        cancelHoverIntent(key)
      },
      onFocus: () => {
        cancelHoverIntent(key)
        preloadChunkOnly(key)
        preloadDataByKey(key)
      },
    }),
    [cancelHoverIntent, hoverIntentMs, preloadChunkOnly, preloadDataByKey],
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

    const pickNextTask = ():
      | { kind: 'chunk'; item: ChunkPreloadItem }
      | { kind: 'data'; item: ChunkPreloadItem }
      | null => {
      const sorted = sortPreloadItems(itemsRef.current)
      for (const item of sorted) {
        if (item.key === activeKeyRef.current) continue
        if (startedKeysRef.current.has(item.key)) continue
        if (idleFailedKeysRef.current.has(item.key)) continue
        return { kind: 'chunk', item }
      }
      for (const item of sorted) {
        if (!item.prefetchData) continue
        if (item.key === activeKeyRef.current) continue
        const dedupeKey = item.dataKey ?? item.key
        if (idlePrefetchedDataKeysRef.current.has(dedupeKey)) continue
        if (inFlightDataKeysRef.current.has(dedupeKey)) continue
        const lastCompletedAt = completedDataAtRef.current.get(dedupeKey)
        if (lastCompletedAt !== undefined && Date.now() - lastCompletedAt < dataPrefetchCooldownMs) {
          idlePrefetchedDataKeysRef.current.add(dedupeKey)
          continue
        }
        return { kind: 'data', item }
      }
      return null
    }

    const scheduleIdleStep = () => {
      if (cancelled || !isBackgroundPreloadAllowed()) return
      if (!pickNextTask()) return

      const runStep = () => {
        idleHandle = null
        usingNativeIdle = false
        if (cancelled || !isBackgroundPreloadAllowed()) return

        const next = pickNextTask()
        if (!next) return

        if (next.kind === 'chunk') {
          startedKeysRef.current.add(next.item.key)
          void Promise.resolve()
            .then(() => next.item.load())
            .catch(() => {
              startedKeysRef.current.delete(next.item.key)
              idleFailedKeysRef.current.add(next.item.key)
            })
            .finally(() => {
              if (!cancelled) {
                scheduleNext(stepDelayMs)
              }
            })
          return
        }

        const dedupeKey = next.item.dataKey ?? next.item.key
        idlePrefetchedDataKeysRef.current.add(dedupeKey)
        const pending = runDataPrefetch(next.item)
        void Promise.resolve(pending).finally(() => {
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
      if (!pickNextTask()) return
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
  }, [enabled, itemsSignature, initialDelayMs, idleTimeoutMs, stepDelayMs, dataPrefetchCooldownMs, runDataPrefetch])

  return useMemo(() => ({ preload, getPreloadProps }), [preload, getPreloadProps])
}
