import { useEffect, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Check, Copy, LoaderCircle } from 'lucide-react'

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'black'

export function Button({
  variant = 'secondary',
  icon,
  children,
  className,
  type = 'button',
  loading,
  loadingLabel,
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
}) {
  return (
    <button
      {...rest}
      className={[`${variant}-button`, loading !== undefined ? 'trada-button-feedback' : '', loading ? 'trada-button--loading' : '', className].filter(Boolean).join(' ')}
      type={type}
      disabled={loading ? undefined : disabled}
      aria-busy={loading || rest['aria-busy'] || undefined}
      aria-disabled={loading || disabled || rest['aria-disabled'] || undefined}
      onClick={(event) => {
        if (loading) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onClick?.(event)
      }}
      onKeyDown={(event) => {
        if (loading && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onKeyDown?.(event)
      }}
    >
      {loading === undefined ? <>{icon}{children}</> : <>
        <span aria-hidden={loading || undefined} className="trada-button__content">{icon}{children}</span>
        <span aria-hidden={!loading || undefined} className="trada-button__progress"><LoaderCircle aria-hidden="true" className="trada-button__spinner" size={14} />{loadingLabel ?? children}</span>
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
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  label: string
  icon: ReactNode
  light?: boolean
}) {
  return (
    <button
      aria-label={label}
      className={['icon-button', light ? 'icon-button--light' : '', className].filter(Boolean).join(' ')}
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
  icon,
  children,
  className,
  type = 'button',
  ...rest
}: NativeButtonProps & {
  danger?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <button
      className={['text-action', danger ? 'text-action--danger' : '', className].filter(Boolean).join(' ')}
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
  icon,
  children,
  className,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  danger?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <a className={['text-action', danger ? 'text-action--danger' : '', className].filter(Boolean).join(' ')} {...rest}>
      {icon}
      {children}
    </a>
  )
}

export interface SegmentedControlOption<T extends string = string> {
  value: T
  label: ReactNode
  icon?: ReactNode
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
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const enabledIndexes = options
    .map((option, index) => (!disabled && !option.disabled ? index : -1))
    .filter((index) => index >= 0)
  const activeIndex = options.findIndex((option) => option.value === value && !disabled && !option.disabled)
  const tabStopIndex = activeIndex >= 0 ? activeIndex : (enabledIndexes[0] ?? -1)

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
      className={['trada-segmented-control', className].filter(Boolean).join(' ')}
      role={mode === 'tablist' ? 'tablist' : 'group'}
    >
      {options.map((option, index) => {
        const isActive = option.value === value
        const isDisabled = disabled || Boolean(option.disabled)
        return (
          <button
            key={option.value}
            ref={(node) => { buttonRefs.current[index] = node }}
            aria-pressed={mode === 'group' ? isActive : undefined}
            aria-selected={mode === 'tablist' ? isActive : undefined}
            className={['trada-segmented-control__item', isActive ? 'trada-segmented-control__item--active' : ''].filter(Boolean).join(' ')}
            disabled={isDisabled}
            role={mode === 'tablist' ? 'tab' : undefined}
            tabIndex={index === tabStopIndex ? 0 : -1}
            type="button"
            onClick={() => {
              if (!isDisabled && option.value !== value) onChange(option.value)
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

async function copyTextToClipboard(text: string): Promise<boolean> {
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
  label = '复制',
  copiedLabel = '已复制',
  iconOnly = false,
  variant = 'secondary',
  timeoutMs = 1500,
  onCopied,
  className,
  disabled = false,
  ...rest
}: Omit<NativeButtonProps, 'value' | 'onClick'> & {
  value: string
  label?: string
  copiedLabel?: string
  iconOnly?: boolean
  variant?: ButtonVariant
  timeoutMs?: number
  onCopied?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function handleCopy() {
    if (disabled) return
    const ok = await copyTextToClipboard(value)
    if (!ok) return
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
          <Copy aria-hidden="true" size={14} />
          {iconOnly ? null : <span>{label}</span>}
        </span>
        <span aria-hidden={!copied || undefined} className="trada-copy-button__layer trada-copy-button__layer--copied">
          <Check aria-hidden="true" size={14} />
          {iconOnly ? null : <span>{copiedLabel}</span>}
        </span>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {copied ? copiedLabel : ''}
      </span>
    </>
  )
}
