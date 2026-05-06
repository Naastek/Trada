import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
export function Panel({
  title,
  hint,
  actions,
  children,
}: {
  title: string
  hint?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{title}</h2>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {children}
    </section>
  )
}

export function CollapsiblePanel({
  title,
  hint,
  children,
  defaultOpen = false,
  actions,
}: {
  title: string
  hint?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  actions?: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="panel collapsible-panel">
      <div className="panel-heading">
        <button className="collapse-title" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span>{title}</span>
        </button>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {open ? children : null}
    </section>
  )
}
