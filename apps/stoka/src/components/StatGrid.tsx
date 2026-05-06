export function StatGrid({ stats }: { stats: Array<{ label: string; value: React.ReactNode; tone?: string }> }) {
  return (
    <div className="stat-grid">
      {stats.map((stat) => (
        <div className={`stat-card ${stat.tone ? `stat-card--${stat.tone}` : ''}`} key={stat.label}>
          <span>{stat.label}</span>
          <strong>{stat.value}</strong>
        </div>
      ))}
    </div>
  )
}
