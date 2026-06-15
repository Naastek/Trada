import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { PLAN_MODEL_DESCRIPTIONS, PLAN_MODEL_LABELS, PLAN_MODELS, type PlanModel } from '../planModel'

export function PlanModelSelector({
  value,
  onChange,
}: {
  value: PlanModel
  saving: boolean
  onChange: (value: PlanModel) => void
}) {
  const [open, setOpen] = useState(false)
  const popoverId = useId()
  const rootRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return undefined

    function handlePointerDown(event: PointerEvent) {
      if (rootRef.current?.contains(event.target as Node)) return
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

  return (
    <aside className="plan-model-floating" aria-label="计划口径" ref={rootRef}>
      {open ? (
        <div className="plan-model-popover" id={popoverId} role="group" aria-label="计划口径选项">
          <strong className="plan-model-popover__title">计划口径 · 备齐时点</strong>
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
                >
                  <span className="plan-model-option__heading">
                    <strong>
                      {PLAN_MODEL_LABELS[model]}
                      {model === 'iso_week_linear' ? <small> 默认</small> : null}
                    </strong>
                    {selected ? <Check aria-hidden="true" size={18} /> : null}
                  </span>
                  <span>{PLAN_MODEL_DESCRIPTIONS[model]}</span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
      <button
        aria-controls={open ? popoverId : undefined}
        aria-label={`计划口径 ${PLAN_MODEL_LABELS[value]}`}
        aria-expanded={open}
        className="plan-model-floating__trigger"
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <SlidersHorizontal aria-hidden="true" size={16} />
        <span>计划口径</span>
        <strong>{PLAN_MODEL_LABELS[value]}</strong>
        {open ? <ChevronUp aria-hidden="true" size={16} /> : <ChevronDown aria-hidden="true" size={16} />}
      </button>
    </aside>
  )
}
