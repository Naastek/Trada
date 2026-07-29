import { createToastDispatcher } from '@trada/ui/toast'

export const FORMDESK_TOAST_EVENT = 'formdesk:toast'

/**
 * FormDesk owns its event namespace and message wording; @trada/ui owns
 * display, accessibility, lifecycle, and notification actions.
 */
export const dispatchFormDeskToast = createToastDispatcher(FORMDESK_TOAST_EVENT)
