export type ToastItem = { id: string; message: string; tone?: 'info' | 'success' | 'error' }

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
