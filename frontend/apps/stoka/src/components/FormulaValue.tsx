import { useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingLayerPosition } from './floatingLayer'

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
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const floating = useFloatingLayerPosition(open, anchorRef, bubbleRef, {
    fallbackHeight: 76,
    fallbackWidth: 280,
    placement: 'top',
  })

  return (
    <span
      className={['formula-value', className].filter(Boolean).join(' ')}
      aria-describedby={tooltipId}
      ref={anchorRef}
      onBlur={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <span className={['formula-value__content', className].filter(Boolean).join(' ')}>{children}</span>
      {open && typeof document !== 'undefined'
        ? createPortal(
          <span
            className="formula-value__bubble formula-value__bubble--layer"
            data-placement={floating.placement}
            id={tooltipId}
            ref={bubbleRef}
            role="tooltip"
            aria-label={`${label} ${formula}`}
            style={floating.style}
          >
            <strong>{label}：</strong>
            <span>{formula}</span>
          </span>,
          document.body,
        )
        : null}
    </span>
  )
}
