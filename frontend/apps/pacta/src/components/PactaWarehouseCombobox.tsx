import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button, IconButton } from '@trada/ui/controls'
import { FloatingPopover, isComposingEvent } from '@trada/ui/floating'
import { Field as TextField, type FieldHighlight } from '@trada/ui/form'

export type WarehouseOptionTone = 'brand' | 'ok' | 'neutral'

export interface PactaWarehouseOption {
  id: string
  name: string
  tag: string
  tone: WarehouseOptionTone
  meta?: string
  searchText?: string
}

export function PactaWarehouseCombobox({
  label,
  value,
  placeholder,
  highlight = false,
  options,
  selectedId,
  disabled = false,
  onChange,
  onSelectOption,
}: {
  label: string
  value: string
  placeholder?: string
  highlight?: boolean | FieldHighlight
  options: readonly PactaWarehouseOption[]
  selectedId?: string
  disabled?: boolean
  onChange: (value: string) => void
  onSelectOption: (option: PactaWarehouseOption) => void
}) {
  const listboxId = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [isFiltering, setIsFiltering] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  const trimmedQuery = value.trim()
  const normalizedQuery = trimmedQuery.toLowerCase()

  const filteredOptions = useMemo(() => {
    if (!isFiltering || !normalizedQuery) {
      return options
    }
    return options.filter((opt) => {
      const haystack = `${opt.name} ${opt.tag} ${opt.meta ?? ''} ${opt.searchText ?? ''}`.toLowerCase()
      return haystack.includes(normalizedQuery)
    })
  }, [options, isFiltering, normalizedQuery])

  const hasExactMatch = useMemo(() => {
    if (!trimmedQuery) return false
    return options.some((opt) => opt.name.trim() === trimmedQuery)
  }, [options, trimmedQuery])

  const focusInnerInput = useCallback(() => {
    const input = anchorRef.current?.querySelector<HTMLInputElement>('input')
    input?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (!open) {
      setActiveIndex(-1)
      return
    }
    if (filteredOptions.length === 0) {
      setActiveIndex(-1)
      return
    }
    setActiveIndex((curr) => {
      if (curr >= 0 && curr < filteredOptions.length) return curr
      const selectedIdx = filteredOptions.findIndex(
        (opt) => (selectedId && opt.id === selectedId) || (trimmedQuery && opt.name.trim() === trimmedQuery),
      )
      return selectedIdx >= 0 ? selectedIdx : 0
    })
  }, [open, filteredOptions, selectedId, trimmedQuery])

  const handleClose = useCallback(() => {
    setOpen(false)
    setIsFiltering(false)
    setActiveIndex(-1)
  }, [])

  const handleCommitOption = useCallback(
    (opt: PactaWarehouseOption) => {
      onSelectOption(opt)
      setOpen(false)
      setIsFiltering(false)
      setActiveIndex(-1)
    },
    [onSelectOption],
  )

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingEvent(event) || disabled) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setIsFiltering(false)
        setActiveIndex(filteredOptions.length > 0 ? 0 : -1)
      } else if (filteredOptions.length > 0) {
        setActiveIndex((curr) => (curr + 1) % filteredOptions.length)
      }
      return
    }

    if (event.key === 'ArrowUp') {
      if (!open) return
      event.preventDefault()
      if (filteredOptions.length > 0) {
        setActiveIndex((curr) => (curr <= 0 ? filteredOptions.length - 1 : curr - 1))
      }
      return
    }

    if (event.key === 'Enter' && open) {
      if (activeIndex >= 0 && filteredOptions[activeIndex]) {
        event.preventDefault()
        handleCommitOption(filteredOptions[activeIndex]!)
      } else {
        handleClose()
      }
      return
    }

    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      handleClose()
      focusInnerInput()
      return
    }

    if (event.key === 'Tab' && open) {
      handleClose()
    }
  }

  const showCustomHint = Boolean(trimmedQuery && !hasExactMatch)

  return (
    <div className="pacta-wb-combo" data-open={open ? 'true' : 'false'}>
      <div
        ref={anchorRef}
        className="pacta-wb-combo__control"
        onFocusCapture={() => {
          if (!disabled && !open) {
            setIsFiltering(false)
            setOpen(true)
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <div
          className="pacta-wb-combo__field"
          onClick={() => {
            if (!disabled && !open) {
              setIsFiltering(false)
              setOpen(true)
            }
          }}
        >
          <TextField
            autoComplete="off"
            disabled={disabled}
            highlight={highlight}
            label={label}
            labelVisibility="hidden"
            placeholder={placeholder}
            value={value}
            onChange={(nextValue) => {
              onChange(nextValue)
              setIsFiltering(true)
              if (!open) setOpen(true)
            }}
          />
        </div>
        <IconButton
          aria-controls={open ? listboxId : undefined}
          aria-expanded={open}
          className="pacta-wb-combo__toggle"
          disabled={disabled}
          icon={<ChevronDown aria-hidden="true" className="pacta-wb-combo__chevron" size={14} />}
          label={`展开${label}候选项`}
          tabIndex={-1}
          onClick={() => {
            if (disabled) return
            if (open) {
              handleClose()
            } else {
              setIsFiltering(false)
              setOpen(true)
              focusInnerInput()
            }
          }}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
        />
      </div>

      <FloatingPopover
        anchorRef={anchorRef}
        className="pacta-wb-combo__popover"
        exclusiveGroup="pacta-wb-warehouse-combo"
        initialFocus={false}
        label={`${label}候选项`}
        matchAnchorWidth
        open={open}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={handleClose}
      >
        <div
          aria-label={`${label}候选项`}
          className="pacta-wb-combo__list"
          id={listboxId}
          role="listbox"
        >
          {filteredOptions.length > 0 ? (
            filteredOptions.map((opt, idx) => {
              const isSelected = Boolean(
                (selectedId && opt.id === selectedId) || (trimmedQuery && opt.name.trim() === trimmedQuery),
              )
              const isActive = idx === activeIndex
              return (
                <Button
                  key={opt.id}
                  aria-selected={isSelected}
                  className={[
                    'pacta-wb-combo__option',
                    isSelected ? 'pacta-wb-combo__option--selected' : '',
                    isActive ? 'pacta-wb-combo__option--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  role="option"
                  tabIndex={-1}
                  onClick={() => handleCommitOption(opt)}
                  onMouseDown={(event) => {
                    event.preventDefault()
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                >
                  <span className="pacta-wb-combo__option-main">
                    <span className="pacta-wb-combo__option-name">
                      {isSelected ? <Check aria-hidden="true" className="pacta-wb-combo__check" size={13} /> : null}
                      <span>{opt.name}</span>
                    </span>
                    {opt.meta ? <span className="pacta-wb-combo__option-meta">{opt.meta}</span> : null}
                  </span>
                  <span className={`pacta-wb-combo__tag pacta-wb-combo__tag--${opt.tone}`}>{opt.tag}</span>
                </Button>
              )
            })
          ) : (
            <div className="pacta-wb-combo__empty">无匹配系统仓库</div>
          )}

          {showCustomHint ? (
            <div className="pacta-wb-combo__custom-row">
              <Button
                className="pacta-wb-combo__custom-btn"
                tabIndex={-1}
                onClick={handleClose}
                onMouseDown={(event) => {
                  event.preventDefault()
                }}
              >
                <span className="pacta-wb-combo__custom-label">按当前输入使用：</span>
                <strong className="pacta-wb-combo__custom-value">{trimmedQuery}</strong>
              </Button>
            </div>
          ) : null}
        </div>
      </FloatingPopover>
    </div>
  )
}
