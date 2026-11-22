import { useContext, useEffect, useRef } from 'react'
import { Button, ComboBox, ComboBoxStateContext, Input, Label, ListBox, ListBoxItem, Popover, Text } from 'react-aria-components'
import { ChevronDown } from 'lucide-react'
import { matchesSearchQuery } from './folioTable'

type GroupOption = { id: string; label: string; disabled?: boolean }
const emptyGroup = { id: '', label: '不关联' }

function GroupInput({ openOnMount }: { openOnMount: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const opened = useRef(false)
  const state = useContext(ComboBoxStateContext)
  useEffect(() => {
    if (!openOnMount || opened.current || !state) return
    const frame = requestAnimationFrame(() => {
      opened.current = true
      input.current?.focus()
      state.open(null, 'manual')
    })
    return () => cancelAnimationFrame(frame)
  }, [openOnMount, state])
  return <Input ref={input} placeholder="搜索集团名称或编号" />
}

export function FolioGroupComboBox({ options, value, disabled, error, openOnMount = false, onChange }: {
  options: GroupOption[]
  value: unknown
  disabled: boolean
  error?: string
  openOnMount?: boolean
  onChange: (value: string[]) => void
}) {
  const selected = Array.isArray(value) && typeof value[0] === 'string' ? value[0] : ''
  const items = options.some(option => option.id === selected) || !selected
    ? options
    : [...options, { id: selected, label: '关联资料已失效', disabled: true }]
  return <ComboBox
    className="field folio-group-picker"
    defaultItems={[emptyGroup, ...items]}
    defaultFilter={(label, query) => matchesSearchQuery(query, label)}
    selectedKey={selected}
    onSelectionChange={key => { if (key !== null) onChange(key === '' ? [] : [String(key)]) }}
    disabledKeys={items.filter(item => item.disabled).map(item => item.id)}
    menuTrigger="focus"
    allowsEmptyCollection
    isDisabled={disabled}
    isInvalid={Boolean(error)}
  >
    <Label className="folio-cell-label">所属集团</Label>
    <div className="folio-group-picker__input">
      <GroupInput openOnMount={openOnMount && !disabled} />
      <Button aria-label="展开所属集团"><ChevronDown size={16} /></Button>
    </div>
    {error ? <Text slot="errorMessage" className="inline-error">{error}</Text> : null}
    <Popover className="folio-group-options">
      <ListBox<GroupOption> renderEmptyState={() => '没有匹配的集团'}>
        {item => <ListBoxItem id={item.id} textValue={item.label}>{item.label}</ListBoxItem>}
      </ListBox>
    </Popover>
  </ComboBox>
}
