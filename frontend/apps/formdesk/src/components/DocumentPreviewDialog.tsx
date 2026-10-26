import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from '@trada/ui/controls'
import { useDialogFocusLifecycle } from '@trada/ui/surfaces'
import { usePreviewReturn } from './previewReturnContext'

/** App-owned A4 surface: shared lifecycle, controls and motion; unchanged paper geometry. */
export function DocumentPreviewDialog({ title, onClose, children }: {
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
    open: true,
    onClose: close,
  })
  useEffect(() => () => {
    // Route/session teardown must not restore a stale editing position.
    if (explicitlyClosed.current) restore()
  }, [restore])

  return (
    <div aria-labelledby={titleId} aria-modal="true" className="document-preview-modal trada-motion-backdrop"
      ref={containerRef} role="dialog" tabIndex={-1} onClick={close} onKeyDown={handleDialogKeyDown}>
      <div className="document-preview-modal__dialog trada-motion-surface trada-motion-surface--dialog">
        <div className="document-preview-modal__header" onClick={(event) => event.stopPropagation()}>
          <strong id={titleId}>{title}</strong>
          <Button aria-label="关闭放大预览" onClick={close}>关闭</Button>
        </div>
        <ScrollArea className="document-preview-modal__body-scroll-area" viewportClassName="document-preview-modal__body"  viewportProps={{ "onClick": close }}>
          <div className="document-preview-modal__sheet-shell" onClick={(event) => event.stopPropagation()}>
            {children}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}
