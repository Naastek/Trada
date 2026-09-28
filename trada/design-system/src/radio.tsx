import { useId, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react'

import './radio.css'

export type RadioGroupOption = {
  value: string
  label: ReactNode
  description?: ReactNode
  meta?: ReactNode
  disabled?: boolean
}

export type RadioGroupSection = {
  key: string
  label: ReactNode
  values: readonly string[]
}

export type RadioGroupProps = {
  ariaDescribedBy?: string
  ariaLabel: string
  className?: string
  columns?: 1 | 2 | 3
  disabled?: boolean
  options: RadioGroupOption[]
  groups?: readonly RadioGroupSection[]
  value: string
  onChange: (value: string) => void
}

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function RadioGroup({
  ariaDescribedBy,
  ariaLabel,
  className,
  columns = 1,
  disabled = false,
  options,
  groups,
  value,
  onChange,
}: RadioGroupProps) {
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>())
  const groupId = useId()
  const sections = useMemo(() => {
    if (!groups) return null
    const remaining = new Map(options.map((option) => [option.value, option]))
    const result = groups.map((group) => {
      const groupOptions = group.values.flatMap((optionValue) => {
        const option = remaining.get(optionValue)
        if (!option) return []
        remaining.delete(optionValue)
        return [option]
      })
      return { ...group, options: groupOptions }
    }).filter((group) => group.options.length > 0)
    // Incomplete presentation metadata must never hide available choices.
    if (remaining.size) result.push({ key: '__ungrouped', label: null, values: [], options: [...remaining.values()] })
    return result
  }, [groups, options])
  const enabledOptions = useMemo(() => (sections ? sections.flatMap((group) => group.options) : options)
    .filter((option) => !disabled && !option.disabled), [disabled, options, sections])
  const rovingValue = enabledOptions.some((option) => option.value === value) ? value : enabledOptions[0]?.value

  function activate(option: RadioGroupOption) {
    if (disabled || option.disabled) return
    onChange(option.value)
  }

  function move(currentValue: string, direction: 'next' | 'previous' | 'first' | 'last') {
    const currentIndex = enabledOptions.findIndex((option) => option.value === currentValue)
    const nextIndex = direction === 'first'
      ? 0
      : direction === 'last'
        ? enabledOptions.length - 1
        : (currentIndex + (direction === 'next' ? 1 : -1) + enabledOptions.length) % enabledOptions.length
    const next = enabledOptions[nextIndex]
    if (!next) return
    onChange(next.value)
    buttonRefs.current.get(next.value)?.focus({ preventScroll: true })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, option: RadioGroupOption) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      activate(option)
      return
    }

    const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 'next'
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? 'previous'
        : event.key === 'Home'
          ? 'first'
          : event.key === 'End'
            ? 'last'
            : null
    if (!direction) return
    event.preventDefault()
    move(option.value, direction)
  }

  function renderOption(option: RadioGroupOption) {
    const optionDisabled = disabled || Boolean(option.disabled)
    const checked = value === option.value
    return (
      <button
        aria-checked={checked}
        aria-disabled={optionDisabled || undefined}
        className={classNames([
          'trada-radio-option',
          checked && 'trada-radio-option--checked',
          optionDisabled && 'trada-radio-option--disabled',
        ])}
        data-radio-value={option.value}
        disabled={optionDisabled}
        key={option.value}
        ref={(node) => {
          if (node) buttonRefs.current.set(option.value, node)
          else buttonRefs.current.delete(option.value)
        }}
        role="radio"
        tabIndex={!optionDisabled && option.value === rovingValue ? 0 : -1}
        type="button"
        onClick={() => activate(option)}
        onKeyDown={(event) => handleKeyDown(event, option)}
      >
        <span aria-hidden="true" className="trada-radio-option__indicator" />
        <span className="trada-radio-option__copy">
          <strong>{option.label}</strong>
          {option.description ? <small>{option.description}</small> : null}
        </span>
        {option.meta ? <span className="trada-radio-option__meta">{option.meta}</span> : null}
      </button>
    )
  }

  return (
    <div
      aria-describedby={ariaDescribedBy}
      aria-label={ariaLabel}
      className={classNames(['trada-radio-group', `trada-radio-group--columns-${columns}`, sections && 'trada-radio-group--grouped', className])}
      role="radiogroup"
    >
      {sections ? sections.map((group, index) => (
        <div className="trada-radio-group__section" role="group" aria-labelledby={group.label ? `${groupId}-${index}` : undefined} key={group.key}>
          {group.label ? <div className="trada-radio-group__heading" id={`${groupId}-${index}`}>{group.label}</div> : null}
          <div className="trada-radio-group__options">{group.options.map(renderOption)}</div>
        </div>
      )) : options.map(renderOption)}
    </div>
  )
}
