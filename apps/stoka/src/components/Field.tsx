import { ChoiceSelectField } from './ChoiceSelect'

function dateInputValue(value: string) {
  const normalized = value.trim()
  return normalized.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1-$2-$3')
}

function normalizeDateInputValue(value: string) {
  const normalized = value.trim()
  const match = normalized.match(/^(\d{4})[/-](\d{2})[/-](\d{2})$/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value
}

export function DateInput({
  value,
  onChange,
  required = false,
  placeholder = 'YYYY-MM-DD',
  disabled = false,
  className,
  ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  required?: boolean
  placeholder?: string
  disabled?: boolean
  className?: string
  ariaLabel?: string
}) {
  return (
    <input
      aria-label={ariaLabel}
      className={className}
      disabled={disabled}
      placeholder={placeholder}
      required={required}
      type="date"
      value={dateInputValue(value)}
      onChange={(event) => onChange(normalizeDateInputValue(event.target.value))}
    />
  )
}

export function Field({
  label,
  value,
  onChange,
  onBlur,
  type = 'text',
  required = false,
  placeholder,
  disabled = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  type?: string
  required?: boolean
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {type === 'date' ? (
        <DateInput
          disabled={disabled}
          placeholder={placeholder}
          required={required}
          value={value}
          onChange={onChange}
        />
      ) : (
        <input
          required={required}
          type={type}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  )
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  required = false,
  disabled = false,
  emptyLabel = '请选择',
  fieldClassName,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  required?: boolean
  disabled?: boolean
  emptyLabel?: string
  fieldClassName?: string
}) {
  return (
    <ChoiceSelectField
      label={label}
      selectedValues={value ? [value] : []}
      onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
      options={options}
      allLabel={emptyLabel}
      disabled={disabled}
      fieldClassName={fieldClassName}
      required={required}
    />
  )
}
