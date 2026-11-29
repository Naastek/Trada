import { ToastMessage as SharedToastMessage } from '@trada/ui/toast'
import { dispatchToast, type ToastNotice } from './toastEvents'

export function ToastMessage({ notice }: { notice: ToastNotice | null }) {
  return <SharedToastMessage dispatch={dispatchToast} message={notice?.message ?? ''} tone={notice?.tone} />
}
