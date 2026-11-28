import { MicroStatus, type StatusBadgeTone } from '@trada/ui/states'
import { coverageStatus, coverageStatusLabel, type CoverageStatus } from '../utils/coverageStatus'

const COVERAGE_TONES: Record<CoverageStatus, StatusBadgeTone> = {
  covered: 'ok',
  risk: 'warning',
  warning: 'warning',
  critical: 'danger',
  missing: 'neutral',
  none: 'neutral',
}

export function CoverageBadge({ percent, status }: { percent?: number; status?: CoverageStatus }) {
  const resolved = status ?? coverageStatus(Number(percent ?? 0))
  return (
    <MicroStatus tone={COVERAGE_TONES[resolved]}>
      {percent === undefined ? coverageStatusLabel(resolved) : `${Number(percent).toFixed(1)}%`}
    </MicroStatus>
  )
}
