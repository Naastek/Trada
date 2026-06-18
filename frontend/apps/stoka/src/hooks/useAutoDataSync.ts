import { useEffect, useRef } from 'react'
import { STOKA_DATA_CHANGED_EVENT } from '../api/client'

export function useAutoDataSync(
  reload: () => Promise<unknown>,
  {
    enabled = true,
    intervalMs = 60000,
  }: {
    enabled?: boolean
    intervalMs?: number
  } = {},
) {
  const reloadRef = useRef(reload)

  useEffect(() => {
    reloadRef.current = reload
  }, [reload])

  useEffect(() => {
    if (!enabled) return undefined

    let disposed = false
    let inFlight = false

    function isVisible() {
      return typeof document === 'undefined' || document.visibilityState !== 'hidden'
    }

    function runSync() {
      if (disposed || inFlight || !isVisible()) return
      inFlight = true
      void reloadRef.current()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
        })
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') runSync()
    }

    const intervalId = window.setInterval(runSync, intervalMs)
    window.addEventListener('focus', runSync)
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, runSync)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      disposed = true
      window.clearInterval(intervalId)
      window.removeEventListener('focus', runSync)
      window.removeEventListener(STOKA_DATA_CHANGED_EVENT, runSync)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [enabled, intervalMs])
}
