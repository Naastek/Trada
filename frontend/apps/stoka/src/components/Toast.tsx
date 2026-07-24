import { ToastViewport, type ToastItem } from '@trada/ui/toast'

export type { ToastItem }

export function ToastContainer({ toasts }: { toasts: ToastItem[] }) {
  return <ToastViewport className="toast-container" toastClassName="toast" toasts={toasts} />
}
