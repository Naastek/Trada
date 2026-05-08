import { useEffect } from 'react'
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
    <div className="toast-container" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.tone ?? 'info'}`}>
          {toast.message}
        </div>
      ))}
    </div>
  )
}
