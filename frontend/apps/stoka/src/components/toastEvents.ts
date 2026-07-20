import { createToastDispatcher, type ToastEventDetail } from '@trada/ui/toast'

export type { ToastEventDetail }

export const STOKA_TOAST_EVENT = 'stoka:toast'

export const dispatchToast = createToastDispatcher(STOKA_TOAST_EVENT)
