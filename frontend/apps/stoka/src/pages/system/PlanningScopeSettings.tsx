import { useEffect, useMemo, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, GripVertical, Save } from 'lucide-react'
import { EmptyState } from '@trada/ui/states'
import { notifyDataChanged, requestErrorMessage, requestJson } from '../../api/client'
import { Button, Checkbox, IconButton, Panel, TextAction } from '../../components/Primitives'
import { dispatchToast } from '../../components/toastEvents'
import type { AppData, Customer, Product } from '../../types'
import { activeProducts, planningCustomers, planningProducts } from '../../utils/format'
import './planningScopeSettings.css'

type EditableProductRow = {
  productId: string
  productCode: string
  productName: string
  enabled: boolean
}

type EditableCustomerRow = {
  customerId: string
  customerCode: string
  customerName: string
  enabled: boolean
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

function buildEditableProducts(allProducts: Product[]): EditableProductRow[] {
  const ready = activeProducts({ products: allProducts })
  const enabledList = planningProducts({ products: allProducts })
  const enabledIds = new Set(enabledList.map((product) => product.id))
  const disabledList = ready
    .filter((product) => !enabledIds.has(product.id))
    .sort((left, right) => left.product_code.localeCompare(right.product_code, 'en'))

  return [
    ...enabledList.map((product) => ({
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      enabled: true,
    })),
    ...disabledList.map((product) => ({
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      enabled: false,
    })),
  ]
}

function buildEditableCustomers(allCustomers: Customer[]): EditableCustomerRow[] {
  const enabledList = planningCustomers({ customers: allCustomers })
  const enabledIds = new Set(enabledList.map((customer) => customer.id))
  const disabledList = allCustomers
    .filter((customer) => !enabledIds.has(customer.id))
    .sort((left, right) => left.customer_code.localeCompare(right.customer_code, 'en'))

  return [
    ...enabledList.map((customer) => ({
      customerId: customer.id,
      customerCode: customer.customer_code,
      customerName: customer.customer_name,
      enabled: true,
    })),
    ...disabledList.map((customer) => ({
      customerId: customer.id,
      customerCode: customer.customer_code,
      customerName: customer.customer_name,
      enabled: false,
    })),
  ]
}

function PlanningProductsPanel({
  products,
  canEdit,
  onSaved,
}: {
  products: Product[]
  canEdit: boolean
  onSaved: () => Promise<void>
}) {
  const initialList = useMemo(() => buildEditableProducts(products), [products])
  const [items, setItems] = useState<EditableProductRow[]>(initialList)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const baselineEnabledIds = useMemo(
    () => initialList.filter((item) => item.enabled).map((item) => item.productId),
    [initialList],
  )
  const baselineKey = useMemo(
    () => JSON.stringify(initialList.map((item) => [item.productId, item.enabled])),
    [initialList],
  )

  useEffect(() => {
    if (saving) return
    setItems(initialList)
    setError('')
  }, [baselineKey, initialList, saving])

  const enabledIds = useMemo(
    () => items.filter((item) => item.enabled).map((item) => item.productId),
    [items],
  )
  const isDirty = useMemo(
    () => JSON.stringify(enabledIds) !== JSON.stringify(baselineEnabledIds),
    [baselineEnabledIds, enabledIds],
  )

  function toggleProduct(productId: string) {
    if (!canEdit || saving) return
    setError('')
    setMessage('')
    setItems((current) => current.map((item) => (
      item.productId === productId ? { ...item, enabled: !item.enabled } : item
    )))
  }

  function moveRow(fromIndex: number, toIndex: number) {
    if (!canEdit || saving) return
    setError('')
    setMessage('')
    setItems((current) => reorderList(current, fromIndex, toIndex))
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
      moveRow(dragIndex, index)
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
    setMessage('')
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
      setMessage('参与计划产品已保存')
      dispatchToast(`已更新参与计划产品（共 ${enabledIds.length} 个）`, 'info')
    } catch (err) {
      setError(requestErrorMessage(err, '保存参与计划产品失败'))
    } finally {
      setSaving(false)
    }
  }

  const enabledRankById = useMemo(
    () => new Map(enabledIds.map((id, index) => [id, index + 1])),
    [enabledIds],
  )

  return (
    <Panel title="参与计划产品">
      <div className="planning-scope-section">
        {error ? <div className="planning-scope-error" role="alert">{error}</div> : null}
        {message ? <p className="planning-scope-success" role="status">{message}</p> : null}

        {items.length === 0 ? (
          <EmptyState title="暂无可配置产品" />
        ) : (
          <ul className="planning-scope-list" aria-label="参与计划产品列表">
            {items.map((item, index) => {
              const rank = enabledRankById.get(item.productId) ?? null
              const isDragging = dragIndex === index
              const isDropTarget = dropIndex === index && dragIndex !== null && dragIndex !== index
              return (
                <li
                  key={item.productId}
                  onDragOver={(event) => handleRowDragOver(event, index)}
                  onDrop={(event) => handleRowDrop(event, index)}
                  onDragEnd={handleDragEnd}
                  className={[
                    'planning-scope-row',
                    !item.enabled ? 'planning-scope-row--disabled' : '',
                    isDragging ? 'planning-scope-row--dragging' : '',
                    isDropTarget ? 'planning-scope-row--drop-target' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <span className="planning-scope-row__rank">{rank ?? '-'}</span>
                  {canEdit ? (
                    <span
                      className="planning-scope-row__handle"
                      draggable={!saving}
                      onDragStart={(event) => handleHandleDragStart(event, index)}
                      onDragEnd={handleDragEnd}
                      aria-label={`拖动调整 ${item.productName} 顺序`}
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
                    className="planning-scope-row__label"
                    disabled={!canEdit || saving}
                    onClick={() => toggleProduct(item.productId)}
                  >
                    <span className="planning-scope-row__name">{item.productName}</span>
                    <span className="planning-scope-row__meta">{item.productCode}</span>
                  </button>
                  {canEdit ? (
                    <span className="planning-scope-row__actions">
                      <IconButton
                        disabled={saving || index === 0}
                        icon={<ArrowUp size={14} aria-hidden="true" />}
                        label={`将${item.productName}上移`}
                        onClick={() => moveRow(index, index - 1)}
                      />
                      <IconButton
                        disabled={saving || index === items.length - 1}
                        icon={<ArrowDown size={14} aria-hidden="true" />}
                        label={`将${item.productName}下移`}
                        onClick={() => moveRow(index, index + 1)}
                      />
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {items.length > 0 ? (
          <div className="planning-scope-footer">
            <span className="planning-scope-footer__status">
              <span>已选 {enabledIds.length} / {items.length}</span>
              {canEdit && isDirty && !saving ? <small aria-live="polite">有未保存的修改</small> : null}
            </span>
            {canEdit ? (
              <Button
                variant="primary"
                icon={<Save size={14} aria-hidden="true" />}
                disabled={!isDirty || enabledIds.length === 0 || saving}
                loading={saving}
                onClick={() => void handleSave()}
              >
                保存计划产品
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Panel>
  )
}

function PlanningCustomersPanel({
  data,
  canEdit,
  onSaved,
  onOpenCustomerSupplyProducts,
}: {
  data: AppData
  canEdit: boolean
  onSaved: () => Promise<void>
  onOpenCustomerSupplyProducts?: (customerId: string) => void
}) {
  const initialList = useMemo(() => buildEditableCustomers(data.customers), [data.customers])
  const [items, setItems] = useState<EditableCustomerRow[]>(initialList)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const activeProductIds = useMemo(
    () => new Set(activeProducts(data).map((product) => product.id)),
    [data],
  )
  const bindingCountByCustomer = useMemo(() => {
    const counts = new Map<string, number>()
    for (const binding of data.bindings) {
      if (!activeProductIds.has(binding.product_id)) continue
      counts.set(binding.customer_id, (counts.get(binding.customer_id) ?? 0) + 1)
    }
    return counts
  }, [activeProductIds, data.bindings])

  const baselineEnabledIds = useMemo(
    () => initialList.filter((item) => item.enabled).map((item) => item.customerId),
    [initialList],
  )
  const baselineKey = useMemo(
    () => JSON.stringify(initialList.map((item) => [item.customerId, item.enabled])),
    [initialList],
  )

  useEffect(() => {
    if (saving) return
    setItems(initialList)
    setError('')
  }, [baselineKey, initialList, saving])

  const enabledIds = useMemo(
    () => items.filter((item) => item.enabled).map((item) => item.customerId),
    [items],
  )
  const isDirty = useMemo(
    () => JSON.stringify(enabledIds) !== JSON.stringify(baselineEnabledIds),
    [baselineEnabledIds, enabledIds],
  )

  function toggleCustomer(customerId: string) {
    if (!canEdit || saving) return
    setError('')
    setMessage('')
    setItems((current) => current.map((item) => (
      item.customerId === customerId ? { ...item, enabled: !item.enabled } : item
    )))
  }

  function moveRow(fromIndex: number, toIndex: number) {
    if (!canEdit || saving) return
    setError('')
    setMessage('')
    setItems((current) => reorderList(current, fromIndex, toIndex))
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
      moveRow(dragIndex, index)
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
      setError('请至少勾选一个参与计划的客户')
      return
    }
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const result = await requestJson<{ calculation?: { calculationRunId?: string } }>('/api/planning-customers', {
        method: 'PUT',
        body: JSON.stringify({ customerIds: enabledIds }),
      })
      notifyDataChanged(
        result.calculation?.calculationRunId ?? `planning-customers-${Date.now()}`,
        'planning-customers',
      )
      await onSaved()
      setMessage('参与计划客户已保存')
      dispatchToast(`已更新参与计划客户（共 ${enabledIds.length} 个）`, 'info')
    } catch (err) {
      setError(requestErrorMessage(err, '保存参与计划客户失败'))
    } finally {
      setSaving(false)
    }
  }

  const enabledRankById = useMemo(
    () => new Map(enabledIds.map((id, index) => [id, index + 1])),
    [enabledIds],
  )

  return (
    <Panel title="参与计划客户">
      <div className="planning-scope-section">
        {error ? <div className="planning-scope-error" role="alert">{error}</div> : null}
        {message ? <p className="planning-scope-success" role="status">{message}</p> : null}

        {items.length === 0 ? (
          <EmptyState title="暂无可配置客户" />
        ) : (
          <ul className="planning-scope-list" aria-label="参与计划客户列表">
            {items.map((item, index) => {
              const rank = enabledRankById.get(item.customerId) ?? null
              const skuCount = bindingCountByCustomer.get(item.customerId) ?? 0
              const isDragging = dragIndex === index
              const isDropTarget = dropIndex === index && dragIndex !== null && dragIndex !== index
              return (
                <li
                  key={item.customerId}
                  onDragOver={(event) => handleRowDragOver(event, index)}
                  onDrop={(event) => handleRowDrop(event, index)}
                  onDragEnd={handleDragEnd}
                  className={[
                    'planning-scope-row',
                    !item.enabled ? 'planning-scope-row--disabled' : '',
                    isDragging ? 'planning-scope-row--dragging' : '',
                    isDropTarget ? 'planning-scope-row--drop-target' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <span className="planning-scope-row__rank">{rank ?? '-'}</span>
                  {canEdit ? (
                    <span
                      className="planning-scope-row__handle"
                      draggable={!saving}
                      onDragStart={(event) => handleHandleDragStart(event, index)}
                      onDragEnd={handleDragEnd}
                      aria-label={`拖动调整 ${item.customerName} 顺序`}
                    >
                      <GripVertical size={14} aria-hidden="true" />
                    </span>
                  ) : null}
                  {!canEdit || saving ? (
                    <Checkbox
                      checked={item.enabled}
                      disabled
                      ariaLabel={`选择 ${item.customerName} 参与计划`}
                    />
                  ) : (
                    <Checkbox
                      checked={item.enabled}
                      ariaLabel={`选择 ${item.customerName} 参与计划`}
                      onCheckedChange={() => toggleCustomer(item.customerId)}
                    />
                  )}
                  <button
                    type="button"
                    className="planning-scope-row__label"
                    disabled={!canEdit || saving}
                    onClick={() => toggleCustomer(item.customerId)}
                  >
                    <span className="planning-scope-row__name">{item.customerName}</span>
                    <span className="planning-scope-row__meta">{item.customerCode}</span>
                    <span className="planning-scope-row__meta">{skuCount} 个供应产品</span>
                  </button>
                  <span className="planning-scope-row__actions">
                    {onOpenCustomerSupplyProducts ? (
                      <TextAction
                        icon={<ArrowUpRight size={13} aria-hidden="true" />}
                        onClick={() => onOpenCustomerSupplyProducts(item.customerId)}
                      >
                        供应产品
                      </TextAction>
                    ) : null}
                    {canEdit ? (
                      <>
                        <IconButton
                          disabled={saving || index === 0}
                          icon={<ArrowUp size={14} aria-hidden="true" />}
                          label={`将${item.customerName}上移`}
                          onClick={() => moveRow(index, index - 1)}
                        />
                        <IconButton
                          disabled={saving || index === items.length - 1}
                          icon={<ArrowDown size={14} aria-hidden="true" />}
                          label={`将${item.customerName}下移`}
                          onClick={() => moveRow(index, index + 1)}
                        />
                      </>
                    ) : null}
                  </span>
                </li>
              )
            })}
          </ul>
        )}

        {items.length > 0 ? (
          <div className="planning-scope-footer">
            <span className="planning-scope-footer__status">
              <span>已选 {enabledIds.length} / {items.length}</span>
              {canEdit && isDirty && !saving ? <small aria-live="polite">有未保存的修改</small> : null}
            </span>
            {canEdit ? (
              <Button
                variant="primary"
                icon={<Save size={14} aria-hidden="true" />}
                disabled={!isDirty || enabledIds.length === 0 || saving}
                loading={saving}
                onClick={() => void handleSave()}
              >
                保存计划客户
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Panel>
  )
}

export function PlanningScopeSettings({
  data,
  reload,
  canManagePlanningProducts,
  canManagePlanningCustomers,
  onOpenCustomerSupplyProducts,
}: {
  data: AppData
  reload: () => Promise<void>
  canManagePlanningProducts: boolean
  canManagePlanningCustomers: boolean
  onOpenCustomerSupplyProducts?: (customerId: string) => void
}) {
  return (
    <div className="planning-scope-grid">
      <PlanningProductsPanel
        products={data.products}
        canEdit={canManagePlanningProducts}
        onSaved={reload}
      />
      <PlanningCustomersPanel
        data={data}
        canEdit={canManagePlanningCustomers}
        onSaved={reload}
        onOpenCustomerSupplyProducts={onOpenCustomerSupplyProducts}
      />
    </div>
  )
}
