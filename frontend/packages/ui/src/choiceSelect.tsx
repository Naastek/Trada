import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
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

type ChoiceSelectPopoverPosition = {
  left: number
  placement: 'bottom' | 'top'
  top: number
  width: number
}

const CHOICE_SELECT_POPOVER_GAP = 4
const CHOICE_SELECT_POPOVER_MARGIN = 8
const CHOICE_SELECT_POPOVER_MIN_WIDTH = 220
const CHOICE_SELECT_POPOVER_FALLBACK_HEIGHT = 240

function optionClassName(selected: boolean) {
  return selected ? 'table-filter-option table-filter-option--selected' : 'table-filter-option'
}

function choiceSelectPopoverPosition(
  trigger: HTMLElement,
  popover: HTMLElement | null,
): ChoiceSelectPopoverPosition {
  const rect = trigger.getBoundingClientRect()
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight
  const availableWidth = Math.max(0, viewportWidth - CHOICE_SELECT_POPOVER_MARGIN * 2)
  const desiredWidth = Math.max(Math.ceil(rect.width), CHOICE_SELECT_POPOVER_MIN_WIDTH)
  const width = availableWidth > 0 ? Math.min(desiredWidth, availableWidth) : desiredWidth
  const maxLeft = Math.max(CHOICE_SELECT_POPOVER_MARGIN, viewportWidth - width - CHOICE_SELECT_POPOVER_MARGIN)
  const left = Math.max(CHOICE_SELECT_POPOVER_MARGIN, Math.min(Math.round(rect.left), maxLeft))
  const popoverHeight = Math.ceil(
    popover?.getBoundingClientRect().height
      || popover?.offsetHeight
      || CHOICE_SELECT_POPOVER_FALLBACK_HEIGHT,
  )
  const belowTop = Math.round(rect.bottom + CHOICE_SELECT_POPOVER_GAP)
  const aboveTop = Math.round(rect.top - popoverHeight - CHOICE_SELECT_POPOVER_GAP)
  const belowFits = belowTop + popoverHeight <= viewportHeight - CHOICE_SELECT_POPOVER_MARGIN
  const aboveFits = aboveTop >= CHOICE_SELECT_POPOVER_MARGIN
  const shouldPlaceAbove = !belowFits && aboveFits && rect.top > viewportHeight - rect.bottom
  const unclampedTop = shouldPlaceAbove ? aboveTop : belowTop
  const maxTop = Math.max(CHOICE_SELECT_POPOVER_MARGIN, viewportHeight - popoverHeight - CHOICE_SELECT_POPOVER_MARGIN)
  const top = Math.max(CHOICE_SELECT_POPOVER_MARGIN, Math.min(unclampedTop, maxTop))

  return {
    left,
    placement: shouldPlaceAbove ? 'top' : 'bottom',
    top,
    width,
  }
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
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [popoverPosition, setPopoverPosition] = useState<ChoiceSelectPopoverPosition | null>(null)
  const summary = choiceSelectSummary({
    label,
    selectedValues,
    options,
    allLabel,
  })

  const updatePopoverPosition = useCallback(() => {
    if (!triggerRef.current) return
    setPopoverPosition(choiceSelectPopoverPosition(triggerRef.current, popoverRef.current))
  }, [])

  const toggleOpen = () => {
    if (open) {
      setOpen(false)
      setPopoverPosition(null)
      return
    }
    updatePopoverPosition()
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (!open || disabled) {
      setPopoverPosition(null)
      return
    }
    updatePopoverPosition()
  }, [disabled, open, updatePopoverPosition])

  useEffect(() => {
    if (!open || disabled) return undefined
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
      setPopoverPosition(null)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [disabled, open])

  useEffect(() => {
    if (!open || disabled) return undefined
    const handleViewportChange = () => updatePopoverPosition()
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('scroll', handleViewportChange, true)
    return () => {
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('scroll', handleViewportChange, true)
    }
  }, [disabled, open, updatePopoverPosition])

  const popoverStyle: CSSProperties = popoverPosition
    ? {
      left: popoverPosition.left,
      position: 'fixed',
      top: popoverPosition.top,
      width: popoverPosition.width,
    }
    : {
      left: 0,
      position: 'fixed',
      top: 0,
      visibility: 'hidden',
      width: CHOICE_SELECT_POPOVER_MIN_WIDTH,
    }
  const popoverClassName = [
    'choice-select-popover',
    popoverPosition?.placement === 'top' ? 'choice-select-popover--top' : undefined,
  ].filter(Boolean).join(' ')
  const popover = open && !disabled && typeof document !== 'undefined'
    ? createPortal(
      <div className={popoverClassName} id={listId} ref={popoverRef} style={popoverStyle}>
        <ChoiceSelectMenu
          label={label}
          selectedValues={selectedValues}
          onSelectedValuesChange={onSelectedValuesChange}
          options={options}
          allLabel={allLabel}
          allowMultiSelect={allowMultiSelect}
          defaultMultiSelect={selectedValues.length > 1}
          onRequestClose={() => {
            setOpen(false)
            setPopoverPosition(null)
          }}
        />
      </div>,
      document.body,
    )
    : null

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
        ref={triggerRef}
        type="button"
        onClick={toggleOpen}
      >
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {popover}
    </div>
  )
}
