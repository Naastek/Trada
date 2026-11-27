import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { IconButton } from './controls'
import { isComposingEvent } from './ime'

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
  onSubmit,
  onKeyDown,
  disabled = false,
  clearable = false,
  placeholder,
  className,
  size = 'default',
  enterKeyHint = 'search',
}: {
  ariaLabel: string
  value: string
  onValueChange: (value: string) => void
  onSubmit?: (value: string) => void
  onKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void
  disabled?: boolean
  clearable?: boolean
  placeholder?: string
  className?: string
  size?: 'default' | 'compact'
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send'
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  // A clear button is a separate labelable control; keep it outside a label.
  // Legacy consumers retain their existing label wrapper and cascade.
  const Container = clearable ? 'div' : 'label'
  return (
    <Container className={[
      'trada-search-field',
      clearable ? 'trada-search-field--clearable' : '',
      size === 'compact' ? 'trada-search-field--compact' : '',
      disabled ? 'trada-search-field--disabled' : '',
      className,
    ].filter(Boolean).join(' ')}>
      <Search aria-hidden="true" size={size === 'compact' ? 14 : 16} />
      <span className="sr-only">{ariaLabel}</span>
      <input
        aria-label={ariaLabel}
        autoCapitalize="none"
        autoCorrect="off"
        className="trada-search-field__input"
        disabled={disabled}
        enterKeyHint={enterKeyHint}
        inputMode="search"
        placeholder={placeholder}
        ref={inputRef}
        spellCheck={false}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (isComposingEvent(event)) {
            if (event.key === 'Enter') event.preventDefault()
            return
          }
          onKeyDown?.(event)
          if (!event.defaultPrevented && event.key === 'Enter' && onSubmit) {
            event.preventDefault()
            onSubmit(event.currentTarget.value)
          }
        }}
      />
      {clearable && value.length > 0 ? (
        <IconButton
          className="trada-search-field__clear"
          disabled={disabled}
          icon={<X aria-hidden="true" size={14} />}
          label={`清除${ariaLabel}`}
          onClick={() => {
            onValueChange('')
            inputRef.current?.focus({ preventScroll: true })
          }}
        />
      ) : null}
    </Container>
  )
}
