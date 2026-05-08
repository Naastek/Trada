export function SegmentedControl({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  onChange: (value: string) => void
}) {
  return (
    <div className="segmented-control" aria-label={label} role="group">
      {options.map((option) => (
        <button
          key={option.value}
          className={option.value === value ? 'segmented-button segmented-button--active' : 'segmented-button'}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
