import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingLayerPosition } from './floatingLayer'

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
  const tooltipRef = useRef<HTMLSpanElement | null>(null)
  const floating = useFloatingLayerPosition(open && Boolean(description), buttonRef, tooltipRef, {
    fallbackHeight: 56,
    fallbackWidth: 240,
    placement: orientation === 'vertical' ? 'left' : 'bottom',
  })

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
      {open && description && typeof document !== 'undefined'
        ? createPortal(
          <span
            className="segmented-control__tooltip segmented-control__tooltip--layer"
            data-placement={floating.placement}
            id={descriptionId}
            ref={tooltipRef}
            role="tooltip"
            style={floating.style}
          >
            {description}
          </span>,
          document.body,
        )
        : null}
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

  return (
    <div className={classes} aria-label={label} aria-orientation={orientation} role={role}>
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
    </div>
  )
}
