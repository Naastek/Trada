import type { ReactNode } from 'react'

export function Stack({ compact = false, children }: { compact?: boolean; children: ReactNode }) {
  return <div className={compact ? 'stack stack--compact' : 'stack'}>{children}</div>
}

export function PageActions({ children }: { children: ReactNode }) {
  return <div className="page-actions">{children}</div>
}

export function RowActions({ children }: { children: ReactNode }) {
  return <div className="row-actions">{children}</div>
}

export function TableActions({ children }: { children: ReactNode }) {
  return <span className="table-actions">{children}</span>
}

export function ChipList({ children }: { children: ReactNode }) {
  return <div className="split-detail-list">{children}</div>
}

export function Chip({ as = 'span', children }: { as?: 'span' | 'label'; children: ReactNode }) {
  const Tag = as
  return <Tag className="split-detail-chip">{children}</Tag>
}
