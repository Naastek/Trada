import { createToastDispatcher, type ToastEventDetail, type ToastItem, type ToastTone } from '@trada/ui/toast'

export type { ToastEventDetail, ToastItem, ToastTone }

/** 调用方按结果显式给出 tone，不按文案猜测。 */
export type ToastNotice = { message: string; tone: ToastTone }

export const PASSAUTH_TOAST_EVENT = 'passauth:toast'

export const dispatchToast = createToastDispatcher(PASSAUTH_TOAST_EVENT)
export const emitPassAuthToast = dispatchToast
