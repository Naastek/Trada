import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type FormHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, Upload } from 'lucide-react'
import { ChoiceSelectField, type ChoiceSelectCreateAction, type ChoiceSelectOption } from './choiceSelect'
import { triggerHaptic } from './haptics'
import { isComposingEvent } from './ime'
import { ScrollArea } from './scrollArea'
import { FloatingPopover } from './floating'
import { addMonthsClamped, calendarCells, dateInputValue, isoDate, normalizeDateInputValue, padDatePart, parseDateValue, startOfMonth } from './formDateUtils'

export { CheckboxField } from './checkbox'
export { isComposingEvent, type KeyboardLikeEvent } from './ime'
export { SearchField } from './searchField'

export type FieldHighlight = false | 'required' | 'optional'

type InputModeValue = 'none' | 'text' | 'tel' | 'url' | 'email' | 'numeric' | 'decimal' | 'search'
type EnterKeyHintValue = 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send'

function resolveDefaultInputMode(type: string): InputModeValue | undefined {
  if (type === 'email') return 'email'
  if (type === 'tel') return 'tel'
  if (type === 'url') return 'url'
  if (type === 'search') return 'search'
  if (type === 'number') return 'decimal'
  return undefined
}

import { FieldFrame, fieldStateClassName } from './fieldFeedback'
export { FieldFrame } from './fieldFeedback'

/**
 * A compact, non-editable label/value pair for a value derived from another
 * form choice or supplied by the surrounding context. It deliberately does
 * not expose input, disabled, readOnly, or change-handler props: callers must
 * not present a non-editable reference as a disabled text field.
 */
export function DisplayField({
  label,
  value,
  emptyText = '—',
  hint,
  description,
  className,
}: {
  label: ReactNode
  value?: ReactNode
  emptyText?: ReactNode
  hint?: ReactNode
  description?: ReactNode
  className?: string
}) {
  const labelId = useId()
  const displayValue = value === undefined || value === null || value === '' ? emptyText : value
  return (
    <div className={['field', 'field--display', className].filter(Boolean).join(' ')}>
      <span id={labelId}>{label}</span>
      <output aria-labelledby={labelId} className="display-field__value">
        {displayValue}
      </output>
      {description ? <small className="field__description">{description}</small> : null}
      {hint ? <small className="field__hint">{hint}</small> : null}
    </div>
  )
}


