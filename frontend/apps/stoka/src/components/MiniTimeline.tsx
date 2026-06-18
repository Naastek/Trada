import { coverageStatus } from '../utils/coverageStatus'

export function MiniTimeline({ values }: { values: Array<{ label: string; percent: number }> }) {
  return (
    <div className="mini-timeline" aria-label="覆盖趋势">
      {values.map((item) => (
        <span
          key={item.label}
          className={`mini-timeline__bar mini-timeline__bar--${coverageStatus(item.percent)}`}
          title={`${item.label} ${item.percent.toFixed(1)}%`}
          style={{ height: `${Math.max(12, Math.min(item.percent, 100))}%` }}
        />
      ))}
    </div>
  )
}
