import { Children, Fragment, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Copy, LoaderCircle, Pencil } from 'lucide-react'
import { FloatingPopover } from './floating'
import { triggerHaptic } from './haptics'
import { isComposingEvent } from './ime'

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'danger-subtle' | 'black'

function clampProgress(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined
  return Math.max(0, Math.min(100, Math.round(value)))
}

const PROGRESS_RING_RADIUS = 5.2
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS

export function Button({
  variant = 'secondary',
  icon,
  children,
  className,
  type = 'button',
  loading,
  loadingLabel,
  progress,
  done,
  doneLabel,
  disabled,
  onClick,
  onKeyDown,
  ...rest
}: NativeButtonProps & {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
  loading?: boolean
  loadingLabel?: string
  progress?: number
  done?: boolean
  doneLabel?: string
}) {
  const clampedProgress = clampProgress(progress)
  const hasProgress = clampedProgress !== undefined
  const isBusy = Boolean(loading || hasProgress)
  const isDone = Boolean(done && !isBusy)
  const hasFeedback = loading !== undefined || progress !== undefined || done !== undefined
  const dashOffset = hasProgress
    ? PROGRESS_RING_CIRCUMFERENCE * (1 - clampedProgress / 100)
    : PROGRESS_RING_CIRCUMFERENCE

  return (
    <button
      {...rest}
      className={[
        `${variant}-button`,
        hasFeedback ? 'trada-button-feedback' : '',
        isBusy ? 'trada-button--loading' : '',
        hasProgress ? 'trada-button--progress' : '',
        isDone ? 'trada-button--done' : '',
        className,
      ].filter(Boolean).join(' ')}
      data-done={isDone ? 'true' : undefined}
      data-progress={hasProgress ? String(clampedProgress) : undefined}
      type={type}
      disabled={isBusy ? undefined : disabled}
      aria-busy={isBusy || rest['aria-busy'] || undefined}
      aria-disabled={isBusy || disabled || rest['aria-disabled'] || undefined}
      onClick={(event) => {
        if (isBusy) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onClick?.(event)
      }}
      onKeyDown={(event) => {
        if (isBusy && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onKeyDown?.(event)
      }}
    >
      {!hasFeedback ? <>{icon}{children}</> : <>
        <span aria-hidden={isBusy || isDone || undefined} className="trada-button__content">{icon}{children}</span>
        <span aria-hidden={!isBusy || undefined} className="trada-button__progress">
          {hasProgress ? (
            <svg
              aria-hidden="true"
              className="trada-button__ring"
              height="14"
              viewBox="0 0 14 14"
              width="14"
            >
              <circle className="trada-button__ring-track" cx="7" cy="7" r={PROGRESS_RING_RADIUS} />
              <circle
                className="trada-button__ring-fill"
                cx="7"
                cy="7"
                r={PROGRESS_RING_RADIUS}
                strokeDasharray={PROGRESS_RING_CIRCUMFERENCE.toFixed(2)}
                strokeDashoffset={dashOffset.toFixed(2)}
              />
            </svg>
          ) : (
            <LoaderCircle aria-hidden="true" className="trada-button__spinner" size={14} />
          )}
          {loadingLabel ?? children}
        </span>
        {done !== undefined ? (
          <span aria-hidden={!isDone || undefined} className="trada-button__done">
            <svg
              aria-hidden="true"
              className="trada-button__check"
              fill="none"
              height="14"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2.2"
              viewBox="0 0 24 24"
              width="14"
            >
              <path d="M4 12.5l5 5L20 6" />
            </svg>
            {doneLabel ?? children}
          </span>
        ) : null}
      </>}
    </button>
  )
}

export function ButtonLink({
  variant = 'secondary',
  icon,
  children,
  className,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <a className={[`${variant}-button`, className].filter(Boolean).join(' ')} {...rest}>
      {icon}
      {children}
    </a>
  )
}

export function IconButton({
  label,
  icon,
  light = true,
  danger = false,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  label: string
  icon: ReactNode
  light?: boolean
  danger?: boolean
}) {
  return (
    <button
      aria-label={label}
      className={['icon-button', light ? 'icon-button--light' : '', danger ? 'icon-button--danger' : '', className].filter(Boolean).join(' ')}
      title={label}
      type={type}
      {...rest}
    >
      {icon}
    </button>
  )
}

export function TextAction({
  danger = false,
  muted = false,
  icon,
  children,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  danger?: boolean
  muted?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <button
      className={['text-action', danger ? 'text-action--danger' : '', muted ? 'text-action--muted' : '', className].filter(Boolean).join(' ')}
      type={type}
      {...rest}
    >
      {icon}
      {children}
    </button>
  )
}

export function TextActionLink({
  danger = false,
  muted = false,
  icon,
  children,
  className,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  danger?: boolean
  muted?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <a className={['text-action', danger ? 'text-action--danger' : '', muted ? 'text-action--muted' : '', className].filter(Boolean).join(' ')} {...rest}>
      {icon}
      {children}
    </a>
  )
}

export interface SegmentedControlOption<T extends string = string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  description?: string
  disabled?: boolean
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  mode = 'tablist',
  className,
  disabled = false,
}: {
  options: readonly SegmentedControlOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel?: string
  mode?: 'tablist' | 'group'
  className?: string
  disabled?: boolean
}) {
  const tooltipPrefix = useId()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const activeTooltipAnchorRef = useRef<HTMLButtonElement | null>(null)
  const hasMeasuredRef = useRef(false)
  const [gliderReady, setGliderReady] = useState(false)
  const [hoveredTooltipIndex, setHoveredTooltipIndex] = useState<number | null>(null)
  const enabledIndexes = options
    .map((option, index) => (!disabled && !option.disabled ? index : -1))
    .filter((index) => index >= 0)
  const activeIndex = options.findIndex((option) => option.value === value && !disabled && !option.disabled)
  const selectedIndex = options.findIndex((option) => option.value === value)
  const tabStopIndex = activeIndex >= 0 ? activeIndex : (enabledIndexes[0] ?? -1)
  const activeTooltipOption = hoveredTooltipIndex !== null ? options[hoveredTooltipIndex] : undefined
  const activeTooltipId = activeTooltipOption?.description
    ? `${tooltipPrefix}-desc-${hoveredTooltipIndex}`
    : undefined

  const updateScrollEdges = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth)
    const canScrollX = maxScroll > 1
    container.dataset.canScrollX = canScrollX ? 'true' : 'false'
    container.dataset.scrolledX = canScrollX && container.scrollLeft > 1 ? 'true' : 'false'
    container.dataset.scrolledXEnd = canScrollX && container.scrollLeft < maxScroll - 1 ? 'true' : 'false'
  }, [])

  useLayoutEffect(() => {
    const container = containerRef.current
    const pill = pillRef.current
    if (!container || !pill) return

    const syncPill = () => {
      const target = selectedIndex >= 0 ? buttonRefs.current[selectedIndex] : null
      if (target && target.offsetWidth > 0) {
        if (!hasMeasuredRef.current) {
          pill.dataset.instant = 'true'
        }
        pill.style.width = `${target.offsetWidth}px`
        pill.style.transform = `translate3d(${target.offsetLeft}px, 0, 0)`
        if (!hasMeasuredRef.current) {
          hasMeasuredRef.current = true
          setGliderReady(true)
          window.requestAnimationFrame(() => {
            if (pillRef.current) delete pillRef.current.dataset.instant
          })
        }
        if (container.scrollWidth > container.clientWidth + 1) {
          const left = target.offsetLeft
          const right = left + target.offsetWidth
          if (left < container.scrollLeft) container.scrollLeft = Math.max(0, left - 8)
          else if (right > container.scrollLeft + container.clientWidth) {
            container.scrollLeft = right - container.clientWidth + 8
          }
        }
      }
      updateScrollEdges()
    }

    syncPill()
    container.addEventListener('scroll', updateScrollEdges, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncPill)
    observer?.observe(container)
    return () => {
      container.removeEventListener('scroll', updateScrollEdges)
      observer?.disconnect()
    }
  }, [selectedIndex, options.length, updateScrollEdges])

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    if (enabledIndexes.length === 0) return
    const enabledPosition = enabledIndexes.indexOf(currentIndex)
    let nextIndex: number | undefined
    if (event.key === 'ArrowRight') {
      nextIndex = enabledIndexes[(enabledPosition + 1) % enabledIndexes.length]
    } else if (event.key === 'ArrowLeft') {
      nextIndex = enabledIndexes[(enabledPosition <= 0 ? enabledIndexes.length : enabledPosition) - 1]
    } else if (event.key === 'Home') {
      nextIndex = enabledIndexes[0]
    } else if (event.key === 'End') {
      nextIndex = enabledIndexes[enabledIndexes.length - 1]
    }
    if (nextIndex === undefined) return
    event.preventDefault()
    const nextOption = options[nextIndex]
    if (!nextOption) return
    buttonRefs.current[nextIndex]?.focus({ preventScroll: true })
    if (nextOption.value !== value) {
      onChange(nextOption.value)
    }
  }

  return (
    <div
      aria-label={ariaLabel}
      className={['trada-segmented-control', gliderReady ? 'trada-segmented-control--gliding' : '', className].filter(Boolean).join(' ')}
      ref={containerRef}
      role={mode === 'tablist' ? 'tablist' : 'group'}
    >
      <span aria-hidden="true" className="trada-segmented-control__pill" ref={pillRef} />
      {options.map((option, index) => {
        const isActive = option.value === value
        const isDisabled = disabled || Boolean(option.disabled)
        const hasDescription = Boolean(option.description)
        const openTooltip = (node: HTMLButtonElement | null) => {
          if (!hasDescription) return
          activeTooltipAnchorRef.current = node
          setHoveredTooltipIndex(index)
        }
        const closeTooltip = () => {
          setHoveredTooltipIndex((current) => (current === index ? null : current))
        }
        return (
          <button
            key={option.value}
            ref={(node) => { buttonRefs.current[index] = node }}
            aria-describedby={hasDescription && hoveredTooltipIndex === index ? activeTooltipId : undefined}
            aria-pressed={mode === 'group' ? isActive : undefined}
            aria-selected={mode === 'tablist' ? isActive : undefined}
            className={['trada-segmented-control__item', isActive ? 'trada-segmented-control__item--active' : ''].filter(Boolean).join(' ')}
            disabled={isDisabled}
            role={mode === 'tablist' ? 'tab' : undefined}
            tabIndex={index === tabStopIndex ? 0 : -1}
            type="button"
            onBlur={hasDescription ? closeTooltip : undefined}
            onClick={() => {
              if (!isDisabled && option.value !== value) onChange(option.value)
            }}
            onFocus={hasDescription ? (event) => openTooltip(event.currentTarget) : undefined}
            onKeyDown={(event) => handleKeyDown(event, index)}
            onMouseEnter={hasDescription ? (event) => openTooltip(event.currentTarget) : undefined}
            onMouseLeave={hasDescription ? closeTooltip : undefined}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        )
      })}
      {activeTooltipOption?.description ? (
        <FloatingPopover
          anchorRef={activeTooltipAnchorRef}
          className="trada-segmented-control__tooltip"
          id={activeTooltipId}
          label={typeof activeTooltipOption.label === 'string' ? `${activeTooltipOption.label}说明` : '选项说明'}
          open={hoveredTooltipIndex !== null}
          placement="bottom"
          role="tooltip"
          width={240}
          onClose={() => setHoveredTooltipIndex(null)}
        >
          <span className="trada-segmented-control__tooltip-text">{activeTooltipOption.description}</span>
        </FloatingPopover>
      ) : null}
    </div>
  )
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fallback below when clipboard API is denied or unavailable.
    }
  }
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  let copied = false
  try {
    copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
  } finally {
    textarea.remove()
  }
  return copied
}

