import type { ReactNode } from 'react'
import { PLAN_MODEL_LABELS, type PlanModel } from '../planModel'
import type { Customer, CustomerPlanRow } from '../types'

function formatPercent(value: string | undefined) {
  return `${Number(value ?? 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`
}

function buildPlanDockSummary({
  showPlanScenario,
  showPlanModel,
  planModel,
  customers,
  plans,
  personal,
  loading,
  loadError,
}: {
  showPlanScenario: boolean
  showPlanModel: boolean
  planModel: PlanModel
  customers: Customer[]
  plans: CustomerPlanRow[]
  personal: boolean
  loading: boolean
  loadError?: string
}): { text: string; amplified: boolean } {
  if (showPlanScenario) {
    if (loadError) return { text: '计划放大读取失败，请点击右侧重试', amplified: false }
    if (loading) return { text: '正在读取计划放大状态…', amplified: false }
    const customerNames = new Map(customers.map((customer) => [customer.id, customer.customer_name]))
    const amplifiedPlans = plans.filter((plan) => plan.status === 'active' && Number(plan.amplificationPct ?? 100) !== 100)
    if (amplifiedPlans.length > 0) {
      const labels: string[] = []
      const seen = new Set<string>()
      for (const plan of amplifiedPlans) {
        const entry = `${customerNames.get(plan.customerId) ?? '客户待确认'} ${formatPercent(plan.amplificationPct)}`
        if (seen.has(entry)) continue
        seen.add(entry)
        labels.push(entry)
      }
      const preview = labels.slice(0, 3).join('、')
      const suffix = labels.length > 3 ? ` 等 ${labels.length} 项` : ''
      const scope = personal ? '（个人临时）' : ''
      return {
        text: `当前为放大模拟态：${preview}${suffix}${scope}`,
        amplified: true,
      }
    }
    return { text: '当前按原始客户计划（100%）运行', amplified: false }
  }
  if (showPlanModel) {
    return { text: `当前计算口径：${PLAN_MODEL_LABELS[planModel]}`, amplified: false }
  }
  return { text: '', amplified: false }
}

export function PlanDock({
  showPlanScenario,
  showPlanModel,
  planModel,
  customers,
  plans,
  personal,
  loading,
  loadError,
  scenarioControl,
  modelSelector,
}: {
  showPlanScenario: boolean
  showPlanModel: boolean
  planModel: PlanModel
  customers: Customer[]
  plans: CustomerPlanRow[]
  personal: boolean
  loading: boolean
  loadError?: string
  scenarioControl?: ReactNode
  modelSelector?: ReactNode
}) {
  if (!showPlanScenario && !showPlanModel) return null

  const summary = buildPlanDockSummary({
    showPlanScenario,
    showPlanModel,
    planModel,
    customers,
    plans,
    personal,
    loading,
    loadError,
  })

  return (
    <div className="stoka-plan-dock" role="group" aria-label="全局计划工具">
      <div className="stoka-plan-dock__left">
        <span
          className={summary.amplified ? 'stoka-plan-dock__status stoka-plan-dock__status--warn' : 'stoka-plan-dock__status'}
          title={summary.text}
        >
          {summary.text}
        </span>
      </div>
      <div className="stoka-plan-dock__right">
        <div className="stoka-plan-dock__rail">
          {showPlanScenario ? scenarioControl : null}
          {showPlanScenario && showPlanModel ? <span className="stoka-plan-dock__sep" aria-hidden="true" /> : null}
          {showPlanModel ? modelSelector : null}
        </div>
      </div>
    </div>
  )
}
