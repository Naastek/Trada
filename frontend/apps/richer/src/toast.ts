import { createToastDispatcher } from '@trada/ui/toast'

export const RICHER_TOAST_EVENT = 'richer:toast'
export const notify = createToastDispatcher(RICHER_TOAST_EVENT)