export function CopyButton({
  value,
  getValue,
  label = '复制',
  copiedLabel = '已复制',
  iconOnly = false,
  variant = 'secondary',
  timeoutMs = 1500,
  onCopied,
  onCopyError,
  className,
  disabled = false,
  ...rest
}: Omit<NativeButtonProps, 'value' | 'onClick'> & {
  value?: string
  getValue?: () => string | null | undefined | Promise<string | null | undefined>
  label?: string
  copiedLabel?: string
  iconOnly?: boolean
  variant?: ButtonVariant
  timeoutMs?: number
  onCopied?: () => void
  onCopyError?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function handleCopy() {
    if (disabled) return
    const resolved = getValue ? await getValue() : value
    if (resolved === null || resolved === undefined || resolved === '') {
      onCopyError?.()
      return
    }
    const ok = await copyTextToClipboard(resolved)
    if (!ok) {
      onCopyError?.()
      return
    }
    triggerHaptic('confirm')
    setCopied(true)
    onCopied?.()
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setCopied(false)
    }, timeoutMs)
  }

  return (
    <>
      <button
        {...rest}
        aria-label={iconOnly ? (copied ? copiedLabel : label) : rest['aria-label']}
        className={[
          iconOnly ? 'icon-button icon-button--light trada-copy-button--icon' : `${variant}-button`,
          'trada-copy-button',
          copied ? 'trada-copy-button--copied' : '',
          className,
        ].filter(Boolean).join(' ')}
        data-copied={copied || undefined}
        disabled={disabled}
        title={iconOnly ? (copied ? copiedLabel : label) : rest.title}
        type="button"
        onClick={() => { void handleCopy() }}
      >
        <span aria-hidden={copied || undefined} className="trada-copy-button__layer trada-copy-button__layer--idle">
          <span className="trada-copy-button__icon-slot">
            <Copy aria-hidden="true" className="trada-copy-button__glyph" size={14} />
          </span>
          {iconOnly ? null : (
            <span className="trada-copy-button__label-viewport">
              <span className="trada-copy-button__label-text">{label}</span>
            </span>
          )}
        </span>
        <span aria-hidden={!copied || undefined} className="trada-copy-button__layer trada-copy-button__layer--copied">
          <span className="trada-copy-button__icon-slot">
            <svg
              aria-hidden="true"
              className="trada-copy-button__check"
              fill="none"
              height="14"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2.2"
              viewBox="0 0 24 24"
              width="14"
            >
              <path d="M4 12.5l5 5L20 6" />
            </svg>
          </span>
          {iconOnly ? null : (
            <span className="trada-copy-button__label-viewport">
              <span className="trada-copy-button__label-text">{copiedLabel}</span>
            </span>
          )}
        </span>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {copied ? copiedLabel : ''}
      </span>
    </>
  )
}

