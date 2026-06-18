import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

type InfoPopoverPlacement = 'bottom-end' | 'bottom-start'

export function InfoPopover({
  label,
  triggerLabel,
  trigger,
  children,
  className = '',
  triggerClassName = '',
  placement = 'bottom-end',
}: {
  label: string
  triggerLabel: string
  trigger: ReactNode
  children: ReactNode
  className?: string
  triggerClassName?: string
  placement?: InfoPopoverPlacement
}) {
  const [open, setOpen] = useState(false)
  const bubbleId = useId()
  const rootRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return

    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <span className={`info-popover info-popover--${placement} ${className}`.trim()} ref={rootRef}>
      <button
        aria-controls={open ? bubbleId : undefined}
        aria-expanded={open}
        aria-label={triggerLabel}
        className={triggerClassName}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      {open ? (
        <span className="info-popover__bubble" id={bubbleId} role="tooltip" aria-label={label}>
          {children}
        </span>
      ) : null}
    </span>
  )
}
