import { useEffect } from 'react'
import { MotionList, MotionSurface } from '@trada/ui/motion'
import { dispatchToast, type ToastItem, type ToastTone } from './toastEvents'

export function ToastMessage({ value, tone }: { value: string; tone?: ToastTone }) {
  useEffect(() => {
    if (!value) return
    dispatchToast(value, tone)
  }, [tone, value])

  return null
}

export function ToastContainer({ toasts }: { toasts: ToastItem[] }) {
  if (toasts.length === 0) return null
  return (
    <MotionList className="toast-container" aria-live="polite" variant="compact">
      {toasts.map((toast) => (
        <MotionSurface key={toast.id} className={`toast toast--${toast.tone ?? 'info'}`} variant="toast">
          {toast.message}
        </MotionSurface>
      ))}
    </MotionList>
  )
}
