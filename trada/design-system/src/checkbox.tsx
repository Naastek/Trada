import { useId, useState, type ReactNode } from 'react'
import { triggerHaptic } from './haptics'

export type CheckedState = boolean | 'mixed'

type SharedToggleProps = {
  ariaDescribedBy?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  autoFocus?: boolean
  children?: ReactNode
  className?: string
  disabled?: boolean
  id?: string
  readOnly?: boolean
  size?: 'default' | 'compact'
  title?: string
}

type EditableCheckboxProps = SharedToggleProps & {
  checked: CheckedState
  disabled?: boolean
  readOnly?: false | undefined
  onCheckedChange: (checked: boolean) => void
}

type ReadOnlyCheckboxProps = SharedToggleProps & {
  checked: CheckedState
  disabled?: boolean
  readOnly: true
  onCheckedChange?: never
}

type DisabledCheckboxProps = SharedToggleProps & {
  checked: CheckedState
  disabled: true
  readOnly?: boolean
  onCheckedChange?: never
}

export type CheckboxProps = EditableCheckboxProps | ReadOnlyCheckboxProps | DisabledCheckboxProps

type EditableSwitchProps = SharedToggleProps & {
  checked: boolean
  disabled?: boolean
  readOnly?: false | undefined
  onCheckedChange: (checked: boolean) => void
}

type ReadOnlySwitchProps = SharedToggleProps & {
  checked: boolean
  disabled?: boolean
  readOnly: true
  onCheckedChange?: never
}

type DisabledSwitchProps = SharedToggleProps & {
  checked: boolean
  disabled: true
  readOnly?: boolean
  onCheckedChange?: never
}

export type SwitchProps = EditableSwitchProps | ReadOnlySwitchProps | DisabledSwitchProps

type CheckboxFieldProps = (Omit<EditableCheckboxProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'> | Omit<ReadOnlyCheckboxProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'> | Omit<DisabledCheckboxProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'>) & {
  description?: ReactNode
  label: ReactNode
}

type SwitchFieldProps = (Omit<EditableSwitchProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'> | Omit<ReadOnlySwitchProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'> | Omit<DisabledSwitchProps, 'ariaDescribedBy' | 'ariaLabel' | 'ariaLabelledBy' | 'children' | 'size'>) & {
  description?: ReactNode
  label: ReactNode
}

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

const CHECKBOX_CHECK_PATH = 'M3.8 8.4 L6.8 11.4 L12.4 5.2'
const CHECKBOX_MIXED_PATH = 'M4.2 8.2 L8.1 8.2 L12.0 8.2'

function CheckboxIndicator({ checked }: { checked: CheckedState }) {
  return (
    <span aria-hidden="true" className="trada-checkbox__indicator">
      <span className="trada-checkbox__fill" />
      <svg className="trada-checkbox__svg" fill="none" viewBox="0 0 16 16">
        <path
          className="trada-checkbox__path"
          d={checked === 'mixed' ? CHECKBOX_MIXED_PATH : CHECKBOX_CHECK_PATH}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.1"
        />
      </svg>
    </span>
  )
}

export function Checkbox({
  ariaDescribedBy,
  ariaLabel,
  ariaLabelledBy,
  autoFocus = false,
  checked,
  children,
  className,
  disabled = false,
  id,
  onCheckedChange,
  readOnly = false,
  size = 'default',
  title,
}: CheckboxProps) {
  return (
    <button
      aria-checked={checked}
      aria-describedby={ariaDescribedBy}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-readonly={readOnly || undefined}
      autoFocus={autoFocus}
      className={classNames([
        'trada-checkbox',
        `trada-checkbox--${size}`,
        children ? 'trada-checkbox--with-content' : '',
        checked === true ? 'trada-checkbox--checked' : checked === 'mixed' ? 'trada-checkbox--mixed' : '',
        readOnly ? 'trada-checkbox--readonly' : '',
        className,
      ])}
      data-trada-checkbox="true"
      disabled={disabled}
      id={id}
      role="checkbox"
      title={title}
      type="button"
      onClick={() => {
        if (!readOnly) onCheckedChange?.(checked !== true)
      }}
    >
      <CheckboxIndicator checked={checked} />
      {children ? <span className="trada-checkbox__content">{children}</span> : null}
    </button>
  )
}

