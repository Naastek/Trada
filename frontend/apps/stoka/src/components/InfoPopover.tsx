import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingLayerPosition, type FloatingPlacement } from './floatingLayer'

type InfoPopoverPlacement = 'bottom-end' | 'bottom-start'

const floatingPlacementByInfoPlacement: Record<InfoPopoverPlacement, FloatingPlacement> = {
  'bottom-end': 'bottom-end',
  'bottom-start': 'bottom-start',
}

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
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const floating = useFloatingLayerPosition(open, triggerRef, bubbleRef, {
    fallbackHeight: 120,
    fallbackWidth: 320,
    placement: floatingPlacementByInfoPlacement[placement],
  })

  useEffect(() => {
    if (!open) return

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !bubbleRef.current?.contains(target)) {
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
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
          <span
            className="info-popover__bubble info-popover__bubble--layer"
            data-placement={floating.placement}
            id={bubbleId}
            ref={bubbleRef}
            role="tooltip"
            aria-label={label}
            style={floating.style}
          >
            {children}
          </span>,
          document.body,
        )
        : null}
    </span>
  )
}
