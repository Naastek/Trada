import { useId, useRef, useState } from 'react'
import { ListFilter } from 'lucide-react'
import { ChoiceSelectMenu, type ChoiceSelectOption } from '@trada/ui/choiceSelect'
import { FloatingPopover } from '@trada/ui/floating'

export function ColumnFilterButton({
  label,
  options,
  selectedValues,
  onChange,
  allowMultiSelect = true,
}: {
  label: string
  options: ChoiceSelectOption[]
  selectedValues: string[]
  onChange: (values: string[]) => void
  allowMultiSelect?: boolean
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverId = useId()
  const active = selectedValues.length > 0

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`pacta-filter-trigger${active ? ' pacta-filter-trigger--active' : ''}`}
        aria-label={`筛选${label}`}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <ListFilter size={13} aria-hidden="true" />
      </button>
      <FloatingPopover
        id={popoverId}
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        placement="bottom-start"
        label={`筛选${label}`}
        mobileSheet
      >
        <ChoiceSelectMenu
          label={label}
          options={options}
          selectedValues={selectedValues}
          onSelectedValuesChange={onChange}
          allowMultiSelect={allowMultiSelect}
          allLabel="全部"
          onRequestClose={() => setOpen(false)}
        />
      </FloatingPopover>
    </>
  )
}
