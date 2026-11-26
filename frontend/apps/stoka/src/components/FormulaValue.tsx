import { useId, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover } from '@trada/ui/floating'

export function FormulaValue({
  children,
  label,
  formula,
  className,
}: {
  children: ReactNode
  label: string
  formula: string
  className?: string
}) {
  const tooltipId = useId()
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  return (
    <span
      className={['formula-value', className].filter(Boolean).join(' ')}
      aria-describedby={tooltipId}
      ref={anchorRef}
      tabIndex={0}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen((current) => !current)}
      onFocus={() => setOpen(true)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false)
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setOpen((current) => !current)
        }
      }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <span className={['formula-value__content', className].filter(Boolean).join(' ')}>{children}</span>
      <FloatingPopover
        anchorRef={anchorRef}
        className="formula-value__bubble"
        id={tooltipId}
        label={`${label} ${formula}`}
        open={open}
        placement="top"
        role="tooltip"
        width={280}
        onClose={() => setOpen(false)}
      >
        <strong>{label}：</strong>
        <span>{formula}</span>
      </FloatingPopover>
    </span>
  )
}
