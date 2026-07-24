import { ToastMessage as SharedToastMessage, ToastViewport, type ToastItem, type ToastTone } from '@trada/ui/toast'
import { dispatchToast } from './toastEvents'

export function ToastMessage({ value, tone }: { value: string; tone?: ToastTone }) {
  return <SharedToastMessage dispatch={dispatchToast} message={value} tone={tone} />
}

export function ToastContainer({ toasts }: { toasts: ToastItem[] }) {
  return <ToastViewport className="toast-container" toastClassName="toast" toasts={toasts} />
}
