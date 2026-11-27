import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  sendOnlinePresenceHeartbeat,
  sendOnlinePresenceLeave,
  type OnlinePresenceHeartbeatResult,
  type OnlinePresenceSnapshot,
  type OnlinePresenceUser,
} from '@trada/shared/onlinePresence'

export type { OnlinePresenceSnapshot, OnlinePresenceUser }

export interface OnlinePresenceOptions {
  enabled?: boolean
  endpointBase?: string
  heartbeatIntervalMs?: number
  idleThresholdMs?: number
  refreshMinGapMs?: number
  hoverCloseDelayMs?: number
  heartbeat?: (clientId: string) => Promise<OnlinePresenceHeartbeatResult>
  leave?: (clientId: string) => void
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const DEFAULT_IDLE_THRESHOLD_MS = 180_000
const DEFAULT_REFRESH_MIN_GAP_MS = 5_000
const DEFAULT_HOVER_CLOSE_DELAY_MS = 140
const POINTER_MOVE_THROTTLE_MS = 5_000

function createClientId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function OnlinePresenceHandle({
  enabled = false,
  endpointBase,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  idleThresholdMs = DEFAULT_IDLE_THRESHOLD_MS,
  refreshMinGapMs = DEFAULT_REFRESH_MIN_GAP_MS,
  hoverCloseDelayMs = DEFAULT_HOVER_CLOSE_DELAY_MS,
  heartbeat,
  leave,
}: OnlinePresenceOptions) {
  const [snapshot, setSnapshot] = useState<OnlinePresenceSnapshot | null>(null)
  const [unauthorized, setUnauthorized] = useState(false)
  const [open, setOpen] = useState(false)
  const [mobileTopPx, setMobileTopPx] = useState<number | null>(null)
  const panelId = useId()
  const containerRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const clientIdRef = useRef<string>(createClientId())
  const lastActivityAtRef = useRef<number>(Date.now())
  const lastPointerMoveAtRef = useRef<number>(0)
  const lastSyncAtRef = useRef<number>(0)
  const wasIdleRef = useRef<boolean>(false)
  const requestSeqRef = useRef<number>(0)
  const inFlightSeqRef = useRef<number | null>(null)
  const disposedRef = useRef<boolean>(false)
  const unauthorizedRef = useRef<boolean>(false)
  const closeTimerRef = useRef<number | null>(null)
  const openedByHoverRef = useRef<boolean>(false)
  const heartbeatRef = useRef(heartbeat)
  heartbeatRef.current = heartbeat
  const leaveRef = useRef(leave)
  leaveRef.current = leave

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const scheduleHoverClose = useCallback(() => {
    cancelScheduledClose()
    if (typeof window === 'undefined') return
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      openedByHoverRef.current = false
      setOpen(false)
    }, hoverCloseDelayMs)
  }, [cancelScheduledClose, hoverCloseDelayMs])

  const triggerHeartbeat = useCallback(async (force = false) => {
    if (!enabled || disposedRef.current || unauthorizedRef.current) return
    if (!force && inFlightSeqRef.current !== null) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const now = Date.now()
    if (!force && now - lastActivityAtRef.current >= idleThresholdMs) {
      wasIdleRef.current = true
      return
    }
    if (!force && lastSyncAtRef.current > 0 && now - lastSyncAtRef.current < refreshMinGapMs) return

    const seq = requestSeqRef.current + 1
    requestSeqRef.current = seq
    inFlightSeqRef.current = seq
    try {
      const result = heartbeatRef.current
        ? await heartbeatRef.current(clientIdRef.current)
        : await sendOnlinePresenceHeartbeat({ clientId: clientIdRef.current, endpointBase })
      if (disposedRef.current || requestSeqRef.current !== seq) return
      if (result.status === 'unauthorized') {
        unauthorizedRef.current = true
        setUnauthorized(true)
        setOpen(false)
        return
      }
      if (result.status === 'ok') {
        lastSyncAtRef.current = Date.now()
        wasIdleRef.current = false
        setSnapshot(result.snapshot)
      }
    } finally {
      if (inFlightSeqRef.current === seq) {
        inFlightSeqRef.current = null
      }
    }
  }, [enabled, endpointBase, idleThresholdMs, refreshMinGapMs])

  const triggerLeave = useCallback(() => {
    if (!enabled || unauthorizedRef.current) return
    if (leaveRef.current) {
      leaveRef.current(clientIdRef.current)
      return
    }
    sendOnlinePresenceLeave({ clientId: clientIdRef.current, endpointBase })
  }, [enabled, endpointBase])

  useEffect(() => {
    if (!enabled) {
      setSnapshot(null)
      setUnauthorized(false)
      setOpen(false)
      unauthorizedRef.current = false
      return undefined
    }

    disposedRef.current = false
    unauthorizedRef.current = false
    setUnauthorized(false)
    lastActivityAtRef.current = Date.now()
    wasIdleRef.current = false

    const markActive = (immediateIfIdle = true) => {
      lastActivityAtRef.current = Date.now()
      if (immediateIfIdle && wasIdleRef.current) {
        wasIdleRef.current = false
        void triggerHeartbeat(true)
      }
    }

    const handlePointerMove = () => {
      const now = Date.now()
      if (now - lastPointerMoveAtRef.current < POINTER_MOVE_THROTTLE_MS) return
      lastPointerMoveAtRef.current = now
      markActive(true)
    }

    const handleActivity = () => {
      markActive(true)
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastActivityAtRef.current = Date.now()
        wasIdleRef.current = false
        void triggerHeartbeat(true)
      }
    }

    const handleOnline = () => {
      lastActivityAtRef.current = Date.now()
      void triggerHeartbeat(true)
    }

    const handlePageHide = () => {
      triggerLeave()
    }

    void triggerHeartbeat(true)
    const intervalId = window.setInterval(() => {
      void triggerHeartbeat(false)
    }, heartbeatIntervalMs)

    window.addEventListener('pointerdown', handleActivity, { passive: true })
    window.addEventListener('pointermove', handlePointerMove, { passive: true })
    window.addEventListener('keydown', handleActivity, { passive: true })
    window.addEventListener('touchstart', handleActivity, { passive: true })
    window.addEventListener('scroll', handleActivity, { passive: true, capture: true })
    window.addEventListener('focus', handleVisibility)
    window.addEventListener('online', handleOnline)
    window.addEventListener('pagehide', handlePageHide)
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      disposedRef.current = true
      inFlightSeqRef.current = null
      cancelScheduledClose()
      window.clearInterval(intervalId)
      window.removeEventListener('pointerdown', handleActivity)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('keydown', handleActivity)
      window.removeEventListener('touchstart', handleActivity)
      window.removeEventListener('scroll', handleActivity, true)
      window.removeEventListener('focus', handleVisibility)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('pagehide', handlePageHide)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [cancelScheduledClose, enabled, heartbeatIntervalMs, triggerHeartbeat, triggerLeave])

  useEffect(() => {
    if (!open) return undefined

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !containerRef.current?.contains(target)) {
        openedByHoverRef.current = false
        setOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      openedByHoverRef.current = false
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') return undefined

    const syncMobileHeaderOffset = () => {
      const mobileHeader = document.querySelector<HTMLElement>('.mobile-header')
      if (!mobileHeader) {
        setMobileTopPx(null)
        return
      }
      const rect = mobileHeader.getBoundingClientRect()
      setMobileTopPx(rect.height > 0 ? Math.round(rect.bottom) : null)
    }

    syncMobileHeaderOffset()
    window.addEventListener('resize', syncMobileHeaderOffset)
    const mobileHeader = document.querySelector<HTMLElement>('.mobile-header')
    const observer = typeof ResizeObserver === 'function' && mobileHeader
      ? new ResizeObserver(syncMobileHeaderOffset)
      : null
    if (observer && mobileHeader) observer.observe(mobileHeader)

    return () => {
      window.removeEventListener('resize', syncMobileHeaderOffset)
      observer?.disconnect()
    }
  }, [enabled])

  if (!enabled || unauthorized || !snapshot) return null

  const openPanel = (byHover: boolean) => {
    cancelScheduledClose()
    openedByHoverRef.current = byHover
    setOpen(true)
    lastActivityAtRef.current = Date.now()
    void triggerHeartbeat(false)
  }

  return (
    <aside
      ref={containerRef}
      aria-label="当前在线同事"
      className={`trada-online-presence${open ? ' trada-online-presence--open' : ''}`}
      style={mobileTopPx !== null ? ({ '--trada-online-presence-mobile-top': `${mobileTopPx}px` } as CSSProperties) : undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          openPanel(true)
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') {
          scheduleHoverClose()
        }
      }}
    >
      <button
        ref={triggerRef}
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        aria-label={`当前在线 ${snapshot.onlineCount} 人`}
        className="trada-online-presence__handle"
        type="button"
        onClick={() => {
          cancelScheduledClose()
          if (open && openedByHoverRef.current) {
            openedByHoverRef.current = false
            return
          }
          if (open) {
            openedByHoverRef.current = false
            setOpen(false)
          } else {
            openPanel(false)
          }
        }}
      >
        <span aria-hidden="true" className="trada-online-presence__dot" />
        <span className="trada-online-presence__count">{snapshot.onlineCount} 人在线</span>
        <ChevronDown aria-hidden="true" className="trada-online-presence__chevron" size={12} />
      </button>
      {open ? (
        <div
          aria-label="当前在线用户列表"
          className="trada-online-presence__panel"
          id={panelId}
          role="region"
        >
          <div className="trada-online-presence__header">
            <span>当前在线</span>
            <strong>{snapshot.onlineCount} 人</strong>
          </div>
          {snapshot.users.length > 0 ? (
            <ul className="trada-online-presence__list">
              {snapshot.users.map((user) => (
                <li className="trada-online-presence__item" key={user.id}>
                  <span aria-hidden="true" className="trada-online-presence__item-dot" />
                  <span className="trada-online-presence__item-name">{user.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="trada-online-presence__empty">暂无在线用户</p>
          )}
        </div>
      ) : null}
    </aside>
  )
}
