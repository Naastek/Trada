import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { triggerHaptic } from './haptics'
import { MotionList, MotionSurface } from './motion'

export type ToastTone = 'info' | 'loading' | 'success' | 'error'

export type ToastItem = {
  id: string
  message: string
  tone: ToastTone
  exiting?: boolean
}

const TOAST_EXIT_DURATION_MS = 120

function shouldAnimateToastExit() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export type ToastEventDetail = {
  action?: 'show' | 'update' | 'dismiss'
  durationMs?: number | null
  id?: string
  message?: string
  tone?: ToastTone
}

export type ToastToneResolver = (message: string) => ToastTone

export type ToastOptions = {
  durationMs?: number | null
}

export type ToastDispatcher = {
  (message: string, tone?: ToastTone, options?: ToastOptions): string | false
  dismiss: (id: string) => boolean
  update: (id: string, message: string, tone?: ToastTone, options?: ToastOptions) => boolean
}

export const DEFAULT_TOAST_DURATION_MS = 3200

let toastSequence = 0

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

function normalizeMessage(message: string) {
  return message.trim()
}

function nextToastId() {
  return `toast-${Date.now()}-${++toastSequence}`
}

function dispatchToastEvent(eventName: string, detail: ToastEventDetail) {
  if (typeof window === 'undefined') return false
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(eventName, { detail }))
  return true
}

/**
 * Creates an App-local event adapter. Event names and business wording stay at
 * the call site; the shared seam owns delivery, queue, loading lifecycle,
 * accessibility, placement, and motion.
 */
export function createToastDispatcher(eventName: string, resolveTone?: ToastToneResolver): ToastDispatcher {
  const dispatch = ((message: string, tone?: ToastTone, options: ToastOptions = {}) => {
    const normalizedMessage = normalizeMessage(message)
    if (!normalizedMessage) return false

    const id = nextToastId()
    if (!dispatchToastEvent(eventName, {
      action: 'show',
      durationMs: options.durationMs,
      id,
      message: normalizedMessage,
      tone: tone ?? resolveTone?.(normalizedMessage) ?? 'info',
    })) return false
    return id
  }) as ToastDispatcher

  dispatch.update = (id: string, message: string, tone?: ToastTone, options: ToastOptions = {}) => {
    const normalizedId = id.trim()
    const normalizedMessage = normalizeMessage(message)
    if (!normalizedId || !normalizedMessage) return false
    return dispatchToastEvent(eventName, {
      action: 'update',
      durationMs: options.durationMs,
      id: normalizedId,
      message: normalizedMessage,
      tone: tone ?? resolveTone?.(normalizedMessage) ?? 'info',
    })
  }

  dispatch.dismiss = (id: string) => {
    const normalizedId = id.trim()
    if (!normalizedId) return false
    return dispatchToastEvent(eventName, { action: 'dismiss', id: normalizedId })
  }

  return dispatch
}

