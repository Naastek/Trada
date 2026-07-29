import { createToastDispatcher } from '@trada/ui/toast'

export const EXPENSES_TOAST_EVENT = 'expenses:toast'

/**
 * Expenses owns its event namespace and notification wording; @trada/ui owns
 * display, accessibility, lifecycle, and notification actions.
 */
export const dispatchExpensesToast = createToastDispatcher(EXPENSES_TOAST_EVENT)
