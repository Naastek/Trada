// Shared Trada UI primitives (single source of truth in @trada/ui).
export * from '@trada/ui/controls'
export * from '@trada/ui/layout'
export * from '@trada/ui/form'
export * from '@trada/ui/checkbox'
export * from '@trada/ui/surfaces'
export { Page, Section } from '@trada/ui/surfaces'
export type { PageProps, SectionProps } from '@trada/ui/surfaces'

export * from '@trada/ui/choiceSelect'

// Stoka-local business components and helpers.
export * from './TableSystem'
export * from './Message'
export * from './StatGrid'
export * from './SummaryStrip'
export { SegmentedControl } from './SegmentedControl'
export type { SegmentedControlOption } from './SegmentedControl'
export * from './CustomerContextBar'
export * from './ContentRefreshTransition'
export * from './InfoPopover'
export * from './FormulaValue'
export * from './DataSyncStatus'