export interface HoldConfirmButtonProps extends Omit<NativeButtonProps, 'onClick'> {
  variant?: ButtonVariant
  icon?: ReactNode
  children: ReactNode
  holdingLabel?: ReactNode
  confirmedLabel?: ReactNode
  shortPressHint?: string
  holdDurationMs?: number
  loading?: boolean
  onConfirm: () => void | Promise<void>
}

const DEFAULT_HOLD_DURATION_MS = 900
const SHORT_PRESS_THRESHOLD_MS = 240
const HOLD_HINT_RESET_MS = 1400
const HOLD_CONFIRMED_RESET_MS = 900

type HoldPhase = 'idle' | 'holding' | 'tense' | 'confirmed' | 'hint'

/** Press-and-hold destructive confirmation button preserving exact control-height geometry. */
export function HoldConfirmButton({
  variant = 'danger-subtle',
  icon,
  children,
  holdingLabel,
  confirmedLabel = '已确认',
  shortPressHint = '按住以确认',
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  loading = false,
  disabled = false,
  className,
  style,
  type = 'button',
  onConfirm,
  onKeyDown,
  onKeyUp,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onBlur,
  ...rest
}: HoldConfirmButtonProps) {
  const effectiveDurationMs = Number.isFinite(holdDurationMs) ? Math.max(250, Math.round(holdDurationMs)) : DEFAULT_HOLD_DURATION_MS
  const [phase, setPhase] = useState<HoldPhase>('idle')
  const [liveMessage, setLiveMessage] = useState('')
  const holdStartRef = useRef<number | null>(null)
  const activePointerIdRef = useRef<number | null>(null)
  const activeKeyRef = useRef<string | null>(null)
  const tenseTimerRef = useRef<number | null>(null)
  const finishTimerRef = useRef<number | null>(null)
  const resetTimerRef = useRef<number | null>(null)
  const interactive = !disabled && !loading

  const clearHoldTimers = useCallback(() => {
    if (tenseTimerRef.current !== null) {
      window.clearTimeout(tenseTimerRef.current)
      tenseTimerRef.current = null
    }
    if (finishTimerRef.current !== null) {
      window.clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
    }
  }, [])

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  useEffect(() => () => {
    clearHoldTimers()
    clearResetTimer()
  }, [clearHoldTimers, clearResetTimer])

  const cancelHold = useCallback((showShortPressHint: boolean) => {
    const startedAt = holdStartRef.current
    if (startedAt === null) return
    const elapsed = Date.now() - startedAt
    holdStartRef.current = null
    activePointerIdRef.current = null
    activeKeyRef.current = null
    clearHoldTimers()

    if (showShortPressHint && elapsed < SHORT_PRESS_THRESHOLD_MS) {
      setPhase('hint')
      setLiveMessage(shortPressHint)
      clearResetTimer()
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null
        setPhase((current) => (current === 'hint' ? 'idle' : current))
        setLiveMessage('')
      }, HOLD_HINT_RESET_MS)
      return
    }
    setPhase('idle')
  }, [clearHoldTimers, clearResetTimer, shortPressHint])

  const beginHold = useCallback(() => {
    if (!interactive || holdStartRef.current !== null) return
    clearResetTimer()
    clearHoldTimers()
    holdStartRef.current = Date.now()
    setPhase('holding')
    setLiveMessage('')

    const tenseDelayMs = Math.min(effectiveDurationMs - 80, Math.max(200, Math.round(effectiveDurationMs * 0.55)))
    if (tenseDelayMs > 0 && tenseDelayMs < effectiveDurationMs) {
      tenseTimerRef.current = window.setTimeout(() => {
        tenseTimerRef.current = null
        setPhase((current) => (current === 'holding' ? 'tense' : current))
      }, tenseDelayMs)
    }

    finishTimerRef.current = window.setTimeout(() => {
      finishTimerRef.current = null
      clearHoldTimers()
      holdStartRef.current = null
      activePointerIdRef.current = null
      activeKeyRef.current = null
      triggerHaptic('confirm')
      setPhase('confirmed')
      setLiveMessage(typeof confirmedLabel === 'string' ? confirmedLabel : '已确认')
      void onConfirm()
      clearResetTimer()
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null
        setPhase((current) => (current === 'confirmed' ? 'idle' : current))
        setLiveMessage('')
      }, HOLD_CONFIRMED_RESET_MS)
    }, effectiveDurationMs)
  }, [clearHoldTimers, clearResetTimer, confirmedLabel, effectiveDurationMs, interactive, onConfirm])

  useEffect(() => {
    if (!interactive && holdStartRef.current !== null) {
      cancelHold(false)
    }
  }, [cancelHold, interactive])

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(event)
    if (event.defaultPrevented || !interactive) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    activePointerIdRef.current = event.pointerId
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Ignore capture failures in synthetic environments.
      }
    }
    beginHold()
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerUp?.(event)
    if (activePointerIdRef.current !== null && event.pointerId === activePointerIdRef.current) {
      cancelHold(true)
    }
  }

  const handlePointerLeave = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerLeave?.(event)
    if (activePointerIdRef.current !== null && event.pointerType === 'mouse') {
      cancelHold(false)
    }
  }

  const handlePointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerCancel?.(event)
    if (activePointerIdRef.current !== null) {
      cancelHold(false)
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented || !interactive) return
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    if (event.repeat) return
    activeKeyRef.current = event.key
    beginHold()
  }

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    onKeyUp?.(event)
    if (activeKeyRef.current === event.key) {
      event.preventDefault()
      cancelHold(true)
    }
  }

  const isHolding = phase === 'holding' || phase === 'tense'
  const isConfirmed = phase === 'confirmed'
  const isHint = phase === 'hint'
  const buttonStyle = {
    ...style,
    '--trada-hold-duration': `${effectiveDurationMs}ms`,
  } as CSSProperties

  return (
    <>
      <button
        {...rest}
        aria-busy={loading || rest['aria-busy'] || undefined}
        aria-disabled={loading || disabled || rest['aria-disabled'] || undefined}
        className={[
          `${variant}-button`,
          'trada-hold-button',
          isHolding ? 'trada-hold-button--holding' : '',
          phase === 'tense' ? 'trada-hold-button--tense' : '',
          isConfirmed ? 'trada-hold-button--confirmed' : '',
          isHint ? 'trada-hold-button--hint' : '',
          className,
        ].filter(Boolean).join(' ')}
        data-hold-duration={String(effectiveDurationMs)}
        data-hold-state={phase}
        disabled={loading ? undefined : disabled}
        style={buttonStyle}
        type={type}
        onBlur={(event) => {
          onBlur?.(event)
          cancelHold(false)
        }}
        onClick={(event) => {
          event.preventDefault()
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerLeave={handlePointerLeave}
        onPointerUp={handlePointerUp}
      >
        <span aria-hidden="true" className="trada-hold-button__fill" />
        <span aria-hidden={isConfirmed || isHint || undefined} className="trada-hold-button__layer trada-hold-button__layer--idle">
          {icon}
          <span className="trada-hold-button__label">{isHolding && holdingLabel !== undefined ? holdingLabel : children}</span>
        </span>
        <span aria-hidden={!isHint || undefined} className="trada-hold-button__layer trada-hold-button__layer--hint">
          <span>{shortPressHint}</span>
        </span>
        <span aria-hidden={!isConfirmed || undefined} className="trada-hold-button__layer trada-hold-button__layer--confirmed">
          <svg
            aria-hidden="true"
            className="trada-hold-button__check"
            fill="none"
            height="14"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.2"
            viewBox="0 0 24 24"
            width="14"
          >
            <path d="M4 12.5l5 5L20 6" />
          </svg>
          <span>{confirmedLabel}</span>
        </span>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {liveMessage}
      </span>
    </>
  )
}

export interface RollingNumberProps {
  value: number
  prefix?: string
  suffix?: string
  decimals?: number
  locale?: string
  formatOptions?: Intl.NumberFormatOptions
  className?: string
}

type RollingToken =
  | { key: string; kind: 'digit'; digit: number }
  | { key: string; kind: 'symbol'; text: string; isSuffix?: boolean }

const ODOMETER_DIGITS = Array.from({ length: 30 }, (_, index) => index % 10)

/** Per-place directional rolling number with feathered mask and exact screen-reader readout. */
export function RollingNumber({
  value,
  prefix = '',
  suffix = '',
  decimals,
  locale = 'en-US',
  formatOptions,
  className,
}: RollingNumberProps) {
  const safeValue = Number.isFinite(value) ? value : 0
  const formatter = useMemo(() => new Intl.NumberFormat(locale, {
    ...(decimals !== undefined ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : {}),
    ...formatOptions,
  }), [decimals, formatOptions, locale])

  const formatted = formatter.format(safeValue)
  const tokens = useMemo<RollingToken[]>(() => {
    const parts = formatter.formatToParts(safeValue)
    let intCount = parts.reduce((sum, part) => sum + (part.type === 'integer' ? part.value.length : 0), 0)
    let fracIndex = 0
    const list: RollingToken[] = []
    if (prefix) list.push({ key: 'pre', kind: 'symbol', text: prefix })
    parts.forEach((part, index) => {
      if (part.type === 'integer') {
        for (const ch of part.value) {
          intCount -= 1
          list.push({ key: `i${intCount}`, kind: 'digit', digit: Number(ch) })
        }
      } else if (part.type === 'fraction') {
        for (const ch of part.value) {
          list.push({ key: `f${fracIndex++}`, kind: 'digit', digit: Number(ch) })
        }
      } else {
        list.push({ key: `${part.type}-${index}`, kind: 'symbol', text: part.value })
      }
    })
    if (suffix) list.push({ key: 'suf', kind: 'symbol', text: suffix, isSuffix: true })
    return list
  }, [formatter, prefix, safeValue, suffix])

  const prevValueRef = useRef(safeValue)
  const wheelStateRef = useRef<Map<string, { digit: number; pos: number }>>(new Map())
  const trackRefs = useRef<Map<string, HTMLSpanElement>>(new Map())
  const initializedRef = useRef(false)

  useLayoutEffect(() => {
    const prevValue = prevValueRef.current
    const dir = safeValue >= prevValue ? 1 : -1
    prevValueRef.current = safeValue
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const shouldAnimate = initializedRef.current && !reduced

    for (const token of tokens) {
      if (token.kind !== 'digit') continue
      const track = trackRefs.current.get(token.key)
      if (!track) continue
      const existing = wheelStateRef.current.get(token.key)
      if (!existing) {
        const initPos = 10 + token.digit
        wheelStateRef.current.set(token.key, { digit: token.digit, pos: initPos })
        track.style.transition = 'none'
        track.style.transform = `translate3d(0, -${(initPos * 1.2).toFixed(4)}em, 0)`
        window.requestAnimationFrame(() => {
          track.style.transition = ''
        })
        continue
      }
      if (existing.digit !== token.digit) {
        let delta = dir > 0
          ? (token.digit - existing.digit + 10) % 10
          : -((existing.digit - token.digit + 10) % 10)
        if (Math.abs(delta) > 5) delta -= Math.sign(delta) * 10
        let targetPos = existing.pos + delta
        if (targetPos < 2 || targetPos > 27) {
          const snapped = 10 + existing.digit
          track.style.transition = 'none'
          track.style.transform = `translate3d(0, -${(snapped * 1.2).toFixed(4)}em, 0)`
          void track.offsetHeight
          track.style.transition = ''
          targetPos = snapped + delta
        }
        existing.digit = token.digit
        existing.pos = targetPos
        wheelStateRef.current.set(token.key, existing)
        if (!shouldAnimate) track.style.transition = 'none'
        track.style.transform = `translate3d(0, -${(targetPos * 1.2).toFixed(4)}em, 0)`
        if (!shouldAnimate) {
          window.requestAnimationFrame(() => {
            track.style.transition = ''
          })
        }
      }
    }
    initializedRef.current = true
  }, [safeValue, tokens])

  return (
    <span className={['trada-rolling-number', className].filter(Boolean).join(' ')}>
      <span className="sr-only">{prefix}{formatted}{suffix}</span>
      <span aria-hidden="true" className="trada-rolling-number__visual">
        {tokens.map((token) => (
          token.kind === 'symbol' ? (
            <span
              className={['trada-rolling-number__sym', token.isSuffix ? 'trada-rolling-number__sym--suffix' : ''].filter(Boolean).join(' ')}
              key={token.key}
            >
              {token.text}
            </span>
          ) : (
            <span className="trada-rolling-number__col" key={token.key}>
              <span className="trada-rolling-number__sizer">0</span>
              <span
                className="trada-rolling-number__track"
                ref={(node) => {
                  if (node) trackRefs.current.set(token.key, node)
                  else trackRefs.current.delete(token.key)
                }}
              >
                {ODOMETER_DIGITS.map((digit, index) => (
                  <span className="trada-rolling-number__digit" key={index}>{digit}</span>
                ))}
              </span>
            </span>
          )
        ))}
      </span>
    </span>
  )
}

export interface InlineEditProps {
  value: string
  onCommit: (nextValue: string) => void
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  maxLength?: number
  className?: string
}

/** Zero-shift inline text editor with intent-based hover icon reveal. */
export function InlineEdit({
  value,
  onCommit,
  placeholder = '点击编辑',
  ariaLabel,
  disabled = false,
  maxLength,
  className,
}: InlineEditProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!editing) setDraft(value)
  }, [editing, value])

  const startEditing = useCallback(() => {
    if (disabled) return
    setDraft(value)
    setEditing(true)
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.select()
    })
  }, [disabled, value])

  const finishEditing = useCallback((save: boolean) => {
    if (!editing) return
    setEditing(false)
    if (save) {
      const next = draft.trim()
      if (next !== value) onCommit(next)
    } else {
      setDraft(value)
    }
    window.requestAnimationFrame(() => {
      triggerRef.current?.focus({ preventScroll: true })
    })
  }, [draft, editing, onCommit, value])

  return (
    <span
      className={['trada-inline-edit', disabled ? 'trada-inline-edit--disabled' : '', className].filter(Boolean).join(' ')}
      data-editing={editing ? 'true' : undefined}
    >
      <span className="trada-inline-edit__box">
        <button
          aria-label={ariaLabel ?? `编辑 ${value || placeholder}`}
          className={['trada-inline-edit__display', !value ? 'trada-inline-edit__display--placeholder' : ''].filter(Boolean).join(' ')}
          disabled={disabled}
          ref={triggerRef}
          type="button"
          onClick={startEditing}
        >
          <span>{value || placeholder}</span>
        </button>
        {!editing && !disabled ? <Pencil aria-hidden="true" className="trada-inline-edit__pencil" size={12} /> : null}
        {editing ? (
          <input
            aria-label={ariaLabel ?? '原位编辑'}
            className="trada-inline-edit__input"
            enterKeyHint="done"
            maxLength={maxLength}
            placeholder={placeholder}
            ref={inputRef}
            type="text"
            value={draft}
            onBlur={() => finishEditing(true)}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isComposingEvent(event)) return
              if (event.key === 'Enter') {
                event.preventDefault()
                finishEditing(true)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                finishEditing(false)
              }
            }}
          />
        ) : null}
      </span>
    </span>
  )
}