const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']
const DATE_INPUT_DOCUMENT_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusAdjacentDateControl(anchor: HTMLElement, excluded: HTMLElement | null, backwards: boolean) {
  const modalScope = anchor.closest<HTMLElement>('[role="dialog"][aria-modal="true"]')
  const focusScope: ParentNode = modalScope ?? document
  const focusable = Array.from(focusScope.querySelectorAll<HTMLElement>(DATE_INPUT_DOCUMENT_FOCUSABLE_SELECTOR)).filter(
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
  ariaDescribedBy,
  id,
  name,
  autoFocus = false,
  onCommit,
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
  ariaDescribedBy?: string
  id?: string
  name?: string
  autoFocus?: boolean
  onCommit?: (value: string) => void
}) {
  const selectedDate = useMemo(() => parseDateValue(value), [value])
  const selectedIso = selectedDate ? isoDate(selectedDate) : ''
  const inputRef = useRef<HTMLInputElement | null>(null)
  const previousMonthButtonRef = useRef<HTMLButtonElement | null>(null)
  const nextMonthButtonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const popoverPointerInteractionRef = useRef(false)
  const focusCalendarOnOpenRef = useRef(false)
  const pendingDayFocusRef = useRef<string | null>(null)
  const suppressFocusOpenRef = useRef(false)
  const popoverId = useId()
  const [open, setOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(selectedDate ?? new Date()))
  const [calendarFocusIso, setCalendarFocusIso] = useState(() => isoDate(selectedDate ?? new Date()))
  const cells = useMemo(() => calendarCells(viewMonth), [viewMonth])
  const calendarTabStopIso = cells.some((cell) => cell.iso === calendarFocusIso)
    ? calendarFocusIso
    : cells.find((cell) => !cell.outside)?.iso ?? cells[0]?.iso ?? ''
  const monthLabel = `${viewMonth.getFullYear()} 年 ${viewMonth.getMonth() + 1} 月`
  const todayIso = isoDate(new Date())
  const label = ariaLabel ?? '日期'

  const isDateInputFocusTarget = useCallback((target: EventTarget | null) => {
    return target instanceof HTMLElement
      && (target === inputRef.current || popoverRef.current?.contains(target) === true)
  }, [])

  const focusInitialCalendarDay = useCallback(() => {
    if (!popoverRef.current) return
    const selectedDay = popoverRef.current.querySelector<HTMLButtonElement>('.date-input-day[aria-pressed="true"]')
    const firstCurrentMonthDay = popoverRef.current.querySelector<HTMLButtonElement>(
      '.date-input-day:not(.date-input-day--outside)',
    )
    ;(selectedDay ?? firstCurrentMonthDay)?.focus({ preventScroll: true })
  }, [])

  const openCalendar = useCallback((focusCalendar = false) => {
    if (suppressFocusOpenRef.current) return
    if (disabled || readOnly) return
    const requestedMonth = startOfMonth(selectedDate ?? new Date())
    setCalendarFocusIso(isoDate(selectedDate ?? new Date()))
    const monthWillChange = requestedMonth.getTime() !== viewMonth.getTime()
    setViewMonth(requestedMonth)
    if (open) {
      if (focusCalendar) {
        if (monthWillChange) {
          focusCalendarOnOpenRef.current = true
        } else {
          focusInitialCalendarDay()
        }
      }
      return
    }
    focusCalendarOnOpenRef.current = focusCalendar
    setOpen(true)
  }, [disabled, focusInitialCalendarDay, open, readOnly, selectedDate, viewMonth])

  const closeCalendar = useCallback((restoreInputFocus = false) => {
    setOpen(false)
    focusCalendarOnOpenRef.current = false
    pendingDayFocusRef.current = null
    if (restoreInputFocus && inputRef.current) {
      suppressFocusOpenRef.current = true
      inputRef.current.focus({ preventScroll: true })
      queueMicrotask(() => {
        suppressFocusOpenRef.current = false
      })
    }
  }, [])

  useEffect(() => {
    if (!disabled && !readOnly) return
    setOpen(false)
    focusCalendarOnOpenRef.current = false
    pendingDayFocusRef.current = null
  }, [disabled, readOnly])

  function changeCalendarMonth(offset: number) {
    const focusDate = parseDateValue(calendarTabStopIso) ?? selectedDate ?? viewMonth
    const nextDate = addMonthsClamped(focusDate, offset)
    setCalendarFocusIso(isoDate(nextDate))
    setViewMonth(startOfMonth(nextDate))
  }

  useEffect(() => {
    if (!open || disabled || readOnly || !popoverRef.current) return
    if (!focusCalendarOnOpenRef.current) return
    focusCalendarOnOpenRef.current = false
    focusInitialCalendarDay()
  }, [cells, disabled, focusInitialCalendarDay, open, readOnly])

  useEffect(() => {
    const pendingIso = pendingDayFocusRef.current
    if (!open || !pendingIso || !popoverRef.current) return
    const pendingDay = Array.from(popoverRef.current.querySelectorAll<HTMLButtonElement>('.date-input-day'))
      .find((element) => element.dataset.date === pendingIso)
    if (pendingDay) {
      pendingDayFocusRef.current = null
      pendingDay.focus({ preventScroll: true })
    }
  }, [cells, open])

  function handleCalendarKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isComposingEvent(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeCalendar(true)
      return
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      const eventTarget = event.target as HTMLElement
      const activeDay = eventTarget.closest<HTMLButtonElement>('.date-input-day')
      const previousMonthButton = previousMonthButtonRef.current
      const nextMonthButton = nextMonthButtonRef.current
      const tabStopDay = popoverRef.current?.querySelector<HTMLButtonElement>(
        `.date-input-day[data-date="${calendarTabStopIso}"]`,
      )
      const internalTarget = event.shiftKey
        ? activeDay
          ? nextMonthButton
          : eventTarget === nextMonthButton
            ? previousMonthButton
            : null
        : eventTarget === previousMonthButton
          ? nextMonthButton
          : eventTarget === nextMonthButton
            ? tabStopDay
            : null

      if (internalTarget) {
        internalTarget.focus({ preventScroll: true })
        return
      }

      const input = inputRef.current
      const popover = popoverRef.current
      closeCalendar(false)
      if (input) {
        focusAdjacentDateControl(input, popover, event.shiftKey)
      }
      return
    }

    const activeDay = (event.target as HTMLElement).closest<HTMLButtonElement>('.date-input-day')
    if (!activeDay) return

    const activeDate = parseDateValue(activeDay.dataset.date ?? '')
    if (!activeDate) return
    const monthOffset = event.key === 'PageUp' ? -1 : event.key === 'PageDown' ? 1 : 0
    if (monthOffset !== 0) {
      event.preventDefault()
      event.stopPropagation()
      const nextDate = addMonthsClamped(activeDate, monthOffset)
      const nextIso = isoDate(nextDate)
      pendingDayFocusRef.current = nextIso
      setCalendarFocusIso(nextIso)
      setViewMonth(startOfMonth(nextDate))
      return
    }

    const dayOffset = event.key === 'ArrowLeft'
      ? -1
      : event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp'
          ? -7
          : event.key === 'ArrowDown'
            ? 7
            : 0
    if (dayOffset === 0) return

    event.preventDefault()
    event.stopPropagation()
    const nextDate = new Date(activeDate.getFullYear(), activeDate.getMonth(), activeDate.getDate() + dayOffset)
    const nextIso = isoDate(nextDate)
    setCalendarFocusIso(nextIso)
    const nextMonth = startOfMonth(nextDate)
    if (nextMonth.getTime() !== viewMonth.getTime()) {
      pendingDayFocusRef.current = nextIso
      setViewMonth(nextMonth)
      return
    }
    const nextDay = Array.from(popoverRef.current?.querySelectorAll<HTMLButtonElement>('.date-input-day') ?? [])
      .find((element) => element.dataset.date === nextIso)
    nextDay?.focus({ preventScroll: true })
  }

  const popover = !disabled && !readOnly
    ? <FloatingPopover
        anchorRef={inputRef}
        className="date-input-popover"
        contentRef={popoverRef}
        id={popoverId}
        label={`${label}日期选择`}
        open={open}
        placement="bottom-start"
        role="dialog"
        width={276}
        onClose={() => closeCalendar(false)}
        onKeyDown={handleCalendarKeyDown}
      >
        <div className="date-input-popover__calendar" onPointerDownCapture={() => { popoverPointerInteractionRef.current = true }}>
          <div className="date-input-popover__header">
          <button
            aria-keyshortcuts="PageUp"
            aria-label="上一月"
            ref={previousMonthButtonRef}
            type="button"
            onClick={() => changeCalendarMonth(-1)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <strong>{monthLabel}</strong>
          <button
            aria-keyshortcuts="PageDown"
            aria-label="下一月"
            ref={nextMonthButtonRef}
            type="button"
            onClick={() => changeCalendarMonth(1)}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
          </div>
          <div className="date-input-weekdays" aria-hidden="true">
          {WEEKDAY_LABELS.map((weekday) => <span key={weekday}>{weekday}</span>)}
          </div>
          <div className="date-input-calendar" role="group" aria-label={monthLabel}>
          {cells.map((cell) => {
            const isSelected = cell.iso === selectedIso
            const isToday = cell.iso === todayIso
            const dayClassName = [
              'date-input-day',
              cell.outside ? 'date-input-day--outside' : undefined,
              isSelected ? 'date-input-day--selected' : undefined,
              isToday ? 'date-input-day--today' : undefined,
            ].filter(Boolean).join(' ')
            return (
              <button
                aria-label={`选择 ${cell.iso}`}
                aria-pressed={isSelected}
                className={dayClassName}
                data-date={cell.iso}
                key={cell.iso}
                tabIndex={cell.iso === calendarTabStopIso ? 0 : -1}
                type="button"
                onFocus={() => setCalendarFocusIso(cell.iso)}
                onClick={() => {
                  onChange(cell.iso)
                  onCommit?.(cell.iso)
                  closeCalendar(true)
                }}
              >
                {cell.day}
              </button>
            )
          })}
          </div>
        </div>
      </FloatingPopover>
    : null

  return (
    <>
      <input
        aria-controls={open ? popoverId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid || undefined} aria-describedby={ariaDescribedBy} id={id} name={name}
        autoFocus={autoFocus}
        className={['date-input__field', className].filter(Boolean).join(' ')}
        disabled={disabled}
        enterKeyHint="done"
        inputMode="numeric"
        placeholder={placeholder}
        readOnly={readOnly}
        ref={inputRef}
        required={required}
        type="text"
        value={dateInputValue(value)}
        onBlur={(event) => {
          const nextTarget = event.relatedTarget
          const committedValue = normalizeDateInputValue(event.currentTarget.value)
          const continuesInCalendar = isDateInputFocusTarget(nextTarget) || popoverPointerInteractionRef.current
          popoverPointerInteractionRef.current = false
          if (!continuesInCalendar) onCommit?.(committedValue)
        }}
        onChange={(event) => onChange(normalizeDateInputValue(event.target.value))}
        onClick={() => openCalendar(false)}
        onKeyDown={(event) => {
          if (isComposingEvent(event)) return
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            closeCalendar(true)
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            openCalendar(true)
          }
          if (event.key === 'Tab' && open) {
            if (event.shiftKey) {
              event.preventDefault()
              closeCalendar(false)
              if (inputRef.current) {
                focusAdjacentDateControl(inputRef.current, popoverRef.current, true)
              }
            } else if (previousMonthButtonRef.current) {
              event.preventDefault()
              previousMonthButtonRef.current.focus({ preventScroll: true })
            } else {
              closeCalendar(false)
            }
          }
        }}
      />
      {popover}
    </>
  )
}

