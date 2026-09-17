import { useId, useRef, useState } from 'react'
import { Check, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { FloatingAction, FloatingPopover } from '@trada/ui/floating'
import { PLAN_MODEL_DESCRIPTIONS, PLAN_MODEL_LABELS, PLAN_MODELS, type PlanModel } from '../planModel'

export function PlanModelSelector({
  value,
  onChange,
}: {
  value: PlanModel
  onChange: (value: PlanModel) => void
}) {
  const [open, setOpen] = useState(false)
  const [explainedModel, setExplainedModel] = useState<PlanModel | null>(null)
  const [openedFromKeyboard, setOpenedFromKeyboard] = useState(false)
  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closePopover = () => {
    setOpen(false)
    setOpenedFromKeyboard(false)
  }
  return (
    <>
      <FloatingAction
        className="stoka-plan-model-trigger"
        aria-label={`计划口径：${PLAN_MODEL_LABELS[value]}`}
        active={open}
        aria-controls={popoverId}
        aria-expanded={open}
        aria-haspopup="menu"
        icon={<><SlidersHorizontal aria-hidden="true" size={16} /><span className="stoka-plan-model-trigger__mobile" aria-hidden="true">口径：{PLAN_MODEL_LABELS[value]}<ChevronDown size={14} /></span></>}
        label={`计划口径：${PLAN_MODEL_LABELS[value]}`}
        ref={triggerRef}
        title={`计划口径：${PLAN_MODEL_LABELS[value]}`}
        onClick={(event) => {
          setOpenedFromKeyboard(event.detail === 0)
          setOpen((current) => !current)
        }}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return
          event.preventDefault()
          setOpenedFromKeyboard(true)
          setOpen(true)
        }}
      />
      <FloatingPopover
        anchorRef={triggerRef}
        exclusiveGroup="stoka-tools"
        id={popoverId}
        initialFocus={openedFromKeyboard}
        label="计划口径选项"
        open={open}
        placement="bottom-end"
        role="menu"
        width={192}
        onClose={closePopover}
      >
        <div className="plan-model-popover__options">
          {PLAN_MODELS.map((model) => {
            const selected = model === value
            return (
              <button
                aria-label={PLAN_MODEL_LABELS[model]}
                aria-checked={selected}
                className={selected ? 'plan-model-option plan-model-option--active' : 'plan-model-option'}
                key={model}
                role="menuitemradio"
                type="button"
                onClick={() => {
                  onChange(model)
                  closePopover()
                }}
                onBlur={() => setExplainedModel((current) => (current === model ? null : current))}
                onFocus={() => setExplainedModel(model)}
                onMouseEnter={() => setExplainedModel(model)}
                onMouseLeave={() => setExplainedModel((current) => (current === model ? null : current))}
              >
                <span className="plan-model-option__heading">
                  <span className="plan-model-option__check-slot" aria-hidden="true" />
                  <strong>
                    {PLAN_MODEL_LABELS[model]}
                  </strong>
                  <span className="plan-model-option__check-slot" aria-hidden="true">
                    {selected ? <Check aria-hidden="true" size={14} /> : null}
                  </span>
                </span>
                {explainedModel === model ? (
                  <span className="plan-model-option__tooltip" role="tooltip">
                    {PLAN_MODEL_DESCRIPTIONS[model]}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </FloatingPopover>
    </>
  )
}
