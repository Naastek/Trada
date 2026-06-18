export type CoverageStatus = 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'

export function coverageStatus(percent: number): CoverageStatus {
  if (percent >= 100) return 'covered'
  if (percent >= 80) return 'warning'
  if (percent >= 50) return 'risk'
  if (percent > 0) return 'critical'
  return 'missing'
}

export function coverageStatusLabel(status: CoverageStatus) {
  const labels: Record<CoverageStatus, string> = {
    covered: '已覆盖',
    warning: '需关注',
    risk: '有风险',
    critical: '高风险',
    missing: '无覆盖',
    none: '无需求',
  }
  return labels[status]
}