/** Month-only counterpart of DateInput. Values remain YYYY-MM, never invented days. */
export function MonthInput({ value, onChange, required = false, placeholder = 'YYYY-MM', disabled = false, readOnly = false, ariaLabel, ariaInvalid, ariaDescribedBy, id: inputId, name }: {
  value: string
  onChange: (value: string) => void
  required?: boolean
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  ariaLabel?: string
  ariaInvalid?: boolean
  ariaDescribedBy?: string
  id?: string
  name?: string
}) {
  const valid = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value)
  const today = new Date()
  const selectedYear = valid ? Number(value.slice(0, 4)) : today.getFullYear()
  const selectedMonth = valid ? Number(value.slice(5)) - 1 : today.getMonth()
  const [open, setOpen] = useState(false)
  const [year, setYear] = useState(selectedYear)
  const [focusMonth, setFocusMonth] = useState(selectedMonth)
  const [draft, setDraft] = useState(value)
  useEffect(() => { setDraft(value) }, [value])
  const inputRef = useRef<HTMLInputElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const pendingFocus = useRef(false)
  const id = useId()
  const label = ariaLabel ?? '月份'

  function close(restore = false) {
    setOpen(false)
    pendingFocus.current = false
    if (restore) inputRef.current?.focus({ preventScroll: true })
  }

  function show(keyboard = false) {
    if (disabled || readOnly) return
    setYear(selectedYear)
    setFocusMonth(selectedMonth)
    pendingFocus.current = keyboard
    setOpen(true)
    if (open && keyboard) popoverRef.current?.querySelector<HTMLButtonElement>(`[data-month="${selectedMonth}"]`)?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (disabled || readOnly) setOpen(false)
  }, [disabled, readOnly])

  useEffect(() => {
    if (!open || !pendingFocus.current) return
    popoverRef.current?.querySelector<HTMLButtonElement>(`[data-month="${focusMonth}"]`)?.focus({ preventScroll: true })
    pendingFocus.current = false
  }, [open, year, focusMonth])

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isComposingEvent(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      const buttons = Array.from(popoverRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])
        .filter((button) => button.tabIndex >= 0)
      const current = buttons.indexOf(event.target as HTMLButtonElement)
      const next = buttons[current + (event.shiftKey ? -1 : 1)]
      event.preventDefault()
      event.stopPropagation()
      if (next) next.focus({ preventScroll: true })
      else {
        if (inputRef.current) focusAdjacentDateControl(inputRef.current, popoverRef.current, event.shiftKey)
        close()
      }
      return
    }
    const month = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-month]')
    if (!month) return
    const current = Number(month.dataset.month)
    const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 } as Record<string, number>)[event.key]
    if (delta === undefined && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    event.stopPropagation()
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? 11 : current + delta
    const nextYear = year + Math.floor(target / 12)
    if (nextYear < 1 || nextYear > 9999) return
    pendingFocus.current = true
    setYear(nextYear)
    setFocusMonth((target + 12) % 12)
  }

  return <>
    <input aria-controls={open ? id : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label={ariaLabel} aria-invalid={ariaInvalid || undefined} aria-describedby={ariaDescribedBy} id={inputId} name={name}
      className="date-input__field" disabled={disabled} enterKeyHint="done" inputMode="numeric" pattern="[0-9]{4}-(0[1-9]|1[0-2])" placeholder={placeholder} readOnly={readOnly}
      ref={inputRef} required={required} type="text" value={draft} onBlur={() => setDraft(value)} onChange={(event) => {
        const next = event.target.value.replace('/', '-')
        setDraft(next)
        if (next === '' || /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(next)) onChange(next)
      }}
      onClick={() => show()} onKeyDown={(event) => {
        if (isComposingEvent(event)) return
        if (event.key === 'ArrowDown') { event.preventDefault(); show(true) }
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true) }
        if (event.key === 'Tab' && open) {
          event.preventDefault()
          if (event.shiftKey) { if (inputRef.current) focusAdjacentDateControl(inputRef.current, popoverRef.current, true); close() }
          else popoverRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus({ preventScroll: true })
        }
      }} />
    {!disabled && !readOnly ? <FloatingPopover anchorRef={inputRef} contentRef={popoverRef} id={id} className="date-input-popover month-input-popover"
      label={`${label}月份选择`} role="dialog" placement="bottom-start" width={276} open={open} onClose={() => close()} onKeyDown={keyDown}>
      <div className="date-input-popover__header">
        <button type="button" aria-label="上一年" disabled={year <= 1} onClick={() => setYear((current) => current - 1)}><ChevronLeft size={14} aria-hidden="true" /></button>
        <strong>{year} 年</strong>
        <button type="button" aria-label="下一年" disabled={year >= 9999} onClick={() => setYear((current) => current + 1)}><ChevronRight size={14} aria-hidden="true" /></button>
      </div>
      <div className="date-input-calendar month-input-calendar" role="group" aria-label={`${year} 年`}>
        {Array.from({ length: 12 }, (_, month) => {
          const iso = `${String(year).padStart(4, '0')}-${padDatePart(month + 1)}`
          return <button type="button" key={month} data-month={month} aria-label={`选择 ${iso}`} aria-pressed={value === iso}
            className={`date-input-day${value === iso ? ' date-input-day--selected' : ''}`} tabIndex={month === focusMonth ? 0 : -1}
            onFocus={() => setFocusMonth(month)} onClick={() => { onChange(iso); close(true) }}>{month + 1} 月</button>
        })}
      </div>
    </FloatingPopover> : null}
  </>
}

