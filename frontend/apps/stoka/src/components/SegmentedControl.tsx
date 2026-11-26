import { ScrollArea } from '@trada/ui/scrollArea'
import { useId, useRef, useState } from 'react'
import { FloatingPopover } from '@trada/ui/floating'

export type SegmentedControlOption = {
  value: string
  label: string
  description?: string
}

type SegmentedControlRole = 'group' | 'tablist'

function optionDescriptionId(label: string, value: string) {
  return `${label}-${value}-description`.replace(/[^a-zA-Z0-9_-]/g, '-')
}

function SegmentedControlItem({
  active,
  description,
  descriptionId,
  label,
  onSelect,
  orientation,
  role,
}: {
  active: boolean
  description?: string
  descriptionId?: string
  label: string
  onSelect: () => void
  orientation: 'horizontal' | 'vertical'
  role: SegmentedControlRole
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  return (
    <span
      className="segmented-control__option"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        className={active ? 'segmented-button segmented-button--active' : 'segmented-button'}
        type="button"
        aria-describedby={descriptionId}
        aria-pressed={role === 'group' ? active : undefined}
        aria-selected={role === 'tablist' ? active : undefined}
        role={role === 'tablist' ? 'tab' : undefined}
        tabIndex={role === 'tablist' ? (active ? 0 : -1) : undefined}
        ref={buttonRef}
        onBlur={() => setOpen(false)}
        onClick={onSelect}
        onFocus={() => setOpen(true)}
      >
        {label}
      </button>
      {description ? (
        <FloatingPopover
          anchorRef={buttonRef}
          className="segmented-control__tooltip"
          id={descriptionId}
          label={`${label}说明`}
          open={open}
          placement={orientation === 'vertical' ? 'left' : 'bottom'}
          role="tooltip"
          width={240}
          onClose={() => setOpen(false)}
        >
          {description}
        </FloatingPopover>
      ) : null}
    </span>
  )
}

export function SegmentedControl({
  className,
  label,
  value,
  options,
  onChange,
  orientation = 'horizontal',
  role = 'group',
}: {
  className?: string
  label: string
  value: string
  options: SegmentedControlOption[]
  onChange: (value: string) => void
  orientation?: 'horizontal' | 'vertical'
  role?: SegmentedControlRole
}) {
  const tooltipIdPrefix = useId()
  const hasTooltips = options.some((option) => option.description)
  const classes = [
    'segmented-control',
    `segmented-control--${orientation}`,
    hasTooltips ? 'segmented-control--has-tooltips' : '',
    className,
  ].filter(Boolean).join(' ')

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (role !== 'tablist' || options.length < 2) return
    const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
    const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
    const currentIndex = Math.max(0, options.findIndex((option) => option.value === value))
    let nextIndex = -1
    if (event.key === nextKey) nextIndex = (currentIndex + 1) % options.length
    else if (event.key === prevKey) nextIndex = (currentIndex - 1 + options.length) % options.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = options.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const nextOption = options[nextIndex]
    if (!nextOption) return
    onChange(nextOption.value)
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')
    buttons[nextIndex]?.focus({ preventScroll: true })
  }

  return (
    <ScrollArea className="segmented-control-scroll-area" viewportClassName={classes} viewportProps={{ "aria-label": label, "aria-orientation": orientation, role, onKeyDown: handleKeyDown }}>
      {options.map((option) => {
        const descriptionId = option.description ? `${tooltipIdPrefix}-${optionDescriptionId(label, option.value)}` : undefined

        return (
          <SegmentedControlItem
            active={option.value === value}
            description={option.description}
            descriptionId={descriptionId}
            key={option.value}
            label={option.label}
            orientation={orientation}
            role={role}
            onSelect={() => onChange(option.value)}
          />
        )
      })}
    </ScrollArea>
  )
}
