export const PLAN_MODELS = ['month_start_full', 'iso_week_linear', 'daily_linear'] as const

export type PlanModel = typeof PLAN_MODELS[number]

export const DEFAULT_PLAN_MODEL: PlanModel = 'iso_week_linear'

export const PLAN_MODEL_LABELS: Record<PlanModel, string> = {
  month_start_full: '月初备齐',
  iso_week_linear: '周线性',
  daily_linear: '日线性',
}

export const PLAN_MODEL_DESCRIPTIONS: Record<PlanModel, string> = {
  month_start_full: '按月汇总计划需求，要求每月 1 日前备齐当月全部计划库存。',
  iso_week_linear: '按 ISO 周拆分计划需求，要求每个周一前备齐本周应供应份额。',
  daily_linear: '按有效天数平均拆分计划需求，要求每天开始前备齐当天应供应份额。',
}

export function isPlanModel(value: unknown): value is PlanModel {
  return PLAN_MODELS.includes(value as PlanModel)
}

export function normalizePlanModel(value: unknown): PlanModel {
  return isPlanModel(value) ? value : DEFAULT_PLAN_MODEL
}
