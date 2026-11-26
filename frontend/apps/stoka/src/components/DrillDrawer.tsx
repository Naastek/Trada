import { createPortal } from 'react-dom'
import { ScrollArea } from '@trada/ui/scrollArea'
import { X } from 'lucide-react'
import { FloatingInteractionScope, useFloatingPresence } from '@trada/ui/floating'
import { MotionSurface } from '@trada/ui/motion'
import { useDialogFocusLifecycle } from '@trada/ui/surfaces'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { IconButton } from './Primitives'

export function DrillDrawer({
  title,
  header,
  open,
  onClose,
  children,
}: {
  title: string
  header?: ReactNode
  open: boolean
  onClose: () => void
  children: ReactNode
}) {
  const { containerRef, handleDialogKeyDown } = useDialogFocusLifecycle<HTMLDivElement>({
    open,
    onClose,
  })
  const { present, state } = useFloatingPresence(open)
  const [lastVisual, setLastVisual] = useState({ title, header, children })
  useLayoutEffect(() => {
    if (open) setLastVisual({ title, header, children })
  }, [open, title, header, children])
  const visual = open ? { title, header, children } : lastVisual

  if (!present) return null
  const content = (
    <FloatingInteractionScope active={open}>
      <div
        aria-hidden={!open || undefined}
        aria-label={visual.title}
        aria-modal="true"
        className="drill-drawer"
        data-state={state}
        inert={!open || undefined}
        ref={containerRef}
        role="dialog"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <button
          className="drill-drawer__scrim trada-motion-backdrop"
          data-state={state}
          type="button"
          tabIndex={-1}
          aria-label="关闭明细"
          onClick={onClose}
        />
        <MotionSurface as="aside" className="drill-drawer__panel" data-state={state} variant="drawer">
          <span aria-hidden="true" className="trada-sheet-handle drill-drawer__sheet-handle" />
          <header className="drill-drawer__header">
            {visual.header ?? <h2>{visual.title}</h2>}
            <IconButton data-modal-initial-focus="true" icon={<X aria-hidden="true" size={16} />} label="关闭" onClick={onClose} />
          </header>
          <ScrollArea className="drill-drawer__body-scroll-area" viewportClassName="drill-drawer__body">{visual.children}</ScrollArea>
        </MotionSurface>
      </div>
    </FloatingInteractionScope>
  )
  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}
