import { useId } from 'react'

export type SegmentedControlOption = {
  value: string
  label: string
  description?: string
}

function optionDescriptionId(label: string, value: string) {
  return `${label}-${value}-description`.replace(/[^a-zA-Z0-9_-]/g, '-')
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
          <span className="segmented-control__option" key={option.value}>
            <button
              className={option.value === value ? 'segmented-button segmented-button--active' : 'segmented-button'}
              type="button"
              aria-describedby={descriptionId}
              aria-pressed={option.value === value}
              title={option.description}
              onClick={() => onChange(option.value)}
            >
              {option.label}
            </button>
            {option.description ? (
              <span className="segmented-control__tooltip" id={descriptionId} role="tooltip">
                {option.description}
              </span>
            ) : null}
          </span>
        )
      })}
    </div>
  )
}
