export function Page({
  eyebrow,
  title,
  description,
  action,
  children,
}: {
  eyebrow: string
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="workspace">
      <header className="workspace-header">
        <div className="workspace-header__copy">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          {description ? <p className="workspace-header__description">{description}</p> : null}
        </div>
        {action ? <div className="page-actions workspace-header__actions">{action}</div> : null}
      </header>
      {children}
    </section>
  )
}
