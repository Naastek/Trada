import { Field } from '@trada/ui/form'
import { ChoiceSelectControl, type ChoiceSelectOption } from '@trada/ui/choiceSelect'

export function SourceField({ label, value, sourceId, options, onChange, onSelect }: {
  label: string; value: string; sourceId?: string; options: ChoiceSelectOption[]
  onChange: (value: string) => void; onSelect: (id: string) => void
}) {
  return <div className="label-source-field">
    <Field label={label} value={value} maxLength={2000} placeholder="输入或选择" onChange={onChange} />
    <ChoiceSelectControl label={label} ariaLabel={`选择${label}资料`} selectedValues={sourceId ? [sourceId] : []} options={options} allLabel="留空" rootClassName="label-source-picker" triggerClassName="choice-select-trigger label-source-trigger" onSelectedValuesChange={values => onSelect(values[0] ?? '')} />
  </div>
}
