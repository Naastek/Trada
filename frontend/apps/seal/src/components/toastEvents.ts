import { createToastDispatcher, type ToastEventDetail } from '@trada/ui/toast'

export type { ToastEventDetail }

export const SEAL_TOAST_EVENT = 'seal:toast'

export const dispatchToast = createToastDispatcher(SEAL_TOAST_EVENT)
