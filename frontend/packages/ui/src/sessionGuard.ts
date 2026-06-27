import { useEffect, useRef, useState } from 'react'

export const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000
export const SESSION_KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000

const ACTIVITY_EVENT_NAMES = ['pointerdown', 'click', 'keydown', 'wheel', 'touchstart'] as const
const SESSION_EXPIRED_ALLOW_SELECTOR = '[data-session-expired-allow="true"]'

export interface IdleSessionGuardOptions {
  enabled?: boolean
  idleTimeoutMs?: number
  keepAliveIntervalMs?: number
  sessionExpiredEventName?: string
  keepAlive?: () => Promise<unknown> | unknown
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

export function useIdleSessionGuard({
  enabled = true,
  idleTimeoutMs = SESSION_IDLE_TIMEOUT_MS,
  keepAliveIntervalMs = SESSION_KEEPALIVE_INTERVAL_MS,
  sessionExpiredEventName,
  keepAlive,
}: IdleSessionGuardOptions = {}) {
  const [sessionExpired, setSessionExpired] = useState(false)
  const expiredRef = useRef(false)
  const keepAliveRef = useRef(keepAlive)

  useEffect(() => {
    keepAliveRef.current = keepAlive
  }, [keepAlive])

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

    function scheduleIdleTimer() {
      clearIdleTimer()
      if (expiredRef.current) {
        return
      }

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

    function handleActivity(event: Event) {
      if (expiredRef.current) {
        stopExpiredInteraction(event)
        return
      }

      if (Date.now() - lastActivityAt >= idleTimeoutMs) {
        markExpired()
        stopExpiredInteraction(event)
        return
      }

      lastActivityAt = Date.now()
      scheduleIdleTimer()
    }

    const keepAliveTimer = window.setInterval(() => {
      if (expiredRef.current || lastActivityAt <= lastKeepAliveAt || !keepAliveRef.current) {
        return
      }

      lastKeepAliveAt = Date.now()

      try {
        void Promise.resolve(keepAliveRef.current()).catch(() => undefined)
      } catch {
        // Keepalive is best-effort; a 401 response should dispatch the configured expiration event.
      }
    }, keepAliveIntervalMs)

    const listenerOptions = { capture: true }

    for (const eventName of ACTIVITY_EVENT_NAMES) {
      window.addEventListener(eventName, handleActivity, listenerOptions)
    }

    if (sessionExpiredEventName) {
      window.addEventListener(sessionExpiredEventName, markExpired)
    }

    scheduleIdleTimer()

    return () => {
      clearIdleTimer()
      window.clearInterval(keepAliveTimer)

      for (const eventName of ACTIVITY_EVENT_NAMES) {
        window.removeEventListener(eventName, handleActivity, listenerOptions)
      }

      if (sessionExpiredEventName) {
        window.removeEventListener(sessionExpiredEventName, markExpired)
      }
    }
  }, [enabled, idleTimeoutMs, keepAliveIntervalMs, sessionExpiredEventName])

  return sessionExpired
}
