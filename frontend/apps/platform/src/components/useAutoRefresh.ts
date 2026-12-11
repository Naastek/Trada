import { useEffect, useRef } from 'react'

export const DEFAULT_ADMIN_AUTO_REFRESH_INTERVAL_MS = 30_000
export const DEFAULT_ADMIN_FOCUS_DEBOUNCE_MS = 4_000

/**
 * Silent background auto-refresh for PassAuth admin views.
 * - Polls every 30s while the page is visible and online.
 * - Refreshes immediately (with a short debounce) when the tab becomes visible or window regains focus.
 * - Never overlaps concurrent requests and never flashes loading skeletons.
 */
export function useAutoRefresh({
  onRefresh,
  enabled = true,
  intervalMs = DEFAULT_ADMIN_AUTO_REFRESH_INTERVAL_MS,
  focusDebounceMs = DEFAULT_ADMIN_FOCUS_DEBOUNCE_MS,
}: {
  onRefresh: () => Promise<void> | void
  enabled?: boolean
  intervalMs?: number
  focusDebounceMs?: number
}) {
  const onRefreshRef = useRef(onRefresh)
  const inFlightRef = useRef(false)
  const lastTriggeredAtRef = useRef(0)

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    if (!enabled) return undefined

    let disposed = false

    const runRefresh = (respectFocusDebounce: boolean) => {
      if (disposed || inFlightRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      const now = Date.now()
      if (respectFocusDebounce && lastTriggeredAtRef.current > 0 && now - lastTriggeredAtRef.current < focusDebounceMs) {
        return
      }
      lastTriggeredAtRef.current = now
      inFlightRef.current = true
      void Promise.resolve(onRefreshRef.current()).finally(() => {
        inFlightRef.current = false
      })
    }

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      runRefresh(true)
    }

    const timerId = window.setInterval(() => {
      runRefresh(false)
    }, intervalMs)

    document.addEventListener('visibilitychange', handleVisibilityOrFocus)
    window.addEventListener('focus', handleVisibilityOrFocus)

    return () => {
      disposed = true
      window.clearInterval(timerId)
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus)
      window.removeEventListener('focus', handleVisibilityOrFocus)
    }
  }, [enabled, focusDebounceMs, intervalMs])
}
