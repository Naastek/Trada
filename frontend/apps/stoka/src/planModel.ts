export const PLAN_MODELS = ['month_start_full', 'iso_week_linear', 'daily_linear'] as const

export type PlanModel = typeof PLAN_MODELS[number]

export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'

export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  month_start_full: '月初备齐',
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export const PLAN_MODEL_DESCRIPTIONS: Record<PlanModel, string> = {
  month_start_full: '把有效计划集中到剩余窗口起点，用于判断月初一次备齐时的供货缺口和补货建议。',
  iso_week_linear: '默认口径。把有效计划按 ISO 周平均分摊，用于供货总览和补货建议。',
  daily_linear: '把有效计划按天平均分摊，用于查看更细的库存消耗、断货日期和补货建议。',
}

export function isPlanModel(value: unknown): value is PlanModel {
  return PLAN_MODELS.includes(value as PlanModel)
}

export function normalizePlanModel(value: unknown): PlanModel {
  return isPlanModel(value) ? value : DEFAULT_PLAN_MODEL
}
