import { FloatingInteractionScope, useFloatingPresence } from '@trada/ui/floating'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@trada/ui/controls'
import { useDialogFocusLifecycle } from '@trada/ui/surfaces'
import { usePreviewReturn } from './previewReturnContext'

/** App-owned A4 surface: shared lifecycle, controls and motion; unchanged paper geometry. */
export function DocumentPreviewDialog({ open = true, title, onClose, children }: {
  open?: boolean
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const explicitlyClosed = useRef(false)
  const { restore } = usePreviewReturn()
  const close = () => {
    explicitlyClosed.current = true
    onClose()
  }
  const { containerRef, handleDialogKeyDown } = useDialogFocusLifecycle<HTMLDivElement>({
    open,
    onClose: close,
  })
  const { present, state } = useFloatingPresence(open)
  const [lastVisual, setLastVisual] = useState({ title, children })
  useLayoutEffect(() => {
    if (open) setLastVisual({ title, children })
  }, [open, title, children])
  useEffect(() => {
    if (!open && explicitlyClosed.current) {
      explicitlyClosed.current = false
      restore()
    }
  }, [open, restore])
  useEffect(() => () => {
    // Route/session teardown must not restore a stale editing position.
    if (explicitlyClosed.current) restore()
  }, [restore])

  if (!present) return null
  const visual = open ? { title, children } : lastVisual

  return (
    <FloatingInteractionScope active={open}>
      <div
        aria-hidden={!open || undefined}
        aria-labelledby={titleId}
        aria-modal="true"
        className="document-preview-modal trada-motion-backdrop"
        data-state={state}
        inert={!open || undefined}
        ref={containerRef}
        role="dialog"
        tabIndex={-1}
        onClick={close}
        onKeyDown={handleDialogKeyDown}
      >
        <div
          className="document-preview-modal__dialog trada-motion-surface trada-motion-surface--dialog"
          data-state={state}
        >
          <div className="document-preview-modal__header" onClick={(event) => event.stopPropagation()}>
            <strong id={titleId}>{visual.title}</strong>
            <Button aria-label="关闭放大预览" onClick={close}>关闭</Button>
          </div>
          <ScrollArea className="document-preview-modal__body-scroll-area" viewportClassName="document-preview-modal__body" viewportProps={{ onClick: close }}>
            <div className="document-preview-modal__sheet-shell" onClick={(event) => event.stopPropagation()}>
              {visual.children}
            </div>
          </ScrollArea>
        </div>
      </div>
    </FloatingInteractionScope>
  )
}