export interface ButtonGroupProps {
  children: ReactNode
  ariaLabel?: string
  className?: string
  compact?: boolean
}

/** Joined toolbar button group with gliding hover/focus spotlight and automatic divider fade-out. */
export function ButtonGroup({
  children,
  ariaLabel,
  className,
  compact = false,
}: ButtonGroupProps) {
  const groupRef = useRef<HTMLDivElement | null>(null)
  const highlightRef = useRef<HTMLSpanElement | null>(null)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  const items = Children.toArray(children).filter((child) => isValidElement(child))

  const spotlightAt = useCallback((index: number, element: HTMLElement | null) => {
    setActiveIndex(index)
    const hl = highlightRef.current
    const group = groupRef.current
    if (!hl || !group || !element || element.offsetWidth <= 0) return
    const left = element.offsetLeft + 2
    const width = Math.max(0, element.offsetWidth - 4)
    hl.style.width = `${width}px`
    hl.style.transform = `translate3d(${left}px, 0, 0)`
    hl.style.opacity = '1'
  }, [])

  const clearSpotlight = useCallback(() => {
    setActiveIndex(null)
    if (highlightRef.current) {
      highlightRef.current.style.opacity = '0'
    }
  }, [])

  return (
    <div
      aria-label={ariaLabel}
      className={['trada-button-group', compact ? 'trada-button-group--compact' : '', className].filter(Boolean).join(' ')}
      ref={groupRef}
      role="group"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          clearSpotlight()
        }
      }}
      onPointerLeave={clearSpotlight}
    >
      <span aria-hidden="true" className="trada-button-group__highlight" ref={highlightRef} />
      {items.map((child, index) => (
        <Fragment key={isValidElement(child) && child.key !== null ? child.key : index}>
          {index > 0 ? (
            <span
              aria-hidden="true"
              className="trada-button-group__divider"
              data-hidden={activeIndex === index || activeIndex === index - 1 ? 'true' : undefined}
            />
          ) : null}
          <span
            className="trada-button-group__slot"
            onFocusCapture={(event) => spotlightAt(index, event.currentTarget)}
            onPointerEnter={(event) => spotlightAt(index, event.currentTarget)}
          >
            {child}
          </span>
        </Fragment>
      ))}
    </div>
  )
}
