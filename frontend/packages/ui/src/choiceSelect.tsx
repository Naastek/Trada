import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEventHandler, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Plus } from 'lucide-react'

export type ChoiceSelectOption = {
  value: string
  label: string
  disabled?: boolean
}

export type ChoiceSelectCreateAction = {
  label: string
  onSelect: () => void
  disabled?: boolean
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
  sortOptions?: boolean
  wrapOptionLabels?: boolean
  createAction?: ChoiceSelectCreateAction
}

type ChoiceSelectControlProps = ChoiceSelectMenuProps & {
  ariaLabel?: string
  autoFocus?: boolean
  disabled?: boolean
  fieldClassName?: string
  invalid?: boolean
  onBlur?: FocusEventHandler<HTMLButtonElement>
  onOpenChange?: (open: boolean) => void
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
const DOCUMENT_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function visibleChoiceMenuItems(popover: HTMLElement) {
  return Array.from(popover.querySelectorAll<HTMLElement>(
    '.choice-select-menu__all-button, .choice-select-menu__mode-button, .choice-select-menu__create-button, [role="option"], input[type="checkbox"]',
  )).filter(
    (element) => (
      element.tabIndex >= 0
      && !element.hidden
      && element.getAttribute('aria-hidden') !== 'true'
      && !(element instanceof HTMLButtonElement && element.disabled)
      && !(element instanceof HTMLInputElement && element.disabled)
    ),
  )
}

function focusAdjacentDocumentControl(anchor: HTMLElement, excluded: HTMLElement | null, backwards: boolean) {
  const modalScope = anchor.closest<HTMLElement>('[role="dialog"][aria-modal="true"]')
  const focusScope: ParentNode = modalScope ?? document
  const focusable = Array.from(focusScope.querySelectorAll<HTMLElement>(DOCUMENT_FOCUSABLE_SELECTOR)).filter(
    (element) => (
      element.tabIndex >= 0
      && !element.hidden
      && element.getAttribute('aria-hidden') !== 'true'
      && !excluded?.contains(element)
      && (!modalScope || element.closest('[role="dialog"][aria-modal="true"]') === modalScope)
    ),
  )
  const anchorIndex = focusable.indexOf(anchor)
  const adjacentIndex = modalScope && anchorIndex >= 0 && focusable.length > 0
    ? (anchorIndex + (backwards ? -1 : 1) + focusable.length) % focusable.length
    : anchorIndex + (backwards ? -1 : 1)
  const adjacent = anchorIndex >= 0 ? focusable[adjacentIndex] : null
  ;(adjacent ?? anchor).focus()
}

function optionClassName(selected: boolean) {
  return selected
    ? 'choice-select-option choice-select-option--selected table-filter-option table-filter-option--selected'
    : 'choice-select-option table-filter-option'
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
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: ChoiceSelectMenuProps) {
  const [multiSelect, setMultiSelect] = useState(defaultMultiSelect)
  const visibleOptions = useMemo(
    () => sortOptions ? options.slice().sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN')) : options.slice(),
    [options, sortOptions],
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
    <div className={wrapOptionLabels ? 'choice-select-menu choice-select-menu--wrap-labels' : 'choice-select-menu'} role="group" aria-label={`${label}选项`}>
      <div className="choice-select-menu__top-row">
        <button
          aria-pressed={selectedValues.length === 0}
          className={`${optionClassName(selectedValues.length === 0)} choice-select-menu__all-button`}
          data-table-filter-option={!multiSelect ? true : undefined}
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
                disabled={option.disabled}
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
              data-choice-value={option.value}
              data-table-filter-option
              disabled={option.disabled}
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

      {createAction ? (
        <button
          className="choice-select-menu__create-button"
          disabled={createAction.disabled}
          type="button"
          onClick={() => {
            onRequestClose?.()
            createAction.onSelect()
          }}
        >
          <Plus aria-hidden="true" size={14} />
          <span>{createAction.label}</span>
        </button>
      ) : null}
    </div>
  )
}

export function ChoiceSelectField({
  ariaLabel,
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel,
  allowMultiSelect = false,
  disabled = false,
  fieldClassName,
  invalid = false,
  onBlur,
  onOpenChange,
  required = false,
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: ChoiceSelectControlProps) {
  const className = ['field', 'choice-select-field', fieldClassName].filter(Boolean).join(' ')

  return (
    <div className={className}>
      <span>{label}</span>
      <ChoiceSelectControl
        ariaLabel={ariaLabel}
        label={label}
        selectedValues={selectedValues}
        onSelectedValuesChange={onSelectedValuesChange}
        options={options}
        allLabel={allLabel}
        allowMultiSelect={allowMultiSelect}
        disabled={disabled}
        invalid={invalid}
        onBlur={onBlur}
        onOpenChange={onOpenChange}
        required={required}
        sortOptions={sortOptions}
        wrapOptionLabels={wrapOptionLabels}
        createAction={createAction}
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
  autoFocus = false,
  disabled = false,
  invalid = false,
  onBlur,
  onOpenChange,
  required = false,
  rootClassName = 'choice-select',
  triggerClassName = 'choice-select-trigger',
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: ChoiceSelectControlProps) {
  const listId = useId()
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [validationInvalid, setValidationInvalid] = useState(false)
  const [popoverPosition, setPopoverPosition] = useState<ChoiceSelectPopoverPosition | null>(null)
  const summary = choiceSelectSummary({
    label,
    selectedValues,
    options,
    allLabel,
  })

  useEffect(() => {
    if (!required || selectedValues.length > 0) {
      setValidationInvalid(false)
    }
  }, [required, selectedValues.length])

  const updatePopoverPosition = useCallback(() => {
    if (!triggerRef.current) return
    setPopoverPosition(choiceSelectPopoverPosition(triggerRef.current, popoverRef.current))
  }, [])

  const closePopover = useCallback((restoreTriggerFocus = false) => {
    setOpen(false)
    setPopoverPosition(null)
    onOpenChange?.(false)
    if (restoreTriggerFocus) {
      triggerRef.current?.focus()
    }
  }, [onOpenChange])

  const openPopover = useCallback(() => {
    updatePopoverPosition()
    setOpen(true)
    onOpenChange?.(true)
  }, [onOpenChange, updatePopoverPosition])

  const toggleOpen = () => {
    if (open) {
      closePopover(false)
      return
    }
    openPopover()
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
      closePopover(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [closePopover, disabled, open])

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

  useEffect(() => {
    if (!open || disabled || !popoverRef.current) return
    const popover = popoverRef.current
    const selectedCandidate = popover.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"], .choice-select-menu__all-button[aria-pressed="true"], input[type="checkbox"]:checked',
    )
    const focusableOptions = visibleChoiceMenuItems(popover)
    const selectedOption = selectedCandidate && focusableOptions.includes(selectedCandidate) ? selectedCandidate : null
    const firstOption = focusableOptions[0]
    ;(selectedOption ?? firstOption)?.focus()
  }, [disabled, open])

  function handlePopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePopover(true)
      return
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      const trigger = triggerRef.current
      const popover = popoverRef.current
      closePopover(false)
      if (trigger) {
        focusAdjacentDocumentControl(trigger, popover, event.shiftKey)
      }
      return
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !popoverRef.current) return
    const options = visibleChoiceMenuItems(popoverRef.current)
    if (options.length === 0) return

    event.preventDefault()
    event.stopPropagation()
    const activeIndex = options.indexOf(document.activeElement as HTMLElement)
    let nextIndex: number
    if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = options.length - 1
    } else if (event.key === 'ArrowUp') {
      nextIndex = activeIndex <= 0 ? options.length - 1 : activeIndex - 1
    } else {
      nextIndex = activeIndex < 0 || activeIndex === options.length - 1 ? 0 : activeIndex + 1
    }
    options[nextIndex]?.focus()
  }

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
  const resolvedRootClassName = [rootClassName, wrapOptionLabels ? 'choice-select--wrap-labels' : undefined].filter(Boolean).join(' ')
  const resolvedTriggerClassName = [triggerClassName, wrapOptionLabels ? 'choice-select-trigger--wrap-labels' : undefined].filter(Boolean).join(' ')
  const popover = open && !disabled && typeof document !== 'undefined'
    ? createPortal(
      <div
        aria-label={`${label}选择器`}
        className={popoverClassName}
        id={listId}
        ref={popoverRef}
        role="dialog"
        style={popoverStyle}
        onKeyDown={handlePopoverKeyDown}
      >
        <ChoiceSelectMenu
          label={label}
          selectedValues={selectedValues}
          onSelectedValuesChange={(values) => {
            if (values.length > 0) setValidationInvalid(false)
            onSelectedValuesChange(values)
          }}
          options={options}
          allLabel={allLabel}
          allowMultiSelect={allowMultiSelect}
          defaultMultiSelect={selectedValues.length > 1}
          onRequestClose={() => closePopover(true)}
          sortOptions={sortOptions}
          wrapOptionLabels={wrapOptionLabels}
          createAction={createAction}
        />
      </div>,
      document.body,
    )
    : null

  return (
    <div className={resolvedRootClassName} ref={rootRef}>
      {required ? (
        <input
          aria-hidden="true"
          className="choice-select-required-input"
          disabled={disabled}
          required
          tabIndex={-1}
          value={selectedValues[0] ?? ''}
          onChange={() => undefined}
          onInvalid={(event) => {
            event.preventDefault()
            setValidationInvalid(true)
            triggerRef.current?.focus()
          }}
        />
      ) : null}
      <button
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-invalid={invalid || validationInvalid || undefined}
        aria-label={ariaLabel}
        aria-required={required || undefined}
        autoFocus={autoFocus}
        className={resolvedTriggerClassName}
        data-choice-value={selectedValues[0] ?? ''}
        disabled={disabled}
        ref={triggerRef}
        role="combobox"
        type="button"
        value={selectedValues[0] ?? ''}
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && popoverRef.current?.contains(event.relatedTarget)) return
          onBlur?.(event)
        }}
        onClick={toggleOpen}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault()
            openPopover()
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            closePopover(true)
          }
        }}
      >
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {popover}
    </div>
  )
}
