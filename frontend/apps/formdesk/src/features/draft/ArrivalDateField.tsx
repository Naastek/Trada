import { Minus, Plus } from 'lucide-react'

export type ArrivalDateHighlight = false | 'required' | 'optional'

export function ArrivalDateField({
  arrivalDate,
  highlight = false,
  offsetDaysText,
  disabled = false,
  onArrivalDateChange,
  onOffsetDaysChange,
  onOffsetStep,
}: {
  arrivalDate: string
  highlight?: boolean | ArrivalDateHighlight
  offsetDaysText: string
  disabled?: boolean
  onArrivalDateChange: (value: string) => void
  onOffsetDaysChange: (value: string) => void
  onOffsetStep: (step: number) => void
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  const className = [
    'field field--arrival-date',
    isRequiredHighlight ? 'field--missing' : '',
    highlight === 'optional' ? 'field--optional' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={className}>
      <span>到货日期</span>
      <div className="arrival-date-control">
        <input aria-label="到货日期" aria-invalid={isRequiredHighlight || undefined} disabled={disabled} type="date" value={arrivalDate} onChange={(event) => onArrivalDateChange(event.target.value)} />
        <div className="arrival-offset-control" aria-label="到货日期偏移">
          <button aria-label="到货日期减少一天" className="arrival-offset-control__button" disabled={disabled} onClick={() => onOffsetStep(-1)} type="button"><Minus aria-hidden="true" size={14} /></button>
          <input aria-label="到货偏移天数" disabled={disabled} inputMode="numeric" step="1" type="number" value={offsetDaysText} onChange={(event) => onOffsetDaysChange(event.target.value)} />
          <button aria-label="到货日期增加一天" className="arrival-offset-control__button" disabled={disabled} onClick={() => onOffsetStep(1)} type="button"><Plus aria-hidden="true" size={14} /></button>
          <span className="arrival-offset-control__unit">天</span>
        </div>
      </div>
    </div>
  )
}
