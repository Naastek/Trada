import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react'
import { ChevronDown, GripVertical, ListChecks, Save } from 'lucide-react'
import { FloatingAction, FloatingPopover } from '@trada/ui/floating'
import { Button, Checkbox } from './Primitives'
import { dispatchToast } from './toastEvents'
import { notifyDataChanged, requestErrorMessage, requestJson } from '../api/client'
import type { Product } from '../types'
import { activeProducts, planningProducts } from '../utils/format'
import './planningProductsControl.css'

type EditablePlanningProduct = {
  productId: string
  productCode: string
  productName: string
  specification: string
  enabled: boolean
}

function buildEditableList(allProducts: Product[]): EditablePlanningProduct[] {
  const ready = activeProducts({ products: allProducts })
  const enabledList = planningProducts({ products: allProducts })
  const enabledIds = new Set(enabledList.map((p) => p.id))
  const disabledList = ready
    .filter((p) => !enabledIds.has(p.id))
    .sort((left, right) => left.product_code.localeCompare(right.product_code, 'en'))

  return [
    ...enabledList.map((p) => ({
      productId: p.id,
      productCode: p.product_code,
      productName: p.product_name,
      specification: p.specification,
      enabled: true,
    })),
    ...disabledList.map((p) => ({
      productId: p.id,
      productCode: p.product_code,
      productName: p.product_name,
      specification: p.specification,
      enabled: false,
    })),
  ]
}

