import type { HTMLAttributes } from 'react'

export type PendingCountBadgeProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
  /** The owning adapter supplies its own pending count; invalid and empty values stay quiet. */
  count: number
  /** Identifies the pending work to assistive technology without exposing business records. */
  label?: string
}

function normalizePendingCount(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
}

/** Returns the compact visual count, or null when there is no pending work. */
export function formatPendingCount(count: number): string | null {
  const normalized = normalizePendingCount(count)
  if (normalized === 0) return null
  return normalized > 99 ? '99+' : String(normalized)
}

/**
 * A business-neutral pending-work marker for an existing navigation item or
 * action button. The caller owns its navigation/action, permissions, label
 * and count source; this component owns only the shared count presentation.
 */
export function PendingCountBadge({ count, label = '待处理', className, ...rest }: PendingCountBadgeProps) {
  const normalized = normalizePendingCount(count)
  const visualCount = formatPendingCount(normalized)
  if (!visualCount) return null
  const accessibleLabel = `${label}，${normalized} 条待处理`

  return <span className={['trada-pending-count', className].filter(Boolean).join(' ')} {...rest}>
    <span aria-hidden="true" className="trada-pending-count__visual">{visualCount}</span>
    <span className="sr-only">{accessibleLabel}</span>
  </span>
}
