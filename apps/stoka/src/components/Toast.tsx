import { MotionList, MotionSurface } from '@trada/ui/motion'

export type ToastItem = { id: string; message: string; tone?: 'info' | 'success' | 'error' }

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
