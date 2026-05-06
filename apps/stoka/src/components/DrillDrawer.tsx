import { X } from 'lucide-react'

export function DrillDrawer({
  title,
  open,
  onClose,
  children,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  if (!open) return null
  return (
    <div className="drill-drawer" role="dialog" aria-modal="true" aria-label={title}>
      <button className="drill-drawer__scrim" type="button" aria-label="关闭明细" onClick={onClose} />
      <aside className="drill-drawer__panel">
        <header className="drill-drawer__header">
          <h2>{title}</h2>
          <button className="icon-button" type="button" title="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="drill-drawer__body">{children}</div>
      </aside>
    </div>
  )
}
