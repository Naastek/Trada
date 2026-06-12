import { SlidersHorizontal } from 'lucide-react'
import { PLAN_MODEL_DESCRIPTIONS, PLAN_MODEL_LABELS, PLAN_MODELS, type PlanModel } from '../planModel'
import { SegmentedControl } from './SegmentedControl'

export function PlanModelSelector({
  value,
  saving,
  onChange,
}: {
  value: PlanModel
  saving: boolean
  onChange: (value: PlanModel) => void
}) {
  return (
    <aside className="plan-model-floating" aria-label="计划口径">
      <span className="plan-model-floating__label">
        <SlidersHorizontal aria-hidden="true" size={15} />
        <span>计划口径</span>
      </span>
      <SegmentedControl
        label="计划口径"
        value={value}
        orientation="vertical"
        options={PLAN_MODELS.map((model) => ({
          value: model,
          label: PLAN_MODEL_LABELS[model],
          description: PLAN_MODEL_DESCRIPTIONS[model],
        }))}
        onChange={(nextValue) => onChange(nextValue as PlanModel)}
      />
      <span aria-hidden={!saving} aria-live={saving ? 'polite' : 'off'} className="plan-model-floating__saving">
        {saving ? '保存中' : null}
      </span>
    </aside>
  )
}
