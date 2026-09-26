import { ton } from '../../utils/format'

export type PlanProgress = {
  planQtyTon: number | null
  orderQtyTon: number | null
  achievementPct: number | null
  status: string
}

/** This compares the full period plan with orders, independently of stock forecasts. */
export function PeriodPlanProgress({ progress, label, details = false }: { progress?: PlanProgress; label: string; details?: boolean }) {
  const plan = progress?.planQtyTon
  const orders = progress?.orderQtyTon
  const available = progress?.status === 'ready' && plan != null && plan > 0 && orders != null
  const pct = available ? progress.achievementPct : null
  const difference = available ? Math.round((plan - orders) * 1e6) / 1e6 : 0
  const pendingPct = available ? Math.round(Math.max(0, difference) / plan * 1000) / 10 : 0
  const status = pct !== null ? `${pct}%` : progress?.status === 'no_plan' ? '无计划' : progress?.status === 'zero_plan' ? '计划为零' : '不可用'
  const detail = available
    ? difference > 0 ? `未下单 ${ton(difference)} 吨 · ${pendingPct}%`
      : difference < 0 ? `超出 ${ton(-difference)} 吨 · ${Math.round(-difference / plan * 1000) / 10}%` : '已全部落实'
    : orders != null ? `已下单 ${ton(orders)} 吨` : '进度数据不可用'
  return <div className="full-matrix-plan-progress" data-plan-state={difference < 0 ? 'exceeded' : progress?.status ?? 'unavailable'}>
    <div className="full-matrix-plan-progress__heading"><span>订单落实</span><strong>{status}</strong></div>
    {pct !== null ? <div className="full-matrix-progress-track" role="progressbar" aria-label={`${label}订单落实`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, pct))} aria-valuetext={`${pct}%，${detail}`}>
      <span style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div> : <div className="full-matrix-progress-track full-matrix-progress-track--unavailable" aria-hidden="true" />}
    <span className="full-matrix-plan-progress__detail">{detail}</span>
    {details && available ? <span className="full-matrix-plan-progress__detail">本期完整计划 {ton(plan)} 吨 · 已登记订单 {ton(orders)} 吨</span> : null}
  </div>
}
