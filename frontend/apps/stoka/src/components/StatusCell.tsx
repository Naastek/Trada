import { CoverageBadge } from './CoverageBadge'
import { coverageStatus, type CoverageStatus } from '../utils/coverageStatus'

export function StatusCell({
  percent,
  shortageQtyTon,
  onClick,
}: {
  percent: number
  shortageQtyTon: string
  onClick?: () => void
}) {
  const status: CoverageStatus = coverageStatus(percent)
  const content = (
    <>
      <strong>{Number(percent).toFixed(0)}%</strong>
      <span>{Number(shortageQtyTon) > 0 ? `缺 ${Number(shortageQtyTon).toLocaleString('zh-CN')} 吨` : '无缺口'}</span>
    </>
  )
  return onClick ? (
    <button className={`status-cell status-cell--${status}`} type="button" onClick={onClick}>
      {content}
    </button>
  ) : (
    <span className={`status-cell status-cell--${status}`}>
      {content}
    </span>
  )
}

export function CompactStatusCell({ percent }: { percent: number }) {
  return <CoverageBadge percent={percent} />
}
