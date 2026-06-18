import type { ToastItem } from './Toast'

export type ToastEventDetail = { message: string; tone?: ToastItem['tone'] }

export const STOKA_TOAST_EVENT = 'stoka:toast'

export function dispatchToast(message: string, tone: ToastItem['tone'] = 'info') {
  if (typeof window === 'undefined' || !message) return
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(STOKA_TOAST_EVENT, { detail: { message, tone } }))
}
