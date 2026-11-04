import { useId, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover } from '@trada/ui/floating'
import type { MatrixCardStatus } from './fullMatrixTypes'
import { statusLabel } from './fullMatrixPresentation'

export function LegendStatusItem({ status, standard }: { status: MatrixCardStatus; standard: string }) {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const pointerFocusRef = useRef(false)
  const label = statusLabel(status)

  function handlePointerDown() {
    pointerFocusRef.current = true
    globalThis.setTimeout(() => {
      pointerFocusRef.current = false
    }, 0)
  }

  return (
    <span
      aria-describedby={open ? tooltipId : undefined}
      aria-label={`${label}状态说明`}
      className="full-matrix-legend__item"
      ref={triggerRef}
      tabIndex={0}
      onBlur={() => setOpen(false)}
      onFocus={() => {
        if (!pointerFocusRef.current) setOpen(true)
      }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onPointerDown={handlePointerDown}
    >
      <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
      {label}
      <FloatingPopover
        anchorRef={triggerRef}
        className="full-matrix-page full-matrix-legend-detail"
        id={tooltipId}
        label={`${label}说明`}
        open={open}
        placement="bottom-start"
        role="tooltip"
        width={360}
        onClose={() => setOpen(false)}
      >
        <span className="full-matrix-legend-detail__item">
          <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
          <strong>{label}</strong>
          <span>{standard}</span>
        </span>
      </FloatingPopover>
    </span>
  )
}

export function MatrixSourceSection({
  title,
  subtitle,
  total,
  tone = 'neutral',
  children,
}: {
  title: string
  subtitle: string
  total: string
  tone?: 'neutral' | 'inbound'
  children: ReactNode
}) {
  return (
    <section className="full-matrix-source-card">
      <header className="full-matrix-source-card__header">
        <span className={`full-matrix-source-card__dot full-matrix-source-card__dot--${tone}`} aria-hidden="true" />
        <h3>{title}</h3>
        <span>{subtitle}</span>
        <strong>{total}</strong>
      </header>
      <div className="full-matrix-source-card__body">{children}</div>
    </section>
  )
}


