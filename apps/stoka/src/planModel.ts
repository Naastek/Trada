export const PLAN_MODELS = ['month_start_full', 'iso_week_linear', 'daily_linear'] as const

export type PlanModel = typeof PLAN_MODELS[number]

export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'

export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  month_start_full: '月初备齐',
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export const PLAN_MODEL_DESCRIPTIONS: Record<PlanModel, string> = {
  month_start_full: '当月计划默认由月初库存覆盖整月计划，适合按月备货复盘。',
  iso_week_linear: '默认口径：按 ISO 周把剩余有效计划线性展开，用于供货总览和补货判断。',
  daily_linear: '按天把剩余有效计划线性展开，适合查看更细的日粒度库存消耗。',
}

export function isPlanModel(value: unknown): value is PlanModel {
  return PLAN_MODELS.includes(value as PlanModel)
}

export function normalizePlanModel(value: unknown): PlanModel {
  return isPlanModel(value) ? value : DEFAULT_PLAN_MODEL
}
