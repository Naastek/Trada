export const PLAN_MODELS = ['month_start_full', 'iso_week_linear', 'daily_linear'] as const

export type PlanModel = typeof PLAN_MODELS[number]

export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'

export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  month_start_full: '月初备齐',
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export function isPlanModel(value: unknown): value is PlanModel {
  return PLAN_MODELS.includes(value as PlanModel)
}

export function normalizePlanModel(value: unknown): PlanModel {
  return isPlanModel(value) ? value : DEFAULT_PLAN_MODEL
}
