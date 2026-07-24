import { useCallback, useEffect, useRef, useState } from 'react'

import { MotionList, MotionSurface } from './motion'

export type ToastTone = 'info' | 'success' | 'error'

export type ToastItem = {
  id: string
  message: string
  tone: ToastTone
}

export type ToastEventDetail = {
  message: string
  tone?: ToastTone
}

export type ToastToneResolver = (message: string) => ToastTone

export const DEFAULT_TOAST_DURATION_MS = 3200

let toastSequence = 0

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

function normalizeMessage(message: string) {
  return message.trim()
}

/**
 * Creates an App-local event adapter. Event names and business wording stay at
 * the call site; the shared seam owns only delivery mechanics and toast data.
 */
export function createToastDispatcher(eventName: string, resolveTone?: ToastToneResolver) {
  return (message: string, tone?: ToastTone) => {
    const normalizedMessage = normalizeMessage(message)
    if (typeof window === 'undefined' || !normalizedMessage) return false

    window.dispatchEvent(new CustomEvent<ToastEventDetail>(eventName, {
      detail: {
        message: normalizedMessage,
        tone: tone ?? resolveTone?.(normalizedMessage) ?? 'info',
      },
    }))
    return true
  }
}

export function useToast({ durationMs = DEFAULT_TOAST_DURATION_MS }: { durationMs?: number } = {}) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const timersRef = useRef(new Set<number>())

  const removeToast = useCallback((id: string) => {
    setToasts((rows) => rows.filter((row) => row.id !== id))
  }, [])

  const pushToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const normalizedMessage = normalizeMessage(message)
    if (!normalizedMessage) return null

    const id = `toast-${Date.now()}-${++toastSequence}`
    setToasts((rows) => [...rows, { id, message: normalizedMessage, tone }])
    const timer = window.setTimeout(() => {
      timersRef.current.delete(timer)
      removeToast(id)
    }, durationMs)
    timersRef.current.add(timer)
    return id
  }, [durationMs, removeToast])

  useEffect(() => () => {
    for (const timer of timersRef.current) {
      window.clearTimeout(timer)
    }
    timersRef.current.clear()
  }, [])

  return { toasts, pushToast, removeToast }
}

/** Listens to one App-owned event name and removes that listener on unmount. */
export function useToastEventListener(eventName: string, pushToast: (message: string, tone?: ToastTone) => unknown) {
  useEffect(() => {
    function handleToast(event: Event) {
      const detail = (event as CustomEvent<ToastEventDetail>).detail
      const message = detail?.message?.trim()
      if (!message) return
      pushToast(message, detail.tone ?? 'info')
    }

    window.addEventListener(eventName, handleToast)
    return () => window.removeEventListener(eventName, handleToast)
  }, [eventName, pushToast])
}

export function ToastViewport({
  className,
  toastClassName,
  toasts,
}: {
  className?: string
  toastClassName?: string
  toasts: ToastItem[]
}) {
  return (
    <MotionList className={classNames(['trada-toast-viewport', className])} aria-live="polite" variant="compact">
      {toasts.map((toast) => (
        <MotionSurface
          className={classNames([
            'trada-toast',
            `trada-toast--${toast.tone}`,
            toastClassName,
            toastClassName && `${toastClassName}--${toast.tone}`,
          ])}
          data-toast-id={toast.id}
          key={toast.id}
          variant="toast"
        >
          {toast.message}
        </MotionSurface>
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
