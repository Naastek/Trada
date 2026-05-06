export function Page({
  eyebrow,
  title,
  action,
  children,
}: {
  eyebrow: string
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="workspace">
      <header className="workspace-header">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}
