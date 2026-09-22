import { useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type FormHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Search, Upload } from 'lucide-react'
import { ChoiceSelectField, type ChoiceSelectCreateAction, type ChoiceSelectOption } from './choiceSelect'
import { FloatingPopover } from './floating'

export { CheckboxField } from './checkbox'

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

/**
 * A compact, controlled native search input for operational filtering.
 *
 * The component owns only the accessible input anatomy and shared interaction
 * states. Apps retain their filtering/query semantics and may add a layout
 * class when a toolbar needs a different width.
 */
export function SearchField({
  ariaLabel,
  value,
  onValueChange,
  disabled = false,
  placeholder,
  className,
  size = 'default',
}: {
  ariaLabel: string
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  className?: string
  size?: 'default' | 'compact'
}) {
  return (
    <label className={[
      'trada-search-field',
      size === 'compact' ? 'trada-search-field--compact' : '',
      disabled ? 'trada-search-field--disabled' : '',
      className,
    ].filter(Boolean).join(' ')}>
      <Search aria-hidden="true" size={size === 'compact' ? 14 : 16} />
      <span className="sr-only">{ariaLabel}</span>
      <input
        aria-label={ariaLabel}
        className="trada-search-field__input"
        disabled={disabled}
        placeholder={placeholder}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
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

type CalendarCell = {
  day: number
  iso: string
  outside: boolean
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

function padDatePart(value: number) {
  return String(value).padStart(2, '0')
}

function isoDate(date: Date) {
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`
}

function parseDateValue(value: string) {
  const normalized = normalizeDateInputValue(value)
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null
  return date
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function addMonthsClamped(date: Date, offset: number) {
  const targetMonth = new Date(date.getFullYear(), date.getMonth() + offset, 1)
  const lastTargetDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate()
  return new Date(
    targetMonth.getFullYear(),
    targetMonth.getMonth(),
    Math.min(date.getDate(), lastTargetDay),
  )
}

function calendarCells(month: Date): CalendarCell[] {
  const firstDay = startOfMonth(month)
  const mondayOffset = (firstDay.getDay() + 6) % 7
  const start = new Date(firstDay.getFullYear(), firstDay.getMonth(), 1 - mondayOffset)

  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    return {
      day: date.getDate(),
      iso: isoDate(date),
      outside: date.getMonth() !== firstDay.getMonth(),
    }
  })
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
        <div onPointerDownCapture={() => { popoverPointerInteractionRef.current = true }}>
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
        aria-invalid={ariaInvalid || undefined}
        autoFocus={autoFocus}
        className={['date-input__field', className].filter(Boolean).join(' ')}
        disabled={disabled}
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
export function MonthInput({ value, onChange, required = false, placeholder = 'YYYY-MM', disabled = false, readOnly = false, ariaLabel, ariaInvalid }: {
  value: string
  onChange: (value: string) => void
  required?: boolean
  placeholder?: string
  disabled?: boolean
  readOnly?: boolean
  ariaLabel?: string
  ariaInvalid?: boolean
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
    <input aria-controls={open ? id : undefined} aria-expanded={open} aria-haspopup="dialog" aria-label={ariaLabel} aria-invalid={ariaInvalid || undefined}
      className="date-input__field" disabled={disabled} inputMode="numeric" pattern="[0-9]{4}-(0[1-9]|1[0-2])" placeholder={placeholder} readOnly={readOnly}
      ref={inputRef} required={required} type="text" value={draft} onBlur={() => setDraft(value)} onChange={(event) => {
        const next = event.target.value.replace('/', '-')
        setDraft(next)
        if (next === '' || /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(next)) onChange(next)
      }}
      onClick={() => show()} onKeyDown={(event) => {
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
          ariaLabel={label}
          ariaInvalid={isRequiredHighlight}
          disabled={disabled}
          placeholder={placeholder}
          readOnly={readOnly}
          required={required}
          value={value}
          onChange={onChange}
        />
      ) : type === 'month' ? (
        <MonthInput ariaLabel={label} ariaInvalid={isRequiredHighlight} disabled={disabled} placeholder={placeholder} readOnly={readOnly} required={required} value={value} onChange={onChange} />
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
  ariaLabel,
  label,
  value,
  onChange,
  options,
  required = false,
  disabled = false,
  emptyLabel = '请选择',
  fieldClassName,
  highlight = false,
  sortOptions = true,
  wrapOptionLabels = false,
  createAction,
}: {
  ariaLabel?: string
  label: string
  value: string
  onChange: (value: string) => void
  options: ChoiceSelectOption[]
  required?: boolean
  disabled?: boolean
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
  return (
    <ChoiceSelectField
      ariaLabel={ariaLabel}
      label={label}
      selectedValues={value ? [value] : []}
      onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
      options={options}
      allLabel={emptyLabel}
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

export function FileInput({
  label,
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
  className,
}: {
  label: ReactNode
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
  className?: string
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const statusId = useId()
  const descriptionId = useId()
  const formatsId = useId()
  const [dragging, setDragging] = useState(false)
  const [localError, setLocalError] = useState('')
  const selectedFiles = files ?? (file ? [file] : [])
  const selectedText = selectedFiles.length > 1
    ? `已选择 ${selectedFiles.length} 个文件`
    : selectedFiles[0]?.name ?? ''
  const visibleFormats = selectedText ? [] : (formats ?? []).filter(Boolean)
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

  return (
    <div className={fieldStateClassName(false, ['file-input-field', className].filter(Boolean).join(' '))}>
      <span>{label}</span>
      <div
        aria-disabled={disabled || undefined}
        aria-describedby={[description ? descriptionId : '', visibleFormats.length ? formatsId : '', statusId].filter(Boolean).join(' ')}
        aria-label={`${typeof label === 'string' ? label : '文件'}上传区`}
        className={[
          'file-input-control',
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
          {actionText}
        </span>
        {description ? <small className="file-input-description" id={descriptionId}>{description}</small> : null}
        {visibleFormats.length ? <span className="file-input-formats" id={formatsId}><small>支持格式</small><span>{visibleFormats.map((format) => <b className="file-input-format" key={format}>{format}</b>)}</span></span> : null}
        {selectedText ? <span aria-live="polite" className="file-input-name" id={statusId}>{selectedText}</span> : null}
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
      {!selectedText ? <span className="file-input-hint" id={statusId}>{placeholder}</span> : null}
      {localError ? <span className="field-error" role="alert">{localError}</span> : null}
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
