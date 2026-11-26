import type { ReactNode } from 'react'
import type { MatrixCardStatus } from './fullMatrixTypes'
import { statusLabel } from './fullMatrixPresentation'

export function LegendStatusItem({ status }: { status: MatrixCardStatus; standard?: string }) {
  const label = statusLabel(status)

  return (
    <span className="full-matrix-legend__item">
      <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
      {label}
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


