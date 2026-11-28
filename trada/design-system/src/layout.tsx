import type { ReactNode } from 'react'

export function Stack({ compact = false, children }: { compact?: boolean; children: ReactNode }) {
  return <div className={compact ? 'stack stack--compact' : 'stack'}>{children}</div>
}

export function PageActions({ children }: { children: ReactNode }) {
  return <div className="page-actions">{children}</div>
}

export function RowActions({
  children,
  revealOnHover = false,
  alwaysVisible = false,
  className,
}: {
  children: ReactNode
  revealOnHover?: boolean
  alwaysVisible?: boolean
  className?: string
}) {
  return (
    <div
      className={[
        'row-actions',
        revealOnHover ? 'row-actions--hover' : '',
        alwaysVisible ? 'row-actions--always' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      {children}
    </div>
  )
}

export function TableActions({
  children,
  alwaysVisible = false,
  className,
}: {
  children: ReactNode
  alwaysVisible?: boolean
  className?: string
}) {
  return (
    <span
      className={[
        'table-actions',
        alwaysVisible ? 'table-actions--always' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      {children}
    </span>
  )
}

export function ChipList({ children }: { children: ReactNode }) {
  return <div className="split-detail-list">{children}</div>
}

export function Chip({ as = 'span', children }: { as?: 'span' | 'label'; children: ReactNode }) {
  const Tag = as
  return <Tag className="split-detail-chip">{children}</Tag>
}
