type StatCard = {
  label: string
  value: React.ReactNode
  tone?: string
  description?: string
  onClick?: () => void
}

export function StatGrid({ stats }: { stats: StatCard[] }) {
  return (
    <div className="stat-grid">
      {stats.map((stat) => {
        const className = `stat-card ${stat.tone ? `stat-card--${stat.tone}` : ''} ${stat.onClick ? 'stat-card--button' : ''}`
        const content = (
          <>
            <span className="stat-card__label">{stat.label}</span>
            <strong>{stat.value}</strong>
            {stat.description ? <span className="stat-card__description">{stat.description}</span> : null}
          </>
        )
        return stat.onClick ? (
          <button className={className} key={stat.label} type="button" onClick={stat.onClick}>
            {content}
          </button>
        ) : (
          <div className={className} key={stat.label}>
            {content}
          </div>
        )
      })}
    </div>
  )
}