export function CheckboxField({
  checked,
  className,
  description,
  disabled = false,
  id,
  label,
  onCheckedChange,
  readOnly = false,
  ...controlProps
}: CheckboxFieldProps) {
  const labelId = useId()
  const descriptionId = useId()
  const content = <span className="checkbox-field__content">
    <span id={labelId}>{label}</span>
    {description ? <small className="checkbox-field__description" id={descriptionId}>{description}</small> : null}
  </span>
  const sharedProps = {
    ...controlProps,
    ariaDescribedBy: description ? descriptionId : undefined,
    ariaLabelledBy: labelId,
    checked,
    className: classNames(['checkbox-field', disabled ? 'checkbox-field--disabled' : '', className]),
    disabled,
    id,
  }

  if (readOnly) return <Checkbox {...sharedProps} readOnly>{content}</Checkbox>
  if (disabled && !onCheckedChange) return <Checkbox {...sharedProps} disabled>{content}</Checkbox>
  return <Checkbox {...sharedProps} onCheckedChange={onCheckedChange!}>{content}</Checkbox>
}

export function Switch({
  ariaDescribedBy,
  ariaLabel,
  ariaLabelledBy,
  autoFocus = false,
  checked,
  children,
  className,
  disabled = false,
  id,
  onCheckedChange,
  readOnly = false,
  size = 'default',
  title,
}: SwitchProps) {
  const [held, setHeld] = useState(false)
  const interactive = !disabled && !readOnly

  return (
    <button
      aria-checked={checked}
      aria-describedby={ariaDescribedBy}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-readonly={readOnly || undefined}
      autoFocus={autoFocus}
      className={classNames([
        'trada-switch',
        `trada-switch--${size}`,
        children ? 'trada-switch--with-content' : '',
        checked ? 'trada-switch--checked' : '',
        readOnly ? 'trada-switch--readonly' : '',
        className,
      ])}
      data-held={held && interactive ? 'true' : undefined}
      disabled={disabled}
      id={id}
      role="switch"
      title={title}
      type="button"
      onBlur={() => setHeld(false)}
      onClick={() => {
        if (!readOnly) {
          triggerHaptic('selection')
          onCheckedChange?.(!checked)
        }
      }}
      onKeyDown={(event) => {
        if (interactive && event.key === ' ') setHeld(true)
      }}
      onKeyUp={(event) => {
        if (event.key === ' ') setHeld(false)
      }}
      onPointerCancel={() => setHeld(false)}
      onPointerDown={() => {
        if (interactive) setHeld(true)
      }}
      onPointerLeave={() => setHeld(false)}
      onPointerUp={() => setHeld(false)}
    >
      {children ? <span className="trada-switch__content">{children}</span> : null}
      <span aria-hidden="true" className="trada-switch__track"><span className="trada-switch__thumb" /></span>
    </button>
  )
}

export function SwitchField({
  checked,
  className,
  description,
  disabled = false,
  id,
  label,
  onCheckedChange,
  readOnly = false,
  ...controlProps
}: SwitchFieldProps) {
  const labelId = useId()
  const descriptionId = useId()
  const content = <span className="switch-field__content">
    <span id={labelId}>{label}</span>
    {description ? <small className="switch-field__description" id={descriptionId}>{description}</small> : null}
  </span>
  const sharedProps = {
    ...controlProps,
    ariaDescribedBy: description ? descriptionId : undefined,
    ariaLabelledBy: labelId,
    checked,
    className: classNames(['switch-field', disabled ? 'switch-field--disabled' : '', className]),
    disabled,
    id,
  }

  if (readOnly) return <Switch {...sharedProps} readOnly>{content}</Switch>
  if (disabled && !onCheckedChange) return <Switch {...sharedProps} disabled>{content}</Switch>
  return <Switch {...sharedProps} onCheckedChange={onCheckedChange!}>{content}</Switch>
}
