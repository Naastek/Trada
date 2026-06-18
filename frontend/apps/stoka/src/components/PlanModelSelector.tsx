import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { PLAN_MODEL_DESCRIPTIONS, PLAN_MODEL_LABELS, PLAN_MODELS, type PlanModel } from '../planModel'
import { useFloatingLayerPosition } from './floatingLayer'

export function PlanModelSelector({
  value,
  onChange,
}: {
  value: PlanModel
  saving: boolean
  onChange: (value: PlanModel) => void
}) {
  const [open, setOpen] = useState(false)
  const [explainedModel, setExplainedModel] = useState<PlanModel | null>(null)
  const popoverId = useId()
  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const floating = useFloatingLayerPosition(open, triggerRef, popoverRef, {
    fallbackHeight: 132,
    fallbackWidth: 148,
    placement: 'top-end',
  })

  useEffect(() => {
    if (!open) return undefined

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const popover = open && typeof document !== 'undefined'
    ? createPortal(
      <div
        className="plan-model-popover"
        data-placement={floating.placement}
        id={popoverId}
        ref={popoverRef}
        role="group"
        aria-label="计划口径选项"
        style={floating.style}
      >
        <div className="plan-model-popover__options">
          {PLAN_MODELS.map((model) => {
            const selected = model === value
            return (
              <button
                aria-label={`${PLAN_MODEL_LABELS[model]}${model === 'iso_week_linear' ? ' 默认' : ''}`}
                aria-pressed={selected}
                className={selected ? 'plan-model-option plan-model-option--active' : 'plan-model-option'}
                key={model}
                type="button"
                onClick={() => {
                  onChange(model)
                  setOpen(false)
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
                    {model === 'iso_week_linear' ? <small> 默认</small> : null}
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
      </div>,
      document.body,
    )
    : null

  return (
    <aside className="plan-model-floating" aria-label="计划口径" ref={rootRef}>
      <button
        aria-controls={open ? popoverId : undefined}
        aria-label={`计划口径 ${PLAN_MODEL_LABELS[value]}`}
        aria-expanded={open}
        className="plan-model-floating__trigger"
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <SlidersHorizontal aria-hidden="true" size={14} />
        <strong>{PLAN_MODEL_LABELS[value]}</strong>
        {open ? <ChevronUp aria-hidden="true" size={13} /> : <ChevronDown aria-hidden="true" size={13} />}
      </button>
      {popover}
    </aside>
  )
}
