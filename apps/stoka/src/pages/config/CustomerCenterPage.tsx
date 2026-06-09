import { useEffect, useMemo, useState } from 'react'
import { Check, Edit3, Plus, Trash2 } from 'lucide-react'
import { AppData, Customer, Product } from '../../types'
import { deleteJson, patchJson, postJson, putJson } from '../../api/client'
import { activeProducts, customerName, productName, warehouseName } from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message } from '../../components/Primitives'

type CustomerForm = {
  id: string
  customerCode: string
  customerName: string
}

type AcceptedProductDraft = {
  productId: string
  isSubstitutable: boolean
  substitutionPriority: number
}

function bindingSubstitutionPriority(value: unknown, fallback: number) {
  const parsed = Number(value ?? fallback)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

function productLabel(row: Product) {
  return `${row.product_name} / ${row.product_code}`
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
  const [bindingProductId, setBindingProductId] = useState('')
  const [guidedProductDrafts, setGuidedProductDrafts] = useState<AcceptedProductDraft[]>([])
  const [acceptedDrafts, setAcceptedDrafts] = useState<AcceptedProductDraft[]>([])
  const [message, setMessage] = useState('')
  const selectedCustomer = data.customers.find((row) => row.id === selectedCustomerId)
  const productOptions = activeProducts(data)
  const activeProductIds = new Set(productOptions.map((row) => row.id))
  const visibleBindings = data.bindings.filter((row) => activeProductIds.has(row.product_id))
  const selectedBindings = visibleBindings.filter((row) => row.customer_id === selectedCustomerId)
  const selectedProductIds = new Set(selectedBindings.map((row) => row.product_id))
  const selectedBindingKey = selectedBindings
    .map((row) => `${row.product_id}:${row.is_substitutable ? '1' : '0'}:${row.substitution_priority ?? 1}`)
    .sort()
    .join('|')
  const bindableProducts = productOptions.filter((row) => !selectedProductIds.has(row.id))
  const selectedTemplates = data.planSplitTemplates.filter((row) => row.customerId === selectedCustomerId)
  const productById = useMemo(() => new Map(productOptions.map((row) => [row.id, row])), [productOptions])
  const acceptedDraftByProductId = useMemo(() => new Map(acceptedDrafts.map((row) => [row.productId, row])), [acceptedDrafts])
  const guidedDraftByProductId = useMemo(() => new Map(guidedProductDrafts.map((row) => [row.productId, row])), [guidedProductDrafts])
  const customerRows = useMemo(
    () => [...data.customers].sort((left, right) => left.customer_code.localeCompare(right.customer_code)),
    [data.customers],
  )

  useEffect(() => {
    setAcceptedDrafts(selectedBindings
      .map((binding, index) => ({
        productId: binding.product_id,
        isSubstitutable: Boolean(binding.is_substitutable),
        substitutionPriority: bindingSubstitutionPriority(binding.substitution_priority, index + 1),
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
        ? [{ productId: productOptions[0].id, isSubstitutable: false, substitutionPriority: 1 }]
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

  async function bindProduct() {
    if (!selectedCustomerId || !bindingProductId) return
    setMessage('')
    try {
      await postJson('/api/product-customer-bindings', {
        customerId: selectedCustomerId,
        productId: bindingProductId,
        isSubstitutable: false,
        substitutionPriority: selectedBindings.length + 1,
      })
      await reload()
      setBindingProductId('')
      setMessage('供应 SKU 已添加')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '添加失败')
    }
  }

  function hasSameFamilyPeer(productId: string, drafts: AcceptedProductDraft[]) {
    const product = productById.get(productId)
    if (!product) return false
    return drafts.some((draft) => {
      if (draft.productId === productId) return false
      return productById.get(draft.productId)?.product_family === product.product_family
    })
  }

  function acceptedProductsPayload(drafts: AcceptedProductDraft[]) {
    return drafts.map((draft, index) => ({
      productId: draft.productId,
      isSubstitutable: hasSameFamilyPeer(draft.productId, drafts) ? draft.isSubstitutable : false,
      substitutionPriority: bindingSubstitutionPriority(draft.substitutionPriority, index + 1),
    }))
  }

  function toggleDraftProduct(
    productId: string,
    setDrafts: React.Dispatch<React.SetStateAction<AcceptedProductDraft[]>>,
  ) {
    setDrafts((prev) => prev.some((draft) => draft.productId === productId)
      ? prev.filter((draft) => draft.productId !== productId)
      : [...prev, { productId, isSubstitutable: false, substitutionPriority: prev.length + 1 }])
  }

  function updateDraftProduct(
    productId: string,
    patch: Partial<Omit<AcceptedProductDraft, 'productId'>>,
    setDrafts: React.Dispatch<React.SetStateAction<AcceptedProductDraft[]>>,
  ) {
    setDrafts((prev) => prev.map((draft) => draft.productId === productId ? { ...draft, ...patch } : draft))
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

  async function removeBinding(bindingId: string) {
    setMessage('')
    if (!window.confirm('确认删除这条客户供应 SKU？')) return
    try {
      await deleteJson(`/api/product-customer-bindings/${bindingId}`)
      await reload()
      setMessage('供应 SKU 已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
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
                <span>认可产品</span>
                <div className="choice-grid">
                  {productOptions.map((row) => {
                    const draft = guidedDraftByProductId.get(row.id)
                    const selected = Boolean(draft)
                    const canSubstitute = selected && hasSameFamilyPeer(row.id, guidedProductDrafts)
                    return (
                      <div className="choice-row choice-row--stacked" key={row.id}>
                        <label className="choice-inline">
                          <input
                            aria-label={row.product_name}
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleDraftProduct(row.id, setGuidedProductDrafts)}
                          />
                          <span>{row.product_name}</span>
                          <small>{row.product_family}</small>
                        </label>
                        {selected ? (
                          <div className="choice-subcontrols">
                            <label className="field field--checkbox">
                              <span>可替代</span>
                              <input
                                aria-label={`${row.product_name} 可替代`}
                                type="checkbox"
                                disabled={!canSubstitute}
                                checked={canSubstitute && Boolean(draft?.isSubstitutable)}
                                onChange={(event) => updateDraftProduct(row.id, { isSubstitutable: event.target.checked }, setGuidedProductDrafts)}
                              />
                            </label>
                            <label className="field">
                              <span>优先级</span>
                              <input
                                aria-label={`${row.product_name} 替代优先级`}
                                type="number"
                                min="1"
                                value={draft?.substitutionPriority ?? 1}
                                onChange={(event) => updateDraftProduct(row.id, { substitutionPriority: bindingSubstitutionPriority(event.target.value, 1) }, setGuidedProductDrafts)}
                              />
                            </label>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : null}
            <div className="form-actions">
              <button className="primary-button">{editingCustomerId ? '保存客户' : '新增客户'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowCustomerModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Panel title="操作客户" hint="选择客户后，下方只维护该客户的供应 SKU 和分摊模板信息">
          <div className="form-grid form-grid--compact">
            <SelectField
              label="客户"
              required
              value={selectedCustomerId}
              onChange={(customerId) => {
                setSelectedCustomerId(customerId)
                setBindingProductId('')
              }}
              options={data.customers.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <div className="form-summary">
              供应 SKU：<strong>{selectedBindings.length}</strong>
              <span>分摊模板：{selectedTemplates.length}</span>
            </div>
          </div>
        </Panel>
        <Panel title="客户列表" hint="客户计划和客户订单已直接拆到港口大仓，不再维护客户配送中心映射">
          <DataTable
            rows={customerRows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'code', title: '编码', render: (row) => String(row.customer_code) },
              { key: 'name', title: '客户', render: (row) => String(row.customer_name) },
              { key: 'products', title: '供应 SKU', render: (row) => `${visibleBindings.filter((binding) => binding.customer_id === row.id).length} 个` },
              { key: 'templates', title: '分摊模板', render: (row) => `${data.planSplitTemplates.filter((template) => template.customerId === row.id).length} 个` },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openCustomer(row as unknown as Customer)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void deleteCustomer(row as unknown as Customer)}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]}
          />
        </Panel>
        <Panel title={selectedCustomer ? `${selectedCustomer.customer_name} 供应 SKU` : '供应 SKU'} hint="客户只能录入当前供应的 SKU；替代设置只在客户已选的同系列 SKU 内生效">
          <div className="choice-grid choice-grid--products">
            {productOptions.map((row) => {
              const draft = acceptedDraftByProductId.get(row.id)
              const selected = Boolean(draft)
              const canSubstitute = selected && hasSameFamilyPeer(row.id, acceptedDrafts)
              return (
                <div className="choice-row choice-row--stacked" key={row.id}>
                  <label className="choice-inline">
                    <input
                      aria-label={row.product_name}
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleDraftProduct(row.id, setAcceptedDrafts)}
                    />
                    <span>{row.product_name}</span>
                    <small>{row.product_family}</small>
                  </label>
                  {selected ? (
                    <div className="choice-subcontrols">
                      <label className="field field--checkbox">
                        <span>可替代</span>
                        <input
                          aria-label={`${row.product_name} 可替代`}
                          type="checkbox"
                          disabled={!canSubstitute}
                          checked={canSubstitute && Boolean(draft?.isSubstitutable)}
                          onChange={(event) => updateDraftProduct(row.id, { isSubstitutable: event.target.checked }, setAcceptedDrafts)}
                        />
                      </label>
                      <label className="field">
                        <span>优先级</span>
                        <input
                          aria-label={`${row.product_name} 替代优先级`}
                          type="number"
                          min="1"
                          value={draft?.substitutionPriority ?? 1}
                          onChange={(event) => updateDraftProduct(row.id, { substitutionPriority: bindingSubstitutionPriority(event.target.value, 1) }, setAcceptedDrafts)}
                        />
                      </label>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
          <div className="form-actions form-actions--inline">
            <button className="secondary-button" type="button" disabled={!selectedCustomerId} onClick={() => void saveAcceptedProducts()}><Check size={15} />保存认可产品</button>
          </div>
          <div className="form-grid form-grid--compact">
            <SelectField
              label="新增供应 SKU"
              value={bindingProductId}
              onChange={(productIdValue) => setBindingProductId(productIdValue)}
              options={bindableProducts.map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
            />
            <div className="form-actions">
              <button className="secondary-button" type="button" disabled={!bindingProductId} onClick={() => void bindProduct()}><Plus size={15} />添加供应 SKU</button>
            </div>
          </div>
          <DataTable
            rows={selectedBindings as unknown as Record<string, unknown>[]}
            empty="当前客户暂无供应 SKU"
            columns={[
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customer_id)) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.product_id)) },
              { key: 'substitute', title: '可替代', render: (row) => row.is_substitutable ? '是' : '-' },
              { key: 'priority', title: '优先级', render: (row) => String(row.substitution_priority ?? 1) },
              { key: 'action', title: '操作', render: (row) => (
                <button className="text-action text-action--danger" type="button" onClick={() => void removeBinding(String(row.id))}><Trash2 size={13} />删除</button>
              ) },
            ]}
          />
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
    </Page>
  )
}
