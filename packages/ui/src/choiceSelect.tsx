import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'

export type ChoiceSelectOption = {
  value: string
  label: string
}

type ChoiceSelectMenuProps = {
  label: string
  selectedValues: string[]
  onSelectedValuesChange: (values: string[]) => void
  options: ChoiceSelectOption[]
  allLabel?: string
  allowMultiSelect?: boolean
  defaultMultiSelect?: boolean
  onRequestClose?: () => void
}

type ChoiceSelectControlProps = ChoiceSelectMenuProps & {
  ariaLabel?: string
  disabled?: boolean
  fieldClassName?: string
  required?: boolean
  rootClassName?: string
  triggerClassName?: string
}

function optionClassName(selected: boolean) {
  return selected ? 'table-filter-option table-filter-option--selected' : 'table-filter-option'
}

function choiceSelectSummary({
  label,
  selectedValues,
  options,
  allLabel,
}: {
  label: string
  selectedValues: string[]
  options: ChoiceSelectOption[]
  allLabel?: string
}) {
  const selectedOptions = options.filter((option) => selectedValues.includes(option.value))
  if (selectedOptions.length === 0) return allLabel ?? `全部${label}`
  if (selectedOptions.length === 1) return selectedOptions[0].label
  return `已选 ${selectedOptions.length} 项`
}

export function ChoiceSelectMenu({
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel = '全部',
  allowMultiSelect = false,
  defaultMultiSelect = false,
  onRequestClose,
}: ChoiceSelectMenuProps) {
  const [multiSelect, setMultiSelect] = useState(defaultMultiSelect)
  const visibleOptions = useMemo(
    () => options.slice().sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN')),
    [options],
  )
  const selectedValueSet = useMemo(() => new Set(selectedValues), [selectedValues])
  const singleSelectedValue = selectedValues[0] ?? ''

  function selectSingle(value: string) {
    onSelectedValuesChange(value ? [value] : [])
    onRequestClose?.()
  }

  function toggleMultiValue(value: string) {
    onSelectedValuesChange(
      selectedValueSet.has(value)
        ? selectedValues.filter((current) => current !== value)
        : [...selectedValues, value],
    )
  }

  return (
    <div className="choice-select-menu" role="group" aria-label={`${label}选项`}>
      <div className="choice-select-menu__top-row">
        <button
          aria-selected={selectedValues.length === 0}
          className={optionClassName(selectedValues.length === 0)}
          data-table-filter-option={!multiSelect ? true : undefined}
          role="option"
          type="button"
          onClick={() => selectSingle('')}
        >
          {allLabel}
        </button>
        {allowMultiSelect ? (
          <button
            aria-label={multiSelect ? `切回${label}单选` : `启用${label}多选`}
            aria-pressed={multiSelect}
            className={multiSelect ? 'choice-select-menu__mode-button choice-select-menu__mode-button--active' : 'choice-select-menu__mode-button'}
            type="button"
            onClick={() => setMultiSelect((current) => !current)}
          >
            {multiSelect ? '单选' : '多选'}
          </button>
        ) : null}
      </div>

      {multiSelect ? (
        <div className="choice-select-menu__options choice-select-menu__options--multi">
          {visibleOptions.map((option) => (
            <label key={option.value} className="choice-select-check-option">
              <input
                aria-label={`选择${label} ${option.label}`}
                checked={selectedValueSet.has(option.value)}
                type="checkbox"
                onChange={() => toggleMultiValue(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      ) : (
        <div className="choice-select-menu__options table-filter-options" role="listbox" aria-label={label}>
          {visibleOptions.map((option) => (
            <button
              aria-selected={singleSelectedValue === option.value}
              className={optionClassName(singleSelectedValue === option.value)}
              data-table-filter-option
              key={option.value}
              role="option"
              type="button"
              onClick={() => selectSingle(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ChoiceSelectField({
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel,
  allowMultiSelect = false,
  disabled = false,
  fieldClassName,
  required = false,
}: ChoiceSelectControlProps) {
  const className = ['field', 'choice-select-field', fieldClassName].filter(Boolean).join(' ')

  return (
    <div className={className}>
      <span>{label}</span>
      <ChoiceSelectControl
        label={label}
        selectedValues={selectedValues}
        onSelectedValuesChange={onSelectedValuesChange}
        options={options}
        allLabel={allLabel}
        allowMultiSelect={allowMultiSelect}
        disabled={disabled}
        required={required}
      />
    </div>
  )
}

export function ChoiceSelectControl({
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel,
  allowMultiSelect = false,
  ariaLabel = `选择${label}`,
  disabled = false,
  required = false,
  rootClassName = 'choice-select',
  triggerClassName = 'choice-select-trigger',
}: ChoiceSelectControlProps) {
  const listId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const summary = choiceSelectSummary({
    label,
    selectedValues,
    options,
    allLabel,
  })

  useEffect(() => {
    if (!open || disabled) return undefined
    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [disabled, open])

  return (
    <div className={rootClassName} ref={rootRef}>
      {required ? (
        <input
          aria-hidden="true"
          className="choice-select-required-input"
          readOnly
          required
          tabIndex={-1}
          value={selectedValues[0] ?? ''}
        />
      ) : null}
      <button
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-label={ariaLabel}
        className={triggerClassName}
        disabled={disabled}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && !disabled ? (
        <div className="choice-select-popover" id={listId}>
          <ChoiceSelectMenu
            label={label}
            selectedValues={selectedValues}
            onSelectedValuesChange={onSelectedValuesChange}
            options={options}
            allLabel={allLabel}
            allowMultiSelect={allowMultiSelect}
            defaultMultiSelect={selectedValues.length > 1}
            onRequestClose={() => setOpen(false)}
          />
        </div>
      ) : null}
    </div>
  )
}
