import { useEffect, useMemo, useState } from 'react'
import { Check, Edit3, GripVertical, Plus, Trash2 } from 'lucide-react'
import { AppData, Customer, Product } from '../../types'
import { deleteJson, patchJson, postJson, putJson } from '../../api/client'
import { activeProducts, warehouseName } from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message } from '../../components/Primitives'

type CustomerForm = {
  id: string
  customerCode: string
  customerName: string
}

type AcceptedProductDraft = {
  productId: string
  substituteProductIds: string[]
}

function productLabel(row: Product) {
  return `${row.product_name} / ${row.product_code}`
}

function cleanProductIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const productId = String(item ?? '').trim()
    if (!productId || seen.has(productId)) continue
    seen.add(productId)
    result.push(productId)
  }
  return result
}

function productFallback(productId: string): Product {
  return {
    id: productId,
    product_code: productId,
    product_name: productId,
    product_family: '',
    specification: '',
    box_weight_kg: '',
    box_conversion_rate: '',
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
  }
}

export function CustomerCenterPage({ data, reload, title = '客户中心' }: { data: AppData; reload: () => Promise<void>; title?: string }) {
  const blankCustomer: CustomerForm = { id: '', customerCode: '', customerName: '' }
  const [selectedCustomerId, setSelectedCustomerId] = useState(data.customers[0]?.id ?? '')
  const [customerForm, setCustomerForm] = useState<CustomerForm>(blankCustomer)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null)
  const [showCustomerModal, setShowCustomerModal] = useState(false)
  const [guidedProductDrafts, setGuidedProductDrafts] = useState<AcceptedProductDraft[]>([])
  const [acceptedDrafts, setAcceptedDrafts] = useState<AcceptedProductDraft[]>([])
  const [draggedSubstitute, setDraggedSubstitute] = useState<{ productId: string; substituteProductId: string } | null>(null)
  const [message, setMessage] = useState('')
  const selectedCustomer = data.customers.find((row) => row.id === selectedCustomerId)
  const productOptions = activeProducts(data)
  const activeProductIds = new Set(productOptions.map((row) => row.id))
  const visibleBindings = data.bindings.filter((row) => activeProductIds.has(row.product_id))
  const selectedBindings = visibleBindings.filter((row) => row.customer_id === selectedCustomerId)
  const selectedBindingKey = selectedBindings
    .map((row) => `${row.product_id}:${cleanProductIds(row.substitute_product_ids).join(',')}`)
    .sort()
    .join('|')
  const selectedTemplates = data.planSplitTemplates.filter((row) => row.customerId === selectedCustomerId)
  const productById = useMemo(() => new Map(productOptions.map((row) => [row.id, row])), [productOptions])
  const productFamilies = useMemo(() => {
    const groups = new Map<string, Product[]>()
    for (const product of productOptions) {
      groups.set(product.product_family, [...(groups.get(product.product_family) ?? []), product])
    }
    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))
  }, [productOptions])
  const customerRows = useMemo(
    () => [...data.customers].sort((left, right) => left.customer_code.localeCompare(right.customer_code)),
    [data.customers],
  )

  useEffect(() => {
    setAcceptedDrafts(selectedBindings
      .map((binding) => ({
        productId: binding.product_id,
        substituteProductIds: cleanProductIds(binding.substitute_product_ids),
      }))
      .sort((left, right) => {
        const leftProduct = productById.get(left.productId)
        const rightProduct = productById.get(right.productId)
        return productLabel(leftProduct ?? productFallback(left.productId))
          .localeCompare(productLabel(rightProduct ?? productFallback(right.productId)))
      }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomerId, selectedBindingKey])

  function openCustomer(row?: Customer) {
    if (!row) {
      setEditingCustomerId(null)
      setCustomerForm(blankCustomer)
      setGuidedProductDrafts(productOptions[0]
        ? [{ productId: productOptions[0].id, substituteProductIds: [] }]
        : [])
      setShowCustomerModal(true)
      return
    }
    setEditingCustomerId(row.id)
    setCustomerForm({
      id: row.id,
      customerCode: row.customer_code,
      customerName: row.customer_name,
    })
    setShowCustomerModal(true)
  }

  async function saveCustomer(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      if (editingCustomerId) {
        await patchJson(`/api/customers/${editingCustomerId}`, customerForm)
      } else {
        if (guidedProductDrafts.length === 0) throw new Error('请至少选择一个认可产品')
        const acceptedProducts = acceptedProductsPayload(guidedProductDrafts)
        await postJson('/api/customers/guided', {
          customerName: customerForm.customerName,
          acceptedProductIds: acceptedProducts.map((row) => row.productId),
          acceptedProducts,
        })
      }
      await reload()
      setShowCustomerModal(false)
      setMessage(editingCustomerId ? '客户已更新' : '客户已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteCustomer(row: Customer) {
    setMessage('')
    if (!window.confirm(`确认彻底删除客户 ${row.customer_name}？已有计划或客户订单时会被系统拦截。`)) return
    try {
      await deleteJson(`/api/customers/${row.id}`)
      await reload()
      setSelectedCustomerId((prev) => (prev === row.id ? data.customers.find((item) => item.id !== row.id)?.id ?? '' : prev))
      setMessage('客户已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  function sameFamilyProducts(productId: string, drafts: AcceptedProductDraft[]) {
    const product = productById.get(productId)
    if (!product) return []
    const selectedIds = new Set(drafts.map((draft) => draft.productId))
    return productOptions.filter((row) =>
      row.id !== productId &&
      selectedIds.has(row.id) &&
      row.product_family === product.product_family,
    )
  }

  function normalizeDrafts(drafts: AcceptedProductDraft[]) {
    const selectedIds = new Set(drafts.map((draft) => draft.productId))
    return drafts.map((draft) => {
      const product = productById.get(draft.productId)
      const substituteProductIds = cleanProductIds(draft.substituteProductIds).filter((substituteProductId) => {
        if (substituteProductId === draft.productId || !selectedIds.has(substituteProductId)) return false
        return product && productById.get(substituteProductId)?.product_family === product.product_family
      })
      return { ...draft, substituteProductIds }
    })
  }

  function acceptedProductsPayload(drafts: AcceptedProductDraft[]) {
    return normalizeDrafts(drafts).map((draft) => ({
      productId: draft.productId,
      substituteProductIds: draft.substituteProductIds,
    }))
  }

  function toggleDraftProduct(
    productId: string,
    setDrafts: React.Dispatch<React.SetStateAction<AcceptedProductDraft[]>>,
  ) {
    setDrafts((prev) => normalizeDrafts(prev.some((draft) => draft.productId === productId)
      ? prev.filter((draft) => draft.productId !== productId)
      : [...prev, { productId, substituteProductIds: [] }]))
  }

  function toggleSubstituteProduct(
    productId: string,
    substituteProductId: string,
    setDrafts: React.Dispatch<React.SetStateAction<AcceptedProductDraft[]>>,
  ) {
    setDrafts((prev) => normalizeDrafts(prev.map((draft) => {
      if (draft.productId !== productId) return draft
      const selected = draft.substituteProductIds.includes(substituteProductId)
      return {
        ...draft,
        substituteProductIds: selected
          ? draft.substituteProductIds.filter((item) => item !== substituteProductId)
          : [...draft.substituteProductIds, substituteProductId],
      }
    })))
  }

  function moveSubstituteProduct(productId: string, draggedProductId: string, targetProductId: string) {
    if (draggedProductId === targetProductId) return
    setAcceptedDrafts((prev) => normalizeDrafts(prev.map((draft) => {
      if (draft.productId !== productId) return draft
      const next = draft.substituteProductIds.filter((item) => item !== draggedProductId)
      const targetIndex = next.indexOf(targetProductId)
      if (targetIndex < 0) return draft
      next.splice(targetIndex, 0, draggedProductId)
      return { ...draft, substituteProductIds: next }
    })))
  }

  async function saveAcceptedProducts() {
    if (!selectedCustomerId) return
    setMessage('')
    try {
      if (acceptedDrafts.length === 0) throw new Error('请至少选择一个认可产品')
      const acceptedProducts = acceptedProductsPayload(acceptedDrafts)
      await putJson(`/api/customers/${selectedCustomerId}/accepted-products`, {
        acceptedProductIds: acceptedProducts.map((row) => row.productId),
        acceptedProducts,
      })
      await reload()
      setMessage('认可产品已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  function renderProductPool(
    drafts: AcceptedProductDraft[],
    setDrafts: React.Dispatch<React.SetStateAction<AcceptedProductDraft[]>>,
  ) {
    const draftByProductId = new Map(drafts.map((draft) => [draft.productId, draft]))
    return (
      <div className="customer-product-family-stack">
        {productFamilies.map(([family, products]) => (
          <div className="customer-product-family" key={family}>
            <h3>{family}</h3>
            <div className="customer-product-grid">
              {products.map((row) => {
                const selected = Boolean(draftByProductId.get(row.id))
                return (
                  <label className={selected ? 'customer-product-card customer-product-card--selected' : 'customer-product-card'} key={row.id}>
                    <input
                      aria-label={row.product_name}
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleDraftProduct(row.id, setDrafts)}
                    />
                    <span>{row.product_name}</span>
                    <small>{row.product_code} / {row.specification}</small>
                  </label>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    )
  }

  function renderSubstitutionCard(draft: AcceptedProductDraft) {
    const product = productById.get(draft.productId) ?? productFallback(draft.productId)
    const candidates = sameFamilyProducts(draft.productId, acceptedDrafts)
    const candidateIds = new Set(candidates.map((row) => row.id))
    const orderedSubstitutes = draft.substituteProductIds.filter((productId) => candidateIds.has(productId))

    return (
      <fieldset className="substitution-card" key={draft.productId} aria-label={`${product.product_name} 替代供应`}>
        <legend>
          <span>{product.product_name}</span>
          <small>{product.product_family}</small>
        </legend>
        <div className="substitution-candidates">
          {candidates.length ? candidates.map((candidate) => (
            <label className="substitution-candidate" key={candidate.id}>
              <input
                aria-label={`${candidate.product_name} 可供${product.product_name}`}
                type="checkbox"
                checked={orderedSubstitutes.includes(candidate.id)}
                onChange={() => toggleSubstituteProduct(draft.productId, candidate.id, setAcceptedDrafts)}
              />
              <span>{candidate.product_name}</span>
            </label>
          )) : <span className="muted">无同系列已选 SKU</span>}
        </div>
        <div className="substitution-order-list">
          {orderedSubstitutes.length ? orderedSubstitutes.map((substituteProductId) => {
            const substitute = productById.get(substituteProductId) ?? productFallback(substituteProductId)
            return (
              <div
                className="substitution-order-item"
                data-testid={`substitute-${draft.productId}-${substituteProductId}`}
                draggable
                key={substituteProductId}
                onDragStart={(event) => {
                  event.dataTransfer?.setData('text/plain', substituteProductId)
                  setDraggedSubstitute({ productId: draft.productId, substituteProductId })
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  const draggedId = draggedSubstitute?.productId === draft.productId
                    ? draggedSubstitute.substituteProductId
                    : event.dataTransfer?.getData('text/plain')
                  if (draggedId) moveSubstituteProduct(draft.productId, draggedId, substituteProductId)
                  setDraggedSubstitute(null)
                }}
              >
                <GripVertical size={14} aria-hidden="true" />
                <span>{substitute.product_name}</span>
              </div>
            )
          }) : <span className="muted">未指定替代来源</span>}
        </div>
      </fieldset>
    )
  }

  return (
    <Page
      eyebrow="CUSTOMER"
      title={title}
      action={<button className="primary-button" type="button" onClick={() => openCustomer()}><Plus size={15} />新增客户</button>}
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingCustomerId ? '编辑客户' : '新增客户'} open={showCustomerModal} onClose={() => setShowCustomerModal(false)}>
          <form className="form-grid" onSubmit={(event) => void saveCustomer(event)}>
            {editingCustomerId ? (
              <Field label="客户编码" required value={customerForm.customerCode} onChange={(customerCode) => setCustomerForm({ ...customerForm, customerCode })} />
            ) : null}
            <Field label="客户名称" required value={customerForm.customerName} onChange={(customerNameValue) => setCustomerForm({ ...customerForm, customerName: customerNameValue })} />
            {!editingCustomerId ? (
              <div className="form-summary form-summary--full">
                <span>初始供应 SKU</span>
                {renderProductPool(guidedProductDrafts, setGuidedProductDrafts)}
              </div>
            ) : null}
            <div className="form-actions">
              <button className="primary-button">{editingCustomerId ? '保存客户' : '新增客户'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowCustomerModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <div className="customer-center-layout">
          <Panel title="客户" hint="选择客户后维护该客户的供应 SKU、替代供应和分摊模板">
            <div className="customer-selector-stack">
              <SelectField
                label="当前客户"
                required
                value={selectedCustomerId}
                onChange={(customerId) => setSelectedCustomerId(customerId)}
                options={data.customers.map((row) => ({ value: row.id, label: row.customer_name }))}
              />
              <div className="customer-summary-strip">
                <span>供应 SKU <strong>{selectedBindings.length}</strong></span>
                <span>替代链 <strong>{acceptedDrafts.reduce((sum, draft) => sum + draft.substituteProductIds.length, 0)}</strong></span>
                <span>模板 <strong>{selectedTemplates.length}</strong></span>
              </div>
              <DataTable
                rows={customerRows as unknown as Record<string, unknown>[]}
                columns={[
                  { key: 'name', title: '客户', render: (row) => (
                    <button className="text-action" type="button" onClick={() => setSelectedCustomerId(String(row.id))}>
                      {String(row.customer_name)}
                    </button>
                  ) },
                  { key: 'products', title: 'SKU', render: (row) => `${visibleBindings.filter((binding) => binding.customer_id === row.id).length}` },
                  { key: 'action', title: '操作', render: (row) => (
                    <span className="table-actions">
                      <button className="text-action" type="button" onClick={() => openCustomer(row as unknown as Customer)}><Edit3 size={13} />编辑</button>
                      <button className="text-action text-action--danger" type="button" onClick={() => void deleteCustomer(row as unknown as Customer)}><Trash2 size={13} />删除</button>
                    </span>
                  ) },
                ]}
              />
            </div>
          </Panel>
          <div className="customer-center-detail">
            <Panel title={selectedCustomer ? `${selectedCustomer.customer_name} 产品池` : '产品池'} hint="勾选当前正在供应给该客户的 SKU">
              {renderProductPool(acceptedDrafts, setAcceptedDrafts)}
              <div className="form-actions form-actions--inline">
                <button className="secondary-button" type="button" disabled={!selectedCustomerId} onClick={() => void saveAcceptedProducts()}><Check size={15} />保存认可产品</button>
              </div>
            </Panel>
            <Panel title="替代供应顺序" hint="每个需求 SKU 单独指定同系列供应 SKU；拖动已选项调整使用顺序">
              <div className="substitution-card-grid">
                {acceptedDrafts.length
                  ? acceptedDrafts.map((draft) => renderSubstitutionCard(draft))
                  : <div className="empty-cell">请先在产品池选择 SKU</div>}
              </div>
            </Panel>
            <Panel title={selectedCustomer ? `${selectedCustomer.customer_name} 分摊模板` : '分摊模板'} hint="模板在客户计划页的管理弹窗维护；这里仅展示当前客户可用模板">
              <DataTable
                rows={selectedTemplates as unknown as Record<string, unknown>[]}
                empty="当前客户暂无分摊模板"
                columns={[
                  { key: 'template', title: '模板', render: (row) => String(row.templateName) },
                  { key: 'warehouses', title: '大仓比例', render: (row) => (
                    (row.lines as Array<{ warehouseId: string; splitRatioPct: string }> | undefined ?? [])
                      .map((line) => `${warehouseName(data, line.warehouseId)} ${Number(line.splitRatioPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`)
                      .join(' / ')
                  ) },
                ]}
              />
            </Panel>
          </div>
        </div>
      </div>
    </Page>
  )
}