export function useToast({ durationMs = DEFAULT_TOAST_DURATION_MS }: { durationMs?: number } = {}) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const timersRef = useRef(new Map<string, number>())
  const exitTimersRef = useRef(new Map<string, number>())

  const clearToastTimer = useCallback((id: string) => {
    const timer = timersRef.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timersRef.current.delete(id)
    }
    const exitTimer = exitTimersRef.current.get(id)
    if (exitTimer !== undefined) {
      window.clearTimeout(exitTimer)
      exitTimersRef.current.delete(id)
    }
  }, [])

  const removeToast = useCallback((id: string) => {
    clearToastTimer(id)
    if (!shouldAnimateToastExit()) {
      setToasts((rows) => rows.filter((row) => row.id !== id))
      return
    }
    setToasts((rows) => rows.map((row) => (row.id === id ? { ...row, exiting: true } : row)))
    const exitTimer = window.setTimeout(() => {
      exitTimersRef.current.delete(id)
      setToasts((rows) => rows.filter((row) => row.id !== id))
    }, TOAST_EXIT_DURATION_MS)
    exitTimersRef.current.set(id, exitTimer)
  }, [clearToastTimer])

  const scheduleToastRemoval = useCallback((id: string, tone: ToastTone, requestedDurationMs?: number | null) => {
    clearToastTimer(id)
    const resolvedDurationMs = requestedDurationMs === undefined
      ? tone === 'loading' ? null : durationMs
      : requestedDurationMs
    if (resolvedDurationMs === null) return

    const timer = window.setTimeout(() => {
      timersRef.current.delete(id)
      removeToast(id)
    }, Math.max(0, resolvedDurationMs))
    timersRef.current.set(id, timer)
  }, [clearToastTimer, durationMs, removeToast])

  const pushToast = useCallback((message: string, tone: ToastTone = 'info', options: ToastOptions & { id?: string } = {}) => {
    const normalizedMessage = normalizeMessage(message)
    if (!normalizedMessage) return null

    const id = options.id?.trim() || nextToastId()
    setToasts((rows) => {
      const item: ToastItem = { id, message: normalizedMessage, tone, exiting: false }
      return rows.some((row) => row.id === id)
        ? rows.map((row) => row.id === id ? item : row)
        : [...rows, item]
    })
    scheduleToastRemoval(id, tone, options.durationMs)
    return id
  }, [scheduleToastRemoval])

  const updateToast = useCallback((id: string, message: string, tone: ToastTone = 'info', options: ToastOptions = {}) => {
    const normalizedId = id.trim()
    const normalizedMessage = normalizeMessage(message)
    if (!normalizedId || !normalizedMessage) return false

    setToasts((rows) => {
      const item: ToastItem = { id: normalizedId, message: normalizedMessage, tone, exiting: false }
      return rows.some((row) => row.id === normalizedId)
        ? rows.map((row) => row.id === normalizedId ? item : row)
        : [...rows, item]
    })
    scheduleToastRemoval(normalizedId, tone, options.durationMs)
    return true
  }, [scheduleToastRemoval])

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) {
      window.clearTimeout(timer)
    }
    timersRef.current.clear()
    for (const timer of exitTimersRef.current.values()) {
      window.clearTimeout(timer)
    }
    exitTimersRef.current.clear()
  }, [])

  return { toasts, pushToast, updateToast, removeToast }
}

type ToastController = {
  pushToast: (message: string, tone?: ToastTone, options?: ToastOptions & { id?: string }) => unknown
  removeToast: (id: string) => unknown
  updateToast: (id: string, message: string, tone?: ToastTone, options?: ToastOptions) => unknown
}

/** Listens to one App-owned event name and removes that listener on unmount. */
export function useToastEventListener(
  eventName: string,
  controller: ToastController | ((message: string, tone?: ToastTone) => unknown),
) {
  const pushToast = typeof controller === 'function' ? controller : controller.pushToast
  const updateToast = typeof controller === 'function' ? null : controller.updateToast
  const removeToast = typeof controller === 'function' ? null : controller.removeToast

  useEffect(() => {
    function handleToast(event: Event) {
      const detail = (event as CustomEvent<ToastEventDetail>).detail
      const id = detail?.id?.trim()
      if (detail?.action === 'dismiss') {
        if (id) removeToast?.(id)
        return
      }

      const message = detail?.message?.trim()
      if (!message) return
      if (detail.action === 'update' && id && updateToast) {
        updateToast(id, message, detail.tone ?? 'info', { durationMs: detail.durationMs })
        return
      }
      pushToast(message, detail.tone ?? 'info', { durationMs: detail.durationMs, id })
    }

    window.addEventListener(eventName, handleToast)
    return () => window.removeEventListener(eventName, handleToast)
  }, [eventName, pushToast, removeToast, updateToast])
}

