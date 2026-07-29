import { ToastMessage as SharedToastMessage, type ToastTone } from '@trada/ui/toast'
import { dispatchToast } from './toastEvents'

export function ToastMessage({ value, tone }: { value: string; tone?: ToastTone }) {
  return <SharedToastMessage dispatch={dispatchToast} message={value} tone={tone} />
}
