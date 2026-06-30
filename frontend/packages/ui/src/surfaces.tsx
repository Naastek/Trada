import { useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import { MotionSurface } from './motion'

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function Page({
  eyebrow,
  title,
  description,
  showTitle = false,
  action,
  className,
  children,
}: PageProps) {
  const headerClassName = classNames([
    'workspace-header',
    showTitle ? 'workspace-header--titlebar' : 'workspace-header--actionbar',
    showTitle ? 'stoka-page__titlebar' : 'stoka-page__actionbar',
  ])

  const titleContent = showTitle ? (
    <div className="workspace-header__copy">
      {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
      <h1>{title}</h1>
      {showTitle && description ? <p className="workspace-header__description">{description}</p> : null}
    </div>
  ) : (
    <h1 className="sr-only">{title}</h1>
  )

  const header = showTitle || action ? (
    <header className={headerClassName}>
      {titleContent}
      {action ? <div className="page-actions workspace-header__actions">{action}</div> : null}
    </header>
  ) : (
    titleContent
  )

  return (
    <section className={classNames(['workspace', 'stoka-page', className])}>
      {header}
      {children}
    </section>
  )
}

export interface PageProps {
  eyebrow?: ReactNode
  title: string
  description?: ReactNode
  showTitle?: boolean
  action?: ReactNode
  className?: string
  children: ReactNode
}

export function Panel({
  title,
  hint,
  actions,
  children,
}: {
  title: string
  hint?: ReactNode
  actions?: ReactNode
  children: ReactNode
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
  hint?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  actions?: ReactNode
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

export function Modal({
  title,
  open,
  onClose,
  children,
  className,
  hideCloseButton = false,
  titleIcon,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  className?: string
  hideCloseButton?: boolean
  titleIcon?: ReactNode
}) {
  if (!open) return null
  return (
    <div className="modal-backdrop" role="presentation">
      <MotionSurface
        as="section"
        className={classNames(['modal-panel', className])}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        variant="dialog"
      >
        <div className="modal-heading">
          <div className="modal-heading__title">
            {titleIcon}
            <h2>{title}</h2>
          </div>
          {hideCloseButton ? null : (
            <button className="icon-button icon-button--light" type="button" onClick={onClose} title="关闭" aria-label="关闭弹窗">
              <X aria-hidden="true" size={16} />
            </button>
          )}
        </div>
        {children}
      </MotionSurface>
    </div>
  )
}

export function ModalActions({
  align = 'start',
  children,
  className,
}: {
  align?: 'start' | 'center' | 'end'
  children: ReactNode
  className?: string
}) {
  return (
    <div className={classNames(['form-actions', 'modal-actions', `modal-actions--${align}`, className])}>
      {children}
    </div>
  )
}
