import { Minus, Plus } from 'lucide-react'
import { IconButton } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'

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
  return (
    <div className="arrival-date-fields">
      <Field
        disabled={disabled}
        highlight={highlight}
        label="到货日期"
        type="date"
        value={arrivalDate}
        onChange={onArrivalDateChange}
      />
      <div className="arrival-offset-field">
        <div className="arrival-offset-control" aria-label="到货日期偏移">
          <Field disabled={disabled} label="到货偏移天数" type="number" value={offsetDaysText} onChange={onOffsetDaysChange} />
          <div className="arrival-offset-control__actions">
            <IconButton disabled={disabled} icon={<Minus aria-hidden="true" size={14} />} label="到货日期减少一天" onClick={() => onOffsetStep(-1)} />
            <IconButton disabled={disabled} icon={<Plus aria-hidden="true" size={14} />} label="到货日期增加一天" onClick={() => onOffsetStep(1)} />
            <span className="arrival-offset-control__unit">天</span>
          </div>
        </div>
      </div>
    </div>
  )
}