function ToastSurfaceItem({
  toast,
  toastClassName,
  onDismiss,
}: {
  toast: ToastItem
  toastClassName?: string
  onDismiss?: (id: string) => void
}) {
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [settling, setSettling] = useState(false)
  const settleTimerRef = useRef<number | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startY: number
    startX: number
    lastY: number
    lastTime: number
    velocityY: number
    offsetY: number
    locked: boolean
  } | null>(null)
  const canSwipeDismiss = Boolean(onDismiss && toast.tone !== 'loading' && !toast.exiting)

  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
  }, [])

  const finishSwipe = useCallback((cancelled: boolean) => {
    const state = dragRef.current
    if (!state) return
    dragRef.current = null
    setDragging(false)

    const shouldDismiss = !cancelled && state.locked && (
      state.offsetY <= -28 || (state.offsetY <= -12 && state.velocityY <= -0.35)
    )
    if (shouldDismiss) {
      triggerHaptic('selection')
      onDismiss?.(toast.id)
      return
    }
    if (!state.locked || state.offsetY === 0) {
      setDragY(0)
      return
    }
    setSettling(true)
    setDragY(0)
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      setSettling(false)
    }, 340)
  }, [onDismiss, toast.id])

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!canSwipeDismiss) return
    if (event.button !== undefined && event.button !== 0) return
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
      setSettling(false)
    }
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      lastY: event.clientY,
      lastTime: event.timeStamp || Date.now(),
      velocityY: 0,
      offsetY: 0,
      locked: false,
    }
    setDragging(true)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const state = dragRef.current
    if (!state || event.pointerId !== state.pointerId) return
    const rawDy = event.clientY - state.startY
    const rawDx = Math.abs(event.clientX - state.startX)
    if (!state.locked) {
      if (rawDx > 12 && rawDx > Math.abs(rawDy)) {
        finishSwipe(true)
        return
      }
      if (Math.abs(rawDy) < 4) return
      state.locked = true
    }
    const now = event.timeStamp || Date.now()
    const dt = now - state.lastTime
    if (dt >= 8) {
      const instantVelocity = (event.clientY - state.lastY) / dt
      state.velocityY = state.velocityY * 0.4 + instantVelocity * 0.6
      state.lastY = event.clientY
      state.lastTime = now
    }
    const offsetY = rawDy <= 0 ? Math.round(rawDy) : Math.round((rawDy * 16) / (rawDy + 16))
    state.offsetY = offsetY
    setDragY(offsetY)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return
    if (typeof event.currentTarget.hasPointerCapture === 'function') {
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch { /* ignore */ }
    }
    finishSwipe(false)
  }

  const handlePointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return
    finishSwipe(true)
  }

  const dragOpacity = dragY < 0 ? Math.max(0.2, 1 + dragY / 72) : 1
  const swipeStyle: CSSProperties | undefined = dragging || settling || dragY !== 0
    ? {
        '--trada-toast-drag-y': `${dragY}px`,
        '--trada-toast-drag-opacity': dragOpacity.toFixed(3),
      } as CSSProperties
    : undefined

  return (
    <MotionSurface
      className={classNames([
        'trada-toast',
        `trada-toast--${toast.tone}`,
        canSwipeDismiss && 'trada-toast--swipeable',
        toastClassName,
        toastClassName && `${toastClassName}--${toast.tone}`,
      ])}
      aria-busy={toast.tone === 'loading' || undefined}
      aria-hidden={toast.exiting || undefined}
      data-state={toast.exiting ? 'closed' : 'open'}
      data-swipe-dragging={dragging ? 'true' : undefined}
      data-swipe-settling={settling ? 'true' : undefined}
      data-toast-id={toast.id}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      style={swipeStyle}
      variant="toast"
      onPointerCancel={handlePointerCancel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {toast.message}
    </MotionSurface>
  )
}

export function ToastViewport({
  className,
  onDismiss,
  toastClassName,
  toasts,
}: {
  className?: string
  onDismiss?: (id: string) => void
  toastClassName?: string
  toasts: ToastItem[]
}) {
  return (
    <MotionList className={classNames(['trada-toast-viewport', className])} aria-live="polite" variant="compact">
      {toasts.map((toast) => (
        <ToastSurfaceItem
          key={toast.id}
          onDismiss={onDismiss}
          toast={toast}
          toastClassName={toastClassName}
        />
      ))}
    </MotionList>
  )
}

export function ToastMessage({
  dispatch,
  message,
  tone,
}: {
  dispatch: (message: string, tone?: ToastTone) => unknown
  message: string
  tone?: ToastTone
}) {
  const lastEmissionRef = useRef<{ message: string; tone?: ToastTone } | null>(null)

  useEffect(() => {
    const lastEmission = lastEmissionRef.current
    if (lastEmission?.message === message && lastEmission.tone === tone) return
    lastEmissionRef.current = { message, tone }
    dispatch(message, tone)
  }, [dispatch, message, tone])

  return null
}

export function ToastProvider({ children, eventName }: { children: ReactNode; eventName: string }) {
  const controller = useToast()
  useToastEventListener(eventName, controller)

  return (
    <>
      {children}
      <ToastViewport onDismiss={controller.removeToast} toasts={controller.toasts} />
    </>
  )
}
