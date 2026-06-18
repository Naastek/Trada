import { X } from 'lucide-react'
import { MotionSurface } from '@trada/ui/motion'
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
  if (!open) return null
  return (
    <div className="drill-drawer" role="dialog" aria-modal="true" aria-label={title}>
      <button className="drill-drawer__scrim" type="button" aria-label="关闭明细" onClick={onClose} />
      <MotionSurface as="aside" className="drill-drawer__panel" variant="drawer">
        <header className="drill-drawer__header">
          {header ?? <h2>{title}</h2>}
          <IconButton icon={<X aria-hidden="true" size={16} />} label="关闭" onClick={onClose} />
        </header>
        <div className="drill-drawer__body">{children}</div>
      </MotionSurface>
    </div>
  )
}
