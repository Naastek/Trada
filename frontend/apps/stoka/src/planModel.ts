export const PLAN_MODELS = ['iso_week_linear', 'daily_linear'] as const

export type PlanModel = typeof PLAN_MODELS[number]

export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'

export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export const PLAN_MODEL_DESCRIPTIONS: Record<PlanModel, string> = {
  iso_week_linear: '按日历周汇总整包装日计划，按周检查备货。',
  daily_linear: '按完整计划天数分配整包装，最后两天补足余量，按日检查备货。',
}

export function isPlanModel(value: unknown): value is PlanModel {
  return PLAN_MODELS.includes(value as PlanModel)
}

export function normalizePlanModel(value: unknown): PlanModel {
  return isPlanModel(value) ? value : DEFAULT_PLAN_MODEL
}
