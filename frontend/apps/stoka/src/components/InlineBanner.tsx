import type { ReactNode } from 'react'

type InlineBannerTone = 'ok' | 'warning' | 'danger'

export function InlineBanner({
  tone = 'ok',
  label,
  icon,
  children,
  actions,
}: {
  tone?: InlineBannerTone
  label: string
  icon?: ReactNode
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div aria-label={label} className={`inline-banner inline-banner--${tone}`} role="status">
      {icon ? <span className="inline-banner__icon">{icon}</span> : null}
      <div className="inline-banner__copy">{children}</div>
      {actions ? <div className="inline-banner__actions">{actions}</div> : null}
    </div>
  )
}
