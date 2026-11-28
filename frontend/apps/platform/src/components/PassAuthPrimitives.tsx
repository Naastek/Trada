import { Check } from 'lucide-react'
import { TableColumnFilter } from '@trada/ui/table'
import type { AccountWithGrants } from '../api'
import { classifyAccountActivity } from '../routes/passAuthModel'

export function ActivityCell({
  account,
}: {
  account: Pick<AccountWithGrants, 'status' | 'isOnline' | 'lastActiveAt' | 'lastLoginAt' | 'lastLoginDevice'>
}) {
  const info = classifyAccountActivity(account)
  return (
    <span
      className={`pa-activity pa-activity--${info.category}`}
      title={info.tooltip}
    >
      {info.category === 'online' ? <Check aria-hidden="true" className="pa-activity__icon" size={12} strokeWidth={1.8} /> : null}
      <span className="pa-activity__text">{info.label}</span>
      {info.isTrustedRenewal ? <span className="pa-activity__tag">免密</span> : null}
    </span>
  )
}

export function InlineSwitch({
  checked,
  disabled = false,
  label,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className={`pa-switch${checked ? ' pa-switch--on' : ''}`}
      disabled={disabled}
      role="switch"
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        if (!disabled) onChange(!checked)
      }}
    >
      <span aria-hidden="true" className="pa-switch__thumb" />
    </button>
  )
}

export interface CountedFilterOption {
  value: string
  label: string
  count: number
}

export function CountedColumnFilter({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: readonly CountedFilterOption[]
  onChange: (next: string) => void
}) {
  return (
    <TableColumnFilter active={value !== 'all'} label={label}>
      {({ close }) => (
        <div className="pa-filter-menu" role="listbox" aria-label={`按${label}筛选`}>
          {options.map((option) => {
            const selected = option.value === value
            return (
              <button
                key={option.value}
                aria-selected={selected}
                className={`pa-filter-option${selected ? ' is-selected' : ''}`}
                role="option"
                type="button"
                onClick={() => {
                  onChange(option.value)
                  close()
                }}
              >
                <span className="pa-filter-option__label">{option.label}</span>
                <span className="pa-filter-option__meta">
                  <span className="pa-filter-option__count">{option.count}</span>
                  {selected ? <Check aria-hidden="true" size={13} /> : null}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </TableColumnFilter>
  )
}
