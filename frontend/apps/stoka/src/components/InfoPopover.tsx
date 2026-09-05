import { useId, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover, type FloatingPlacement } from '@trada/ui/floating'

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
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  return (
    <span className={`info-popover ${className}`.trim()}>
      <button
        aria-controls={bubbleId}
        aria-expanded={open}
        aria-label={triggerLabel}
        className={triggerClassName}
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        className="info-popover__bubble"
        id={bubbleId}
        label={label}
        open={open}
        placement={placement as FloatingPlacement}
        role="tooltip"
        width={320}
        onClose={() => setOpen(false)}
      >
        {children}
      </FloatingPopover>
    </span>
  )
}
