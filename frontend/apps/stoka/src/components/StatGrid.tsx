import { FormulaValue } from './FormulaValue'

type StatCard = {
  label: string
  value: React.ReactNode
  tone?: string
  description?: string
  formula?: string
  onClick?: () => void
  actionLabel?: string
}

export function StatGrid({ stats }: { stats: StatCard[] }) {
  return (
    <div className="stat-grid">
      {stats.map((stat) => {
        const className = `stat-card ${stat.tone ? `stat-card--${stat.tone}` : ''} ${stat.onClick ? 'stat-card--button' : ''}`
        const content = (
          <>
            <span className="stat-card__label">{stat.label}</span>
            <strong>
              {stat.formula ? (
                <FormulaValue label={stat.label} formula={stat.formula}>
                  {stat.value}
                </FormulaValue>
              ) : stat.value}
            </strong>
            {stat.description ? <span className="stat-card__description">{stat.description}</span> : null}
          </>
        )
        return stat.onClick ? (
          <button
            aria-label={stat.actionLabel ?? `${stat.label}，${String(stat.value)}，查看明细`}
            className={className}
            key={stat.label}
            type="button"
            onClick={stat.onClick}
          >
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
