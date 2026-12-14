import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type FocusEventHandler, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { Checkbox } from './checkbox'
import { FloatingPopover } from './floating'
import { isComposingEvent } from './ime'
import { SearchField } from './searchField'

export type ChoiceSelectOption = {
  value: string
  label: string
  disabled?: boolean
  group?: string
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
  showEmptyOption?: boolean
  allowMultiSelect?: boolean
  defaultMultiSelect?: boolean
  onRequestClose?: () => void
  sortOptions?: boolean
  wrapOptionLabels?: boolean
  createAction?: ChoiceSelectCreateAction
}

type ChoiceSelectControlProps = ChoiceSelectMenuProps & {
  ariaLabel?: string
  ariaDescribedBy?: string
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
    '.choice-select-menu__all-button, .choice-select-menu__mode-button, .choice-select-menu__create-button, [role="option"], [role="checkbox"]',
  )).filter(
    (element) => (
      element.tabIndex >= 0
      && !element.hidden
      && element.getAttribute('aria-hidden') !== 'true'
      && !(element instanceof HTMLButtonElement && element.disabled)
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
  ;(adjacent ?? anchor).focus({ preventScroll: true })
}

const PINYIN_BOUNDARIES = [
  ['a', '吖'], ['b', '丷'], ['c', '嚓'], ['d', '咑'], ['e', '妸'], ['f', '发'], ['g', '旮'],
  ['h', '哈'], ['j', '丌'], ['k', '咔'], ['l', '垃'], ['m', '呣'], ['n', '拏'], ['o', '喔'],
  ['p', '妑'], ['q', '七'], ['r', '呥'], ['s', '仨'], ['t', '他'], ['w', '屲'], ['x', '夕'],
  ['y', '丫'], ['z', '帀'],
] as const

const pinyinCollator = new Intl.Collator('zh-CN-u-co-pinyin')

function charPinyinInitial(character: string): string {
  let initial = 'a'
  for (const [letter, boundary] of PINYIN_BOUNDARIES) {
    if (pinyinCollator.compare(character, boundary) < 0) break
    initial = letter
  }
  return initial
}

function optionSearchTokens(label: string) {
  const lower = label.toLocaleLowerCase()
  let charInitials = ''
  let wordInitials = ''
  let inLatinWord = false
  for (const character of label) {
    if (/[A-Za-z0-9]/.test(character)) {
      const ch = character.toLowerCase()
      charInitials += ch
      if (!inLatinWord) {
        wordInitials += ch
        inLatinWord = true
      }
    } else {
      inLatinWord = false
      if (/[\u3400-\u9fff]/.test(character)) {
        const ch = charPinyinInitial(character)
        charInitials += ch
        wordInitials += ch
      }
    }
  }
  return { lower, charInitials, wordInitials }
}

function isPlaceholderPromptLabel(label: string | undefined) {
  const normalized = label?.trim() ?? ''
  return normalized === '请选择' || normalized.startsWith('请选择')
}

function optionClassName(selected: boolean) {
  return selected
    ? 'choice-select-option choice-select-option--selected table-filter-option table-filter-option--selected'
    : 'choice-select-option table-filter-option'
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
  showEmptyOption = true,
  allowMultiSelect = false,
  defaultMultiSelect = false,
  onRequestClose,
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: ChoiceSelectMenuProps) {
  const [multiSelect, setMultiSelect] = useState(defaultMultiSelect)
  const [query, setQuery] = useState('')
  const optionsListRef = useRef<HTMLDivElement | null>(null)
  const highlightRef = useRef<HTMLSpanElement | null>(null)
  const hadHighlightRef = useRef(false)

  const moveHighlight = useCallback((item: HTMLElement, instant: boolean) => {
    const hl = highlightRef.current
    if (!hl || item.offsetHeight <= 0) return
    hl.dataset.instant = String(instant || !hadHighlightRef.current)
    hl.dataset.danger = String(item.dataset.danger === 'true')
    hl.style.height = `${item.offsetHeight}px`
    hl.style.transform = `translate3d(0, ${item.offsetTop}px, 0)`
    hl.style.opacity = '1'
    hadHighlightRef.current = true
  }, [])

  const clearHighlight = useCallback(() => {
    const hl = highlightRef.current
    if (!hl) return
    hl.style.opacity = '0'
    hadHighlightRef.current = false
  }, [])
  const selectableOptions = useMemo(
    () => options.filter((option) => Boolean(option.value) || !isPlaceholderPromptLabel(option.label)),
    [options],
  )
  const [searchAvailable, setSearchAvailable] = useState(selectableOptions.length > 7)
  useEffect(() => {
    if (selectableOptions.length > 7) setSearchAvailable(true)
  }, [selectableOptions.length])
  const visibleOptions = useMemo(
    () => sortOptions ? selectableOptions.slice().sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN')) : selectableOptions.slice(),
    [selectableOptions, sortOptions],
  )
  const searchableOptions = useMemo(
    () => visibleOptions.map((option) => ({ option, ...optionSearchTokens(option.label) })),
    [visibleOptions],
  )
  const selectedValueSet = useMemo(() => new Set(selectedValues), [selectedValues])
  const singleSelectedValue = selectedValues[0] ?? ''
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const compactQuery = normalizedQuery.replace(/\s+/g, '')
  const matchingOptions = useMemo(() => {
    if (!normalizedQuery) return visibleOptions
    return searchableOptions
      .filter(({ lower, charInitials, wordInitials }) => (
        lower.includes(normalizedQuery)
        || (compactQuery.length > 0 && (charInitials.includes(compactQuery) || wordInitials.includes(compactQuery)))
      ))
      .map(({ option }) => option)
  }, [compactQuery, normalizedQuery, searchableOptions, visibleOptions])
  const showAllButton = showEmptyOption && !isPlaceholderPromptLabel(allLabel)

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

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isComposingEvent(event) || event.defaultPrevented) return
    if (event.target instanceof HTMLInputElement && !['ArrowDown', 'ArrowUp'].includes(event.key)) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !event.currentTarget) return
    const options = visibleChoiceMenuItems(event.currentTarget)
    if (options.length === 0) return

    event.preventDefault()
    event.stopPropagation()
    const activeIndex = options.indexOf(document.activeElement as HTMLElement)
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? options.length - 1
        : event.key === 'ArrowUp' ? activeIndex <= 0 ? options.length - 1 : activeIndex - 1
          : activeIndex < 0 || activeIndex === options.length - 1 ? 0 : activeIndex + 1
    options[nextIndex]?.focus({ preventScroll: true })
    options[nextIndex]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <div className={wrapOptionLabels ? 'choice-select-menu choice-select-menu--wrap-labels' : 'choice-select-menu'} role="group" aria-label={`${label}选项`} onKeyDown={handleMenuKeyDown}>
      {showAllButton || allowMultiSelect ? (
        <div className="choice-select-menu__top-row">
          {showAllButton ? <button
            aria-pressed={selectedValues.length === 0}
            className={`${optionClassName(selectedValues.length === 0)} choice-select-menu__all-button`}
            data-table-filter-option={!multiSelect ? true : undefined}
            type="button"
            onClick={() => selectSingle('')}
          >
            {allLabel}
          </button> : null}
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
      ) : null}

      {searchAvailable ? <SearchField ariaLabel={`搜索${label}`} placeholder={`搜索${label}`} value={query} onValueChange={setQuery} clearable size="compact" /> : null}
      <div
        aria-label={label}
        className={multiSelect ? 'choice-select-menu__options choice-select-menu__options--multi' : 'choice-select-menu__options table-filter-options'}
        ref={optionsListRef}
        role={multiSelect ? undefined : 'listbox'}
        onPointerLeave={clearHighlight}
      >
      <span aria-hidden="true" className="choice-select-menu__highlight" ref={highlightRef} />
      {(() => {
        const renderItem = (option: ChoiceSelectOption) =>
          multiSelect ? (
            <Checkbox
              ariaLabel={`选择${label} ${option.label}`}
              checked={selectedValueSet.has(option.value)}
              className="choice-select-check-option"
              disabled={option.disabled}
              key={option.value}
              size="compact"
              onCheckedChange={() => toggleMultiValue(option.value)}
            >
              <span>{option.label}</span>
            </Checkbox>
          ) : (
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
              onFocus={(event) => moveHighlight(event.currentTarget, true)}
              onPointerEnter={(event) => moveHighlight(event.currentTarget, false)}
            >
              {option.label}
            </button>
          )

        const hasGroups = matchingOptions.some((option) => Boolean(option.group))
        if (!hasGroups) {
          return matchingOptions.map(renderItem)
        }

        const grouped: Array<{ label: string; items: ChoiceSelectOption[] }> = []
        const groupMap = new Map<string, ChoiceSelectOption[]>()
        for (const option of matchingOptions) {
          const groupLabel = option.group?.trim() || ''
          let bucket = groupMap.get(groupLabel)
          if (!bucket) {
            bucket = []
            groupMap.set(groupLabel, bucket)
            grouped.push({ label: groupLabel, items: bucket })
          }
          bucket.push(option)
        }

        return grouped.map((section, sectionIndex) =>
          section.label ? (
            <div
              aria-label={section.label}
              className={sectionIndex > 0 ? 'choice-select-menu__group choice-select-menu__group--separated' : 'choice-select-menu__group'}
              key={section.label}
              role="group"
            >
              <div className="choice-select-menu__group-label" role="presentation">
                {section.label}
              </div>
              {section.items.map(renderItem)}
            </div>
          ) : (
            section.items.map(renderItem)
          ),
        )
      })()}
      {matchingOptions.length === 0 ? <span className="choice-select-menu__empty" role="status">没有匹配选项</span> : null}
      </div>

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
  description,
  error,
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel,
  showEmptyOption = true,
  allowMultiSelect = false,
  defaultMultiSelect = false,
  disabled = false,
  fieldClassName,
  invalid = false,
  onBlur,
  onOpenChange,
  required = false,
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: ChoiceSelectControlProps & { description?: ReactNode; error?: ReactNode }) {
  const messageId = useId()
  const describedBy = [description ? `${messageId}-description` : '', error ? `${messageId}-error` : ''].filter(Boolean).join(' ') || undefined
  const className = ['field', 'choice-select-field', error ? 'field--invalid' : '', fieldClassName].filter(Boolean).join(' ')

  return (
    <div className={className}>
      <span>{label}</span>
      <ChoiceSelectControl
        ariaLabel={ariaLabel}
        ariaDescribedBy={describedBy}
        label={label}
        selectedValues={selectedValues}
        onSelectedValuesChange={onSelectedValuesChange}
        options={options}
        allLabel={allLabel}
        showEmptyOption={showEmptyOption}
        allowMultiSelect={allowMultiSelect}
        defaultMultiSelect={defaultMultiSelect}
        disabled={disabled}
        invalid={invalid || Boolean(error)}
        onBlur={onBlur}
        onOpenChange={onOpenChange}
        required={required}
        sortOptions={sortOptions}
        wrapOptionLabels={wrapOptionLabels}
        createAction={createAction}
      />
      {description ? <small className="field__description" id={`${messageId}-description`}>{description}</small> : null}
      {error ? <small className="field__error" id={`${messageId}-error`} role="alert">{error}</small> : null}
    </div>
  )
}

