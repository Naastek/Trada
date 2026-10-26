import { ScrollArea } from '@trada/ui/scrollArea'
import { X } from 'lucide-react'
import { MotionSurface } from '@trada/ui/motion'
import { useDialogFocusLifecycle } from '@trada/ui/surfaces'
import type { ReactNode } from 'react'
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

  if (!open) return null
  return (
    <div
      aria-label={title}
      aria-modal="true"
      className="drill-drawer"
      ref={containerRef}
      role="dialog"
      tabIndex={-1}
      onKeyDown={handleDialogKeyDown}
    >
      <button className="drill-drawer__scrim" type="button" tabIndex={-1} aria-label="关闭明细" onClick={onClose} />
      <MotionSurface as="aside" className="drill-drawer__panel" variant="drawer">
        <header className="drill-drawer__header">
          {header ?? <h2>{title}</h2>}
          <IconButton data-modal-initial-focus="true" icon={<X aria-hidden="true" size={16} />} label="关闭" onClick={onClose} />
        </header>
        <ScrollArea className="drill-drawer__body-scroll-area" viewportClassName="drill-drawer__body" >{children}</ScrollArea>
      </MotionSurface>
    </div>
  )
}
