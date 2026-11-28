import { useMemo, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react'
import { Checkbox } from '../checkbox'
import { Button } from '../controls'
import { FieldFrame } from '../form'
import { Modal, ModalActions } from '../surfaces'
import {
  MAX_RESIZABLE_COLUMN_WIDTH,
  MIN_RESIZABLE_COLUMN_WIDTH,
  type TableColumnPreference,
  type TableColumnSettingsState,
} from './tableModel'

export interface TableColumnSettingsColumn {
  key: string
  label: string
  group?: string
  /** Identity columns stay visible even when a group is hidden. */
  required?: boolean
  pixelWidth?: number
  pinned?: boolean
}

export interface TableColumnSettingsProps {
  open: boolean
  onClose: () => void
  columns: readonly TableColumnSettingsColumn[]
  value?: TableColumnSettingsState
  onChange: (next: TableColumnSettingsState) => void
  title?: string
}

function visibleFor(column: TableColumnSettingsColumn, preference?: TableColumnPreference): boolean {
  return column.required || preference?.visible !== false
}

function normalizeOrder(columns: readonly TableColumnSettingsColumn[], order?: readonly string[]): string[] {
  const known = new Set(columns.map((column) => column.key))
  const ordered = (order ?? []).filter((key) => known.has(key))
  return [...ordered, ...columns.map((column) => column.key).filter((key) => !ordered.includes(key))]
}

function moveItem(items: readonly string[], fromIndex: number, toIndex: number): string[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) {
    return [...items]
  }
  const next = [...items]
  const [item] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, item)
  return next
}

/** Shared column visibility, pinning, width and drag-reorder settings dialog. */
export function TableColumnSettings({
  open,
  onClose,
  columns,
  value,
  onChange,
  title = '列设置',
}: TableColumnSettingsProps) {
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null)
  const byKey = useMemo(() => new Map(columns.map((column) => [column.key, column])), [columns])
  const order = normalizeOrder(columns, value?.order)
  const orderedColumns = order
    .map((key) => byKey.get(key))
    .filter((column): column is TableColumnSettingsColumn => Boolean(column))
  const preferences = value?.columns ?? {}

  const update = (nextOrder = order, nextColumns = preferences) => onChange({ order: nextOrder, columns: nextColumns })
  const updatePreference = (key: string, patch: TableColumnPreference) => update(order, {
    ...preferences,
    [key]: { ...preferences[key], ...patch },
  })
  const updateGroupVisibility = (groupColumns: readonly TableColumnSettingsColumn[], visible: boolean) => {
    const next = { ...preferences }
    for (const column of groupColumns) {
      if (!column.required) next[column.key] = { ...next[column.key], visible }
    }
    update(order, next)
  }
  const reorder = (fromKey: string, toKey: string) => update(moveItem(order, order.indexOf(fromKey), order.indexOf(toKey)))

  const grouped = new Map<string, TableColumnSettingsColumn[]>()
  for (const column of orderedColumns) {
    const group = column.group ?? '未分组'
    grouped.set(group, [...(grouped.get(group) ?? []), column])
  }

  return (
    <Modal className="trada-table-column-settings" mobilePresentation="sheet" open={open} title={title} onClose={onClose}>
      <div className="trada-table-column-settings__grid">
        {[...grouped.entries()].map(([group, groupColumns]) => {
          const optionalColumns = groupColumns.filter((column) => !column.required)
          const groupVisible = optionalColumns.length === 0 || optionalColumns.every((column) => visibleFor(column, preferences[column.key]))
          return (
            <section className="trada-table-column-settings__group" key={group}>
              <div className="trada-table-column-settings__group-title">
                <span>{group}</span>
                {optionalColumns.length > 0 ? (
                  <Checkbox
                    ariaLabel={`显示${group}字段组`}
                    checked={groupVisible}
                    size="compact"
                    onCheckedChange={(checked) => updateGroupVisibility(optionalColumns, checked)}
                  >
                    显示字段组
                  </Checkbox>
                ) : null}
              </div>
              {groupColumns.map((column) => {
                const index = order.indexOf(column.key)
                const preference = preferences[column.key]
                const width = preference?.pixelWidth ?? column.pixelWidth ?? 136
                return (
                  <div
                    className={[
                      'trada-table-column-settings__row',
                      draggingKey === column.key ? 'trada-table-column-settings__row--dragging' : undefined,
                      dropTargetKey === column.key ? 'trada-table-column-settings__row--drop-target' : undefined,
                    ].filter(Boolean).join(' ')}
                    draggable
                    key={column.key}
                    onDragEnd={() => {
                      setDraggingKey(null)
                      setDropTargetKey(null)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      if (draggingKey && draggingKey !== column.key) setDropTargetKey(column.key)
                    }}
                    onDragStart={(event: DragEvent<HTMLDivElement>) => {
                      setDraggingKey(column.key)
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', column.key)
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      const fromKey = draggingKey ?? event.dataTransfer.getData('text/plain')
                      if (fromKey) reorder(fromKey, column.key)
                      setDraggingKey(null)
                      setDropTargetKey(null)
                    }}
                  >
                    <Checkbox
                      ariaLabel={`显示${column.label}`}
                      checked={visibleFor(column, preference)}
                      disabled={column.required}
                      size="compact"
                      onCheckedChange={(visible) => updatePreference(column.key, { visible })}
                    >
                      <span className="trada-table-column-settings__label">
                        <GripVertical aria-hidden="true" size={14} />
                        {column.label}
                      </span>
                    </Checkbox>
                    <Checkbox
                      ariaLabel={`固定${column.label}`}
                      checked={preference?.pinned ?? column.pinned ?? false}
                      size="compact"
                      onCheckedChange={(pinned) => updatePreference(column.key, { pinned })}
                    >
                      固定
                    </Checkbox>
                    <FieldFrame className="trada-table-column-settings__width">
                      <span className="sr-only">{column.label}列宽</span>
                      <input
                        aria-label={`${column.label}列宽`}
                        max={MAX_RESIZABLE_COLUMN_WIDTH}
                        min={MIN_RESIZABLE_COLUMN_WIDTH}
                        type="number"
                        value={width}
                        onChange={(event) => {
                          const nextWidth = Number(event.target.value)
                          if (!Number.isFinite(nextWidth)) return
                          updatePreference(column.key, {
                            pixelWidth: Math.max(MIN_RESIZABLE_COLUMN_WIDTH, Math.min(MAX_RESIZABLE_COLUMN_WIDTH, Math.round(nextWidth))),
                          })
                        }}
                      />
                    </FieldFrame>
                    <Button disabled={index === 0} onClick={() => update(moveItem(order, index, index - 1))}>
                      <ArrowUp aria-hidden="true" size={14} />
                      上移
                    </Button>
                    <Button disabled={index === order.length - 1} onClick={() => update(moveItem(order, index, index + 1))}>
                      <ArrowDown aria-hidden="true" size={14} />
                      下移
                    </Button>
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      <ModalActions align="end" className="trada-table-column-settings__actions">
        <Button onClick={() => onChange({ order: columns.map((column) => column.key), columns: {} })}>
          <RotateCcw aria-hidden="true" size={15} />
          恢复完整默认列
        </Button>
        <Button variant="primary" onClick={onClose}>完成</Button>
      </ModalActions>
    </Modal>
  )
}