export function ChoiceSelectControl({
  label,
  selectedValues,
  onSelectedValuesChange,
  options,
  allLabel,
  showEmptyOption = true,
  allowMultiSelect = false,
  defaultMultiSelect = false,
  ariaLabel = `选择${label}`,
  ariaDescribedBy,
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
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [validationInvalid, setValidationInvalid] = useState(false)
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

  const closePopover = useCallback((restoreTriggerFocus = false) => {
    setOpen(false)
    onOpenChange?.(false)
    if (restoreTriggerFocus) {
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [onOpenChange])

  const openPopover = useCallback(() => {
    setOpen(true)
    onOpenChange?.(true)
  }, [onOpenChange])

  useEffect(() => {
    if (disabled && open) closePopover(false)
  }, [closePopover, disabled, open])

  const toggleOpen = () => {
    if (open) {
      closePopover(false)
      return
    }
    openPopover()
  }

  useEffect(() => {
    if (!open || disabled || !popoverRef.current) return
    const popover = popoverRef.current
    const selectedCandidate = popover.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"], .choice-select-menu__all-button[aria-pressed="true"], [role="checkbox"][aria-checked="true"]',
    )
    const focusableOptions = visibleChoiceMenuItems(popover)
    const selectedOption = selectedCandidate && focusableOptions.includes(selectedCandidate) ? selectedCandidate : null
    const firstOption = focusableOptions[0]
    const search = popover.querySelector<HTMLInputElement>('input[type="search"]')
    ;(search ?? selectedOption ?? firstOption)?.focus({ preventScroll: true })
    selectedOption?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [disabled, open])

  function handlePopoverKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isComposingEvent(event) || event.defaultPrevented) return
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
      const search = popover?.querySelector<HTMLInputElement>('input[type="search"]')
      const clear = popover?.querySelector<HTMLButtonElement>('.trada-search-field__clear')
      // Search and its clear action remain reachable; arrows navigate options,
      // and Tab from an option still leaves the picker for the next form field.
      if (search && ((!event.shiftKey && event.target === search) || event.target === clear || (event.shiftKey && event.target !== search))) {
        const target = event.shiftKey
          ? event.target === clear ? search : clear ?? search
          : event.target === search && clear ? clear : visibleChoiceMenuItems(popover!)[0]
        target?.focus({ preventScroll: true })
        target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
        return
      }
      closePopover(false)
      if (trigger) {
        focusAdjacentDocumentControl(trigger, popover, event.shiftKey)
      }
      return
    }

  }

  const resolvedRootClassName = [rootClassName, wrapOptionLabels ? 'choice-select--wrap-labels' : undefined].filter(Boolean).join(' ')
  const resolvedTriggerClassName = [triggerClassName, wrapOptionLabels ? 'choice-select-trigger--wrap-labels' : undefined].filter(Boolean).join(' ')
  const popover = !disabled
    ? <FloatingPopover
        anchorRef={triggerRef}
        className="choice-select-popover"
        contentRef={popoverRef}
        id={listId}
        label={`${label}选择器`}
        open={open}
        placement="bottom-start"
        matchAnchorWidth
        role="dialog"
        width="auto"
        onClose={() => closePopover(false)}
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
          showEmptyOption={showEmptyOption}
          allowMultiSelect={allowMultiSelect}
          defaultMultiSelect={defaultMultiSelect || selectedValues.length > 1}
          onRequestClose={() => closePopover(true)}
          sortOptions={sortOptions}
          wrapOptionLabels={wrapOptionLabels}
          createAction={createAction}
        />
      </FloatingPopover>
    : null

  return (
    <div className={resolvedRootClassName}>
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
            triggerRef.current?.focus({ preventScroll: true })
          }}
        />
      ) : null}
      <button
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-invalid={invalid || validationInvalid || undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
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
          if (isComposingEvent(event)) return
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
        <ChevronDown size={14} aria-hidden="true" className="choice-select-trigger__chevron" />
      </button>
      {popover}
    </div>
  )
}
