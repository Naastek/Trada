import { createElement } from 'react'
import type { ReactNode } from 'react'

// Shared Trada UI primitives (single source of truth in @trada/ui).
export * from '@trada/ui/controls'
export * from '@trada/ui/layout'
export * from '@trada/ui/form'
export * from '@trada/ui/surfaces'

export function Page({
  eyebrow,
  title,
  description,
  showTitle = false,
  action,
  children,
}: {
  eyebrow?: ReactNode
  title: string
  description?: ReactNode
  showTitle?: boolean
  action?: ReactNode
  children: ReactNode
}) {
  const visibleTitle = showTitle
    ? createElement(
        'div',
        { className: 'workspace-header__copy' },
        eyebrow ? createElement('p', { className: 'eyebrow' }, eyebrow) : null,
        createElement('h1', null, title),
        description ? createElement('p', { className: 'workspace-header__description' }, description) : null,
      )
    : createElement('h1', { className: 'sr-only' }, title)
  const header = showTitle || action
    ? createElement(
        'header',
        { className: showTitle ? 'workspace-header stoka-page__titlebar' : 'workspace-header stoka-page__actionbar' },
        visibleTitle,
        action
          ? createElement(
              'div',
              { className: 'page-actions workspace-header__actions' },
              action,
            )
          : null,
      )
    : visibleTitle

  return createElement(
    'section',
    { className: 'workspace stoka-page' },
    header,
    children,
  )
}

export * from '@trada/ui/choiceSelect'

// Stoka-local business components and helpers.
export * from './ImportFlow'
export * from '../hooks/useXlsxImport'
export * from './TableSystem'
export * from './Message'
export * from './StatGrid'
export * from './SummaryStrip'
export * from './SegmentedControl'
export * from './CustomerContextBar'
export * from './ContentRefreshTransition'
export * from './InfoPopover'
export * from './FormulaValue'
export * from './DataSyncStatus'
