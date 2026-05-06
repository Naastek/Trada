import { coverageStatus, coverageStatusLabel, type CoverageStatus } from '../utils/coverageStatus'

export function CoverageBadge({ percent, status }: { percent?: number; status?: CoverageStatus }) {
  const resolved = status ?? coverageStatus(Number(percent ?? 0))
  return (
    <span className={`coverage-badge coverage-badge--${resolved}`}>
      {percent === undefined ? coverageStatusLabel(resolved) : `${Number(percent).toFixed(1)}%`}
    </span>
  )
}
