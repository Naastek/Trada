import type { ReactNode } from 'react'
import { AlertTriangle, Anchor, PackageCheck, Ship } from 'lucide-react'
import { FormulaValue } from './FormulaValue'

export type ShipmentSummaryStripItem = {
  key: string
  label: string
  value: string
  note: string
  tone: 'ok' | 'warning' | 'danger' | 'neutral'
  icon?: ReactNode
  formula?: string
}

const defaultIcons: Record<ShipmentSummaryStripItem['tone'], ReactNode> = {
  ok: <PackageCheck size={14} aria-hidden="true" />,
  warning: <AlertTriangle size={14} aria-hidden="true" />,
  danger: <AlertTriangle size={14} aria-hidden="true" />,
  neutral: <Ship size={14} aria-hidden="true" />,
}

export function ShipmentSummaryStrip({ items }: { items: ShipmentSummaryStripItem[] }) {
  return (
    <section aria-label="船期概览" className="shipment-summary-strip" role="group">
      {items.map((item) => (
        <div className={`shipment-summary-strip__item shipment-summary-strip__item--${item.tone}`} key={item.key}>
          <span className="shipment-summary-strip__label">
            {item.icon ?? defaultIcons[item.tone] ?? <Anchor size={14} aria-hidden="true" />}
            {item.label}
          </span>
          <strong>
            {item.formula ? (
              <FormulaValue label={item.label} formula={item.formula}>
                {item.value}
              </FormulaValue>
            ) : item.value}
          </strong>
          <span className="shipment-summary-strip__note">{item.note}</span>
        </div>
      ))}
    </section>
  )
}