export function Field({
  label,
  description,
  error,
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
  enterKeyHint,
}: {
  label: string
  description?: ReactNode
  error?: ReactNode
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
  enterKeyHint?: EnterKeyHintValue
}) {
  const messageId = useId()
  const describedBy = [description ? `${messageId}-description` : '', error ? `${messageId}-error` : ''].filter(Boolean).join(' ') || undefined
  const isRequiredHighlight = Boolean(error) || highlight === true || highlight === 'required'
  const resolvedInputMode = inputMode ?? resolveDefaultInputMode(type)
  return (
    <FieldFrame label={label} highlight={highlight} description={description} error={error} messageId={messageId}>
      {type === 'date' ? (
        <DateInput
          ariaLabel={label}
          ariaInvalid={isRequiredHighlight} ariaDescribedBy={describedBy} id={id} name={name}
          disabled={disabled}
          placeholder={placeholder}
          readOnly={readOnly}
          required={required}
          value={value}
          onChange={onChange}
        />
      ) : type === 'month' ? (
        <MonthInput ariaLabel={label} ariaInvalid={isRequiredHighlight} ariaDescribedBy={describedBy} id={id} name={name} disabled={disabled} placeholder={placeholder} readOnly={readOnly} required={required} value={value} onChange={onChange} />
      ) : (
        <input
          aria-labelledby={`${messageId}-label`} aria-invalid={isRequiredHighlight || undefined} aria-describedby={describedBy}
          autoComplete={autoComplete}
          disabled={disabled}
          enterKeyHint={enterKeyHint}
          id={id}
          inputMode={resolvedInputMode}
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
  ariaLabel,
  error,
  description,
  label,
  value,
  onChange,
  options,
  required = false,
  disabled = false,
  emptyLabel = '请选择',
  showEmptyOption,
  fieldClassName,
  highlight = false,
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: {
  error?: ReactNode
  description?: ReactNode
  ariaLabel?: string
  label: string
  value: string
  onChange: (value: string) => void
  options: ChoiceSelectOption[]
  required?: boolean
  disabled?: boolean
  showEmptyOption?: boolean
  emptyLabel?: string
  fieldClassName?: string
  highlight?: boolean | FieldHighlight
  sortOptions?: boolean
  wrapOptionLabels?: boolean
  createAction?: ChoiceSelectCreateAction
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  const resolvedFieldClassName = [
    fieldClassName,
    isRequiredHighlight ? 'field--missing' : '',
    highlight === 'optional' ? 'field--optional' : '',
  ].filter(Boolean).join(' ')
  const trimmedEmptyLabel = emptyLabel.trim()
  const isPlaceholderPrompt = trimmedEmptyLabel === '请选择' || trimmedEmptyLabel.startsWith('请选择')
  const effectiveShowEmptyOption = showEmptyOption ?? !isPlaceholderPrompt
  return (
    <ChoiceSelectField
      ariaLabel={ariaLabel}
      error={error}
      description={description}
      label={label}
      selectedValues={value ? [value] : []}
      onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
      options={showEmptyOption === false ? options.filter(option => Boolean(option.value)) : options}
      allLabel={emptyLabel}
      showEmptyOption={effectiveShowEmptyOption}
      disabled={disabled}
      fieldClassName={resolvedFieldClassName}
      invalid={isRequiredHighlight}
      required={required}
      sortOptions={sortOptions}
      wrapOptionLabels={wrapOptionLabels}
      createAction={createAction}
    />
  )
}

/** The textarea itself owns editing, selection and scroll offsets. */
export const TextAreaControl = forwardRef<HTMLTextAreaElement, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'children'> & { rootClassName?: string }>(function TextAreaControl({ className, rootClassName, ...props }, ref) {
  return <ScrollArea viewportAs="textarea" className={['trada-textarea', rootClassName].filter(Boolean).join(' ')} viewportClassName={className} viewportProps={props} ref={ref} />
})

export function TextAreaField({
  label,
  description,
  error,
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
  description?: ReactNode
  error?: ReactNode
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
  const messageId = useId()
  const describedBy = [description ? `${messageId}-description` : '', error ? `${messageId}-error` : ''].filter(Boolean).join(' ') || undefined
  const isRequiredHighlight = Boolean(error) || highlight === true || highlight === 'required'
  return (
    <FieldFrame label={label} highlight={highlight} description={description} error={error} messageId={messageId}>
      <TextAreaControl
        aria-labelledby={label !== undefined ? `${messageId}-label` : undefined} aria-invalid={isRequiredHighlight || undefined} aria-describedby={describedBy}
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

export function FileInput({
  label,
  error,
  file,
  files,
  placeholder,
  onFileSelect,
  onFilesSelect,
  onReject,
  accept,
  buttonLabel,
  instruction = '选择、拖拽或粘贴文件',
  description,
  formats,
  multiple = false,
  disabled = false,
  variant = 'default',
  className,
}: {
  label: ReactNode
  error?: string
  file?: File | null
  files?: File[]
  placeholder: string
  onFileSelect?: (file: File | null) => void
  onFilesSelect?: (files: File[]) => void
  onReject?: (message: string) => void
  accept?: string
  buttonLabel?: string
  instruction?: string
  description?: ReactNode
  formats?: readonly string[]
  multiple?: boolean
  disabled?: boolean
  variant?: 'default' | 'compact'
  className?: string
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const statusId = useId()
  const descriptionId = useId()
  const formatsId = useId()
  const [dragging, setDragging] = useState(false)
  const [localError, setLocalError] = useState('')
  const visibleError = localError || error
  const selectedFiles = files ?? (file ? [file] : [])
  const selectedText = selectedFiles.length > 1
    ? `已选择 ${selectedFiles.length} 个文件`
    : selectedFiles[0]?.name ?? ''
  const visibleFormats = (formats ?? []).filter(Boolean)
  const actionText = buttonLabel ?? instruction

  function namePastedFile(candidate: File) {
    if (candidate.name) return candidate
    const rawSubtype = candidate.type.split('/')[1] ?? ''
    const extension = rawSubtype.replace('jpeg', 'jpg').replace('+xml', '') || 'bin'
    const noun = candidate.type.startsWith('image/') ? '图片' : '文件'
    return new File([candidate], `粘贴的${noun}.${extension}`, { type: candidate.type })
  }

  const acceptFile = useCallback((candidate: File) => {
    if (!accept) return true

    return accept.split(',').some((rawRule) => {
      const rule = rawRule.trim().toLowerCase()
      const fileType = candidate.type.toLowerCase()
      const fileName = candidate.name.toLowerCase()

      if (!rule) return false
      if (rule.startsWith('.')) return fileName.endsWith(rule)
      if (rule.endsWith('/*')) return fileType.startsWith(rule.slice(0, -1))
      return fileType === rule
    })
  }, [accept])

  const commitFiles = useCallback((candidates: File[]) => {
    if (disabled || candidates.length === 0) return

    const acceptedFiles = candidates.filter(acceptFile)
    if (acceptedFiles.length === 0) {
      const message = '文件格式不支持。'
      if (onReject) onReject(message)
      else setLocalError(message)
      return
    }

    setLocalError('')
    if (acceptedFiles.length !== candidates.length) {
      const message = '已忽略不支持的文件。'
      if (onReject) onReject(message)
      else setLocalError(message)
    }
    if (multiple) {
      onFilesSelect?.(acceptedFiles)
      if (!onFilesSelect) onFileSelect?.(acceptedFiles[0] ?? null)
      return
    }

    onFileSelect?.(acceptedFiles[0] ?? null)
  }, [acceptFile, disabled, multiple, onFileSelect, onFilesSelect, onReject])

  useEffect(() => {
    if (selectedFiles.length === 0 && inputRef.current) inputRef.current.value = ''
  }, [selectedFiles.length])

  function handlePaste(event: ReactClipboardEvent<HTMLDivElement>) {
    if (disabled) return
    const pastedFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file')
      .flatMap((item) => item.getAsFile() ?? [])
      .map(namePastedFile)
    if (pastedFiles.length === 0) {
      const message = '剪贴板中没有文件。'
      if (onReject) onReject(message)
      else setLocalError(message)
      return
    }

    event.preventDefault()
    commitFiles(pastedFiles)
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    commitFiles(Array.from(event.dataTransfer.files))
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (disabled || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    inputRef.current?.click()
  }

  const isCompact = variant === 'compact'
  return (
    <div className={fieldStateClassName(false, ['file-input-field', isCompact ? 'file-input-field--compact' : '', className].filter(Boolean).join(' '), Boolean(visibleError))}>
      {isCompact ? null : <span>{label}</span>}
      <div
        aria-disabled={disabled || undefined}
        aria-invalid={Boolean(visibleError) || undefined}
        aria-describedby={[visibleError ? `${statusId}-error` : '', !isCompact && description ? descriptionId : '', !isCompact && visibleFormats.length ? formatsId : '', statusId].filter(Boolean).join(' ')}
        aria-label={`${typeof label === 'string' ? label : '文件'}上传区`}
        className={[
          'file-input-control',
          isCompact ? 'file-input-control--compact' : '',
          disabled ? 'file-input-control--disabled' : '',
          dragging ? 'file-input-control--dragging' : '',
        ].filter(Boolean).join(' ')}
        role="button"
        tabIndex={disabled ? -1 : 0}
        title={selectedText || placeholder}
        onClick={() => {
          if (!disabled) inputRef.current?.click()
        }}
        onDragEnter={(event) => {
          event.preventDefault()
          if (!disabled) setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
      >
        <span className="file-input-button">
          <Upload size={14} aria-hidden="true" />
          <span>{isCompact ? (buttonLabel ?? (typeof label === 'string' ? label : instruction)) : actionText}</span>
        </span>
        {selectedText ? <span aria-live="polite" className="file-input-name" id={statusId}>{selectedText}</span> : null}
        {!isCompact && description ? <small className="file-input-description" id={descriptionId}>{description}</small> : null}
        {!isCompact && visibleFormats.length ? <span className="file-input-formats" id={formatsId}><small>支持格式</small><span>{visibleFormats.map((format) => <b className="file-input-format" key={format}>{format}</b>)}</span></span> : null}
      </div>
      <input
        aria-label={typeof label === 'string' ? label : undefined}
        aria-hidden="true"
        accept={accept}
        className="sr-only file-input-native"
        disabled={disabled}
        multiple={multiple}
        ref={inputRef}
        tabIndex={-1}
        type="file"
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => {
          commitFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      {!selectedText && !isCompact ? <span className="file-input-hint" id={statusId}>{placeholder}</span> : null}
      {!selectedText && isCompact ? <span className="sr-only" id={statusId}>{placeholder}</span> : null}
      {visibleError ? <span className="field__error" id={`${statusId}-error`} role="alert">{visibleError}</span> : null}
    </div>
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

function formatNumericExternalValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return value === 'NaN' ? '' : value
}

function sanitizeNumericText(raw: string, { integer, allowNegative }: { integer: boolean; allowNegative: boolean }): string {
  const cleaned = raw.replace(/[¥￥$€£,\s，]/g, '')
  let result = ''
  let hasDecimal = false
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (ch >= '0' && ch <= '9') {
      result += ch
    } else if (ch === '-' && allowNegative && result.length === 0) {
      result += '-'
    } else if (ch === '.' && !integer && !hasDecimal) {
      hasDecimal = true
      result += '.'
    }
  }
  return result
}

function parseNumericDraft(draft: string): number | null {
  if (draft === '' || draft === '-' || draft === '.' || draft === '-.') return null
  const parsed = Number(draft)
  return Number.isFinite(parsed) ? parsed : null
}

export interface NumericControlProps {
  value: string | number | null | undefined
  onChange: (value: string) => void
  onValueChange?: (numericValue: number | null, raw: string) => void
  onBlur?: () => void
  integer?: boolean
  allowNegative?: boolean
  min?: number
  max?: number
  step?: number
  showStepper?: boolean
  minLimitLabel?: string
  maxLimitLabel?: string
  prefix?: ReactNode
  suffix?: ReactNode
  align?: 'left' | 'right'
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  id?: string
  name?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaInvalid?: boolean
  ariaDescribedBy?: string
  enterKeyHint?: EnterKeyHintValue
  className?: string
}

function formatSteppedNumeric(value: number, step: number, integer: boolean): string {
  if (integer) return String(Math.round(value))
  const stepText = String(step)
  const decimalIdx = stepText.indexOf('.')
  const precision = decimalIdx >= 0 ? stepText.length - decimalIdx - 1 : 0
  return precision > 0 ? Number(value.toFixed(precision)).toString() : String(value)
}

export function NumericControl({
  value,
  onChange,
  onValueChange,
  onBlur,
  integer = false,
  allowNegative = true,
  min,
  max,
  step = 1,
  showStepper = false,
  minLimitLabel,
  maxLimitLabel,
  prefix,
  suffix,
  align = 'left',
  placeholder,
  disabled = false,
  readOnly = false,
  required = false,
  id,
  name,
  ariaLabel,
  ariaLabelledBy,
  ariaInvalid,
  ariaDescribedBy,
  enterKeyHint = 'done',
  className,
}: NumericControlProps) {
  const externalText = formatNumericExternalValue(value)
  const [draft, setDraft] = useState(externalText)
  const [nudgeDir, setNudgeDir] = useState<'min' | 'max' | null>(null)
  const [limitHint, setLimitHint] = useState('')
  const nudgeTimerRef = useRef<number | null>(null)
  const hintTimerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current)
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current)
  }, [])

  useEffect(() => {
    setDraft((current) => {
      if (current === externalText) return current
      const currentParsed = parseNumericDraft(current)
      const externalParsed = parseNumericDraft(externalText)
      if (typeof value === 'number' && currentParsed !== null && externalParsed !== null && currentParsed === externalParsed) {
        return current
      }
      return externalText
    })
  }, [externalText, value])

  const commit = useCallback((raw: string) => {
    const next = sanitizeNumericText(raw, { integer, allowNegative })
    setDraft(next)
    onChange(next)
    onValueChange?.(parseNumericDraft(next), next)
  }, [allowNegative, integer, onChange, onValueChange])

  const effectiveMin = min !== undefined ? min : (allowNegative ? undefined : 0)
  const currentNumeric = parseNumericDraft(draft)
  const atMin = effectiveMin !== undefined && currentNumeric !== null && currentNumeric <= effectiveMin
  const atMax = max !== undefined && currentNumeric !== null && currentNumeric >= max

  const triggerBoundaryNudge = useCallback((bound: 'min' | 'max') => {
    triggerHaptic('boundary')
    setNudgeDir(null)
    window.requestAnimationFrame(() => setNudgeDir(bound))
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current)
    nudgeTimerRef.current = window.setTimeout(() => {
      nudgeTimerRef.current = null
      setNudgeDir(null)
    }, 300)
    const label = bound === 'min'
      ? (minLimitLabel ?? (effectiveMin !== undefined ? `最低为 ${effectiveMin}` : '已达下限'))
      : (maxLimitLabel ?? (max !== undefined ? `最高为 ${max}` : '已达上限'))
    setLimitHint(label)
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current)
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null
      setLimitHint('')
    }, 1500)
  }, [effectiveMin, max, maxLimitLabel, minLimitLabel])

  const stepBy = useCallback((direction: -1 | 1) => {
    if (disabled || readOnly) return
    const base = currentNumeric ?? (effectiveMin !== undefined ? effectiveMin : 0)
    const rawNext = base + direction * step
    if (effectiveMin !== undefined && rawNext < effectiveMin) {
      if (base <= effectiveMin) {
        triggerBoundaryNudge('min')
        return
      }
      commit(formatSteppedNumeric(effectiveMin, step, integer))
      return
    }
    if (max !== undefined && rawNext > max) {
      if (base >= max) {
        triggerBoundaryNudge('max')
        return
      }
      commit(formatSteppedNumeric(max, step, integer))
      return
    }
    if (!allowNegative && rawNext < 0) {
      triggerBoundaryNudge('min')
      return
    }
    commit(formatSteppedNumeric(rawNext, step, integer))
  }, [allowNegative, commit, currentNumeric, disabled, effectiveMin, integer, max, readOnly, step, triggerBoundaryNudge])

  return (
    <span className="numeric-control-wrap">
      <span
        className={[
          'numeric-control',
          showStepper ? 'numeric-control--stepper' : '',
          align === 'right' ? 'numeric-control--align-right' : '',
          disabled ? 'numeric-control--disabled' : '',
          nudgeDir ? `numeric-control--nudge-${nudgeDir}` : '',
          className,
        ].filter(Boolean).join(' ')}
        data-invalid={ariaInvalid ? 'true' : undefined}
        data-nudge={nudgeDir ?? undefined}
      >
        {showStepper ? (
          <button
            aria-disabled={disabled || readOnly || atMin || undefined}
            aria-label="减少"
            className={['numeric-control__step', nudgeDir === 'min' ? 'numeric-control__step--shake' : ''].filter(Boolean).join(' ')}
            disabled={disabled || readOnly}
            tabIndex={-1}
            type="button"
            onClick={() => stepBy(-1)}
          >
            <Minus aria-hidden="true" size={13} />
          </button>
        ) : null}
        {prefix ? <span aria-hidden="true" className="numeric-control__affix">{prefix}</span> : null}
        <input
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid || undefined}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-valuemax={max}
          aria-valuemin={effectiveMin}
          aria-valuenow={currentNumeric ?? undefined}
          className="numeric-control__input"
          disabled={disabled}
          enterKeyHint={enterKeyHint}
          id={id}
          inputMode={integer ? 'numeric' : 'decimal'}
          name={name}
          placeholder={placeholder}
          readOnly={readOnly}
          required={required}
          type="text"
          value={draft}
          onBlur={onBlur}
          onChange={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (isComposingEvent(event)) return
            if (!showStepper && effectiveMin === undefined && max === undefined) return
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              stepBy(1)
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              stepBy(-1)
            }
          }}
          onPaste={(event) => {
            const text = event.clipboardData?.getData('text')
            if (!text) return
            event.preventDefault()
            const input = event.currentTarget
            const start = input.selectionStart ?? draft.length
            const end = input.selectionEnd ?? draft.length
            commit(`${draft.slice(0, start)}${text}${draft.slice(end)}`)
          }}
          onWheel={(event) => {
            if (document.activeElement === event.currentTarget) {
              event.preventDefault()
            }
          }}
        />
        {suffix ? <span aria-hidden="true" className="numeric-control__affix">{suffix}</span> : null}
        {showStepper ? (
          <button
            aria-disabled={disabled || readOnly || atMax || undefined}
            aria-label="增加"
            className={['numeric-control__step', nudgeDir === 'max' ? 'numeric-control__step--shake' : ''].filter(Boolean).join(' ')}
            disabled={disabled || readOnly}
            tabIndex={-1}
            type="button"
            onClick={() => stepBy(1)}
          >
            <Plus aria-hidden="true" size={13} />
          </button>
        ) : null}
      </span>
      {limitHint ? (
        <span aria-live="polite" className="numeric-control__limit-hint" role="status">
          {limitHint}
        </span>
      ) : null}
    </span>
  )
}

export interface NumericFieldProps extends Omit<NumericControlProps, 'ariaLabel' | 'ariaLabelledBy' | 'ariaInvalid' | 'ariaDescribedBy'> {
  label: string
  description?: ReactNode
  error?: ReactNode
  highlight?: boolean | FieldHighlight
}

export function NumericField({
  label,
  description,
  error,
  highlight = false,
  ...controlProps
}: NumericFieldProps) {
  const messageId = useId()
  const inputId = controlProps.id ?? `${messageId}-input`
  const describedBy = [description ? `${messageId}-description` : '', error ? `${messageId}-error` : ''].filter(Boolean).join(' ') || undefined
  const isRequiredHighlight = Boolean(error) || highlight === true || highlight === 'required'
  return (
    <FieldFrame label={label} highlight={highlight} description={description} error={error} messageId={messageId} htmlFor={inputId}>
      <NumericControl
        {...controlProps}
        ariaDescribedBy={describedBy}
        ariaInvalid={isRequiredHighlight}
        ariaLabelledBy={`${messageId}-label`}
        id={inputId}
      />
    </FieldFrame>
  )
}

const INVALID_FOCUSABLE_SELECTOR = [
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'button:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function focusFirstInvalidField(container?: ParentNode | null): HTMLElement | null {
  const root: ParentNode | null = container ?? (typeof document !== 'undefined' ? document : null)
  if (!root) return null
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('[aria-invalid="true"], .field--invalid'))
  for (const node of candidates) {
    const target = node.matches(INVALID_FOCUSABLE_SELECTOR)
      ? node
      : node.querySelector<HTMLElement>(INVALID_FOCUSABLE_SELECTOR)
    if (!target || target.hidden || target.closest('[hidden], [inert]')) continue
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
    target.focus({ preventScroll: true })
    return target
  }
  return null
}
