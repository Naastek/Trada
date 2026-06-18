import type { ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, PackageCheck } from 'lucide-react'
import { FormulaValue } from './FormulaValue'

export type SummaryStripTone = 'ok' | 'warning' | 'danger' | 'neutral'

export type SummaryStripItem = {
  key: string
  label: string
  value: ReactNode
  note?: ReactNode
  tone?: SummaryStripTone
  icon?: ReactNode
  formula?: string
  onClick?: () => void
  actionLabel?: string
}

const defaultIcons: Record<SummaryStripTone, ReactNode> = {
  ok: <CheckCircle2 size={14} aria-hidden="true" />,
  warning: <AlertTriangle size={14} aria-hidden="true" />,
  danger: <AlertTriangle size={14} aria-hidden="true" />,
  neutral: <PackageCheck size={14} aria-hidden="true" />,
}

export function SummaryStrip({
  label = '概览',
  items,
  className,
}: {
  label?: string
  items: SummaryStripItem[]
  className?: string
}) {
  return (
    <section aria-label={label} className={['summary-strip summary-strip--metrics', className].filter(Boolean).join(' ')} role="group">
      {items.map((item) => {
        const tone = item.tone ?? 'neutral'
        const itemClassName = `summary-strip__item summary-strip__item--${tone} ${item.onClick ? 'summary-strip__item--button' : ''}`
        const content = (
          <>
            <span className="summary-strip__label">
              {item.icon ?? defaultIcons[tone] ?? <Info size={14} aria-hidden="true" />}
              {item.label}
            </span>
            <strong>
              {item.formula ? (
                <FormulaValue label={item.label} formula={item.formula}>
                  {item.value}
                </FormulaValue>
              ) : item.value}
            </strong>
            {item.note ? <span className="summary-strip__note">{item.note}</span> : null}
          </>
        )

        return item.onClick ? (
          <button
            aria-label={item.actionLabel ?? `${item.label}，${String(item.value)}，查看明细`}
            className={itemClassName}
            key={item.key}
            type="button"
            onClick={item.onClick}
          >
            {content}
          </button>
        ) : (
          <div className={itemClassName} key={item.key}>
            {content}
          </div>
        )
      })}
    </section>
  )
}
