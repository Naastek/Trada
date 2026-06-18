import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingLayerPosition } from './floatingLayer'

export type SegmentedControlOption = {
  value: string
  label: string
  description?: string
}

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
}: {
  active: boolean
  description?: string
  descriptionId?: string
  label: string
  onSelect: () => void
  orientation: 'horizontal' | 'vertical'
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
        aria-pressed={active}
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
  label,
  value,
  options,
  onChange,
  orientation = 'horizontal',
}: {
  label: string
  value: string
  options: SegmentedControlOption[]
  onChange: (value: string) => void
  orientation?: 'horizontal' | 'vertical'
}) {
  const tooltipIdPrefix = useId()
  const hasTooltips = options.some((option) => option.description)
  const classes = [
    'segmented-control',
    `segmented-control--${orientation}`,
    hasTooltips ? 'segmented-control--has-tooltips' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={classes} aria-label={label} aria-orientation={orientation} role="group">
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
            onSelect={() => onChange(option.value)}
          />
        )
      })}
    </div>
  )
}
