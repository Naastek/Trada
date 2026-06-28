import { createElement } from 'react'
import type { ReactNode } from 'react'

// Shared Trada UI primitives (single source of truth in @trada/ui).
export * from '@trada/ui/controls'
export * from '@trada/ui/layout'
export * from '@trada/ui/form'
export * from '@trada/ui/surfaces'

export function Page({
  title,
  action,
  children,
}: {
  eyebrow?: ReactNode
  title: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return createElement(
    'section',
    { className: 'workspace stoka-page' },
    createElement('h1', { className: 'sr-only' }, title),
    action
      ? createElement(
          'header',
          { className: 'workspace-header stoka-page__actionbar' },
          createElement('div', { className: 'page-actions workspace-header__actions' }, action),
        )
      : null,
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
