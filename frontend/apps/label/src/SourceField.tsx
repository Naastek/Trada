import { useEffect, useRef, useState } from 'react'
import { Field } from '@trada/ui/form'
import { ChoiceSelectControl, type ChoiceSelectOption } from '@trada/ui/choiceSelect'

export function SourceField({ label, value, sourceId, options, onChange, onSelect }: {
  label: string; value: string; sourceId?: string; options: ChoiceSelectOption[]
  onChange: (value: string) => void; onSelect: (id: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    let frame = 0
    const focusSelection = () => {
      const id = root.current?.querySelector('[aria-controls]')?.getAttribute('aria-controls')
      const popup = id ? document.getElementById(id) : null
      if (!popup || getComputedStyle(popup).visibility === 'hidden') {
        frame = requestAnimationFrame(focusSelection)
        return
      }
      const option = popup.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        ?? popup.querySelector<HTMLElement>('button:not(:disabled)')
      option?.focus({ preventScroll: true })
    }
    frame = requestAnimationFrame(focusSelection)
    return () => cancelAnimationFrame(frame)
  }, [open])
  return <div ref={root} className="label-source-field">
    <Field label={label} value={value} maxLength={2000} placeholder="输入或选择" onChange={onChange} />
    <ChoiceSelectControl onOpenChange={setOpen} label={label} ariaLabel={`选择${label}资料`} selectedValues={sourceId ? [sourceId] : []} options={options} allLabel="留空" rootClassName="label-source-picker" triggerClassName="choice-select-trigger label-source-trigger" onSelectedValuesChange={values => onSelect(values[0] ?? '')} />
  </div>
}