function reorderList<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= items.length || toIndex >= items.length) {
    return items
  }
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function PlanningProductsControl({
  products,
  canEdit,
  onSaved,
}: {
  products: Product[]
  canEdit: boolean
  onSaved: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<EditablePlanningProduct[]>(() => buildEditableList(products))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverId = useId()

  const initialList = useMemo(() => buildEditableList(products), [products])
  const savedEnabledCount = useMemo(
    () => initialList.filter((item) => item.enabled).length,
    [initialList],
  )

  useEffect(() => {
    if (!open) {
      setItems(initialList)
      setError('')
    }
  }, [initialList, open])

  const enabledIds = useMemo(
    () => items.filter((item) => item.enabled).map((item) => item.productId),
    [items],
  )
  const baselineEnabledIds = useMemo(
    () => initialList.filter((item) => item.enabled).map((item) => item.productId),
    [initialList],
  )
  const isDirty = useMemo(
    () => JSON.stringify(enabledIds) !== JSON.stringify(baselineEnabledIds),
    [baselineEnabledIds, enabledIds],
  )

  if (initialList.length === 0) return null

  function toggleProduct(productId: string) {
    if (!canEdit || saving) return
    setError('')
    setItems((current) => current.map((item) => (
      item.productId === productId ? { ...item, enabled: !item.enabled } : item
    )))
  }

  function handleHandleDragStart(event: DragEvent<HTMLSpanElement>, index: number) {
    if (!canEdit || saving) return
    setDragIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }

  function handleRowDragOver(event: DragEvent<HTMLLIElement>, index: number) {
    if (dragIndex === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dropIndex !== index) setDropIndex(index)
  }

  function handleRowDrop(event: DragEvent<HTMLLIElement>, index: number) {
    event.preventDefault()
    if (dragIndex !== null && dragIndex !== index) {
      setItems((current) => reorderList(current, dragIndex, index))
    }
    setDragIndex(null)
    setDropIndex(null)
  }

  function handleDragEnd() {
    setDragIndex(null)
    setDropIndex(null)
  }

  async function handleSave() {
    if (!canEdit || saving) return
    if (enabledIds.length === 0) {
      setError('请至少勾选一个参与计划的产品')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await requestJson<{ calculation?: { calculationRunId?: string } }>('/api/planning-products', {
        method: 'PUT',
        body: JSON.stringify({ productIds: enabledIds }),
      })
      notifyDataChanged(
        result.calculation?.calculationRunId ?? `planning-products-${Date.now()}`,
        'planning-products',
      )
      await onSaved()
      setOpen(false)
      dispatchToast(`已更新参与计划产品（共 ${enabledIds.length} 个），全站计划与预测已同步。`, 'info')
    } catch (err) {
      setError(requestErrorMessage(err, '保存参与计划产品设置失败'))
    } finally {
      setSaving(false)
    }
  }

  const label = `计划产品 (${savedEnabledCount})`

  return (
    <>
      <FloatingAction
        className="stoka-planning-products-trigger"
        aria-label={`参与计划产品设置，当前 ${savedEnabledCount} 个`}
        active={open}
        aria-controls={popoverId}
        aria-expanded={open}
        aria-haspopup="dialog"
        icon={
          <>
            <ListChecks aria-hidden="true" size={16} />
            <span className="stoka-plan-model-trigger__mobile" aria-hidden="true">
              {label}
              <ChevronDown size={14} />
            </span>
          </>
        }
        label={label}
        ref={triggerRef}
        title="选择参与计划的产品并调整展示顺序（全站同步生效）"
        onClick={() => setOpen((current) => !current)}
      />

      <FloatingPopover
        anchorRef={triggerRef}
        className="planning-products-popover"
        exclusiveGroup="stoka-tools"
        id={popoverId}
        label="参与计划产品及排序设置"
        open={open}
        placement="bottom-end"
        role="dialog"
        width="auto"
        onClose={() => { if (!saving) setOpen(false) }}
      >
        <div className="planning-products-popover__body">
          <div className="planning-products-popover__header">
            <strong>参与计划产品及排序</strong>
            <small>勾选并拖动左侧手柄排序，全站库存、预测、透视与计划分析同步生效。</small>
          </div>

          {error ? (
            <div className="planning-products-popover__error" role="alert">{error}</div>
          ) : null}

          <ul className="planning-products-popover__list" aria-label="产品列表">
            {items.map((item, index) => {
              const isDragging = dragIndex === index
              const isDropTarget = dropIndex === index && dragIndex !== null && dragIndex !== index
              return (
                <li
                  key={item.productId}
                  onDragOver={(event) => handleRowDragOver(event, index)}
                  onDrop={(event) => handleRowDrop(event, index)}
                  onDragEnd={handleDragEnd}
                  className={[
                    'planning-products-popover__item',
                    !item.enabled ? 'planning-products-popover__item--disabled' : '',
                    isDragging ? 'planning-products-popover__item--dragging' : '',
                    isDropTarget ? 'planning-products-popover__item--drop-target' : '',
                  ].filter(Boolean).join(' ')}
                >
                  {canEdit ? (
                    <span
                      className="planning-products-popover__handle"
                      draggable={!saving}
                      onDragStart={(event) => handleHandleDragStart(event, index)}
                      onDragEnd={handleDragEnd}
                      aria-label={`拖动调整 ${item.productName} 顺序`}
                      title="拖动调整产品顺序"
                    >
                      <GripVertical size={14} aria-hidden="true" />
                    </span>
                  ) : null}
                  {!canEdit || saving ? (
                    <Checkbox
                      checked={item.enabled}
                      disabled
                      ariaLabel={`选择 ${item.productName} 参与计划`}
                    />
                  ) : (
                    <Checkbox
                      checked={item.enabled}
                      ariaLabel={`选择 ${item.productName} 参与计划`}
                      onCheckedChange={() => toggleProduct(item.productId)}
                    />
                  )}
                  <button
                    type="button"
                    className="planning-products-popover__item-label"
                    disabled={!canEdit || saving}
                    onClick={() => toggleProduct(item.productId)}
                  >
                    <span className="planning-products-popover__item-name">{item.productName}</span>
                    <small className="planning-products-popover__item-code">{item.productCode}</small>
                  </button>
                </li>
              )
            })}
          </ul>

          {canEdit ? (
            <div className="planning-products-popover__footer">
              <span className="planning-products-popover__count">已选 {enabledIds.length} / {items.length}</span>
              <div className="planning-products-popover__actions">
                <Button disabled={saving} onClick={() => setOpen(false)}>取消</Button>
                <Button
                  variant="primary"
                  icon={<Save size={14} />}
                  disabled={!isDirty || enabledIds.length === 0 || saving}
                  loading={saving}
                  onClick={() => void handleSave()}
                >
                  保存
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </FloatingPopover>
    </>
  )
}
