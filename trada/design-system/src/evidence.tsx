import type { CSSProperties, ReactNode } from 'react'

/** A keyboard-accessible source action. Source identity, coordinates and authority stay in the App. */
export function EvidenceMarker({ label, onActivate, active, disabled, children, className, style }: {
  label: string
  onActivate: () => void
  active?: boolean
  disabled?: boolean
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return <button type="button" aria-label={label} aria-pressed={active} disabled={disabled}
    className={['trada-evidence-marker', className].filter(Boolean).join(' ')} style={style} onClick={onActivate}>
    {children}
  </button>
}
