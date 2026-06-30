import type { FormHTMLAttributes, ReactNode } from 'react'
import { ChoiceSelectField } from './choiceSelect'

export type FieldHighlight = false | 'required' | 'optional'

type InputModeValue = 'none' | 'text' | 'tel' | 'url' | 'email' | 'numeric' | 'decimal' | 'search'

// Single source for the `.field` wrapper + invalid/missing/optional state classes.
// Keeps the historical DOM identical (`<label class="field"><span>{label}</span>...`)
// so existing consumers stay byte-equivalent; optional hint/error/description only
// render when supplied.
function fieldStateClassName(highlight: boolean | FieldHighlight, extra?: string) {
  const isRequired = highlight === true || highlight === 'required'
  return ['field', extra, isRequired ? 'field--missing' : '', highlight === 'optional' ? 'field--optional' : '']
    .filter(Boolean)
    .join(' ')
}

export function FieldFrame({
  label,
  highlight = false,
  hint,
  error,
  description,
  className,
  children,
}: {
  label?: ReactNode
  highlight?: boolean | FieldHighlight
  hint?: ReactNode
  error?: ReactNode
  description?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <label className={fieldStateClassName(highlight, className)}>
      {label !== undefined ? <span>{label}</span> : null}
      {children}
      {description ? <small className="field__description">{description}</small> : null}
      {hint ? <small className="field__hint">{hint}</small> : null}
      {error ? <small className="field__error">{error}</small> : null}
    </label>
  )
}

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
  readOnly = false,
  className,
  ariaLabel,
  ariaInvalid,
}: {
  value: string
  onChange: (value: string) => void
  required?: boolean
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  className?: string
  ariaLabel?: string
  ariaInvalid?: boolean
}) {
  return (
    <input
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid || undefined}
      className={className}
      disabled={disabled}
      placeholder={placeholder}
      readOnly={readOnly}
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
  readOnly = false,
  highlight = false,
  name,
  id,
  autoComplete,
  maxLength,
  inputMode,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  type?: string
  required?: boolean
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  highlight?: boolean | FieldHighlight
  name?: string
  id?: string
  autoComplete?: string
  maxLength?: number
  inputMode?: InputModeValue
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  return (
    <FieldFrame label={label} highlight={highlight}>
      {type === 'date' ? (
        <DateInput
          ariaInvalid={isRequiredHighlight}
          disabled={disabled}
          placeholder={placeholder}
          readOnly={readOnly}
          required={required}
          value={value}
          onChange={onChange}
        />
      ) : (
        <input
          aria-invalid={isRequiredHighlight || undefined}
          autoComplete={autoComplete}
          disabled={disabled}
          id={id}
          inputMode={inputMode}
          maxLength={maxLength}
          name={name}
          placeholder={placeholder}
          readOnly={readOnly}
          required={required}
          type={type}
          value={value}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </FieldFrame>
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

// Native <select> field — preserves native select semantics (NOT the ChoiceSelect
// popover that `SelectField` renders). Use this when migrating raw native selects so
// keyboard / form-submit / option behavior stays identical.
export function NativeSelectField({
  label,
  value,
  onChange,
  children,
  options,
  highlight = false,
  disabled = false,
  required = false,
  name,
  id,
}: {
  label?: ReactNode
  value: string
  onChange: (value: string) => void
  children?: ReactNode
  options?: Array<{ value: string; label: string }>
  highlight?: boolean | FieldHighlight
  disabled?: boolean
  required?: boolean
  name?: string
  id?: string
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  return (
    <FieldFrame label={label} highlight={highlight}>
      <select
        aria-invalid={isRequiredHighlight || undefined}
        disabled={disabled}
        id={id}
        name={name}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options ? options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>) : children}
      </select>
    </FieldFrame>
  )
}

export function TextAreaField({
  label,
  value,
  onChange,
  onBlur,
  highlight = false,
  disabled = false,
  readOnly = false,
  required = false,
  placeholder,
  rows,
  maxLength,
  name,
  id,
}: {
  label?: ReactNode
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  highlight?: boolean | FieldHighlight
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  placeholder?: string
  rows?: number
  maxLength?: number
  name?: string
  id?: string
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  return (
    <FieldFrame label={label} highlight={highlight}>
      <textarea
        aria-invalid={isRequiredHighlight || undefined}
        disabled={disabled}
        id={id}
        maxLength={maxLength}
        name={name}
        placeholder={placeholder}
        readOnly={readOnly}
        required={required}
        rows={rows}
        value={value}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  )
}

type FormGridVariant = 'default' | 'compact' | 'filters'

function formGridClassName(variant: FormGridVariant) {
  if (variant === 'compact') return 'form-grid form-grid--compact'
  if (variant === 'filters') return 'form-grid form-grid--filters'
  return 'form-grid'
}

export function FormGrid({
  variant = 'default',
  children,
  ...rest
}: Omit<FormHTMLAttributes<HTMLFormElement>, 'className' | 'children'> & {
  variant?: FormGridVariant
  children: ReactNode
}) {
  return (
    <form className={formGridClassName(variant)} {...rest}>
      {children}
    </form>
  )
}

export function FilterGrid({ variant = 'filters', children }: { variant?: FormGridVariant; children: ReactNode }) {
  return <div className={formGridClassName(variant)}>{children}</div>
}

export function FormActions({ inline = false, children }: { inline?: boolean; children: ReactNode }) {
  return <div className={inline ? 'form-actions form-actions--inline' : 'form-actions'}>{children}</div>
}

export function FormSummary({
  tone = 'plain',
  children,
}: {
  tone?: 'plain' | 'stats' | 'errors'
  children: ReactNode
}) {
  const className =
    tone === 'plain' ? 'form-summary' : tone === 'stats' ? 'form-summary form-summary--stats' : 'form-summary form-summary--errors'
  return <div className={className}>{children}</div>
}
