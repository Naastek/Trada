import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Edit3, GripVertical, Info, Plus, Trash2 } from 'lucide-react'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { AppData, Customer, Product } from '../../types'
import { deleteJson, patchJson, postJson, putJson } from '../../api/client'
import { activeProducts, warehouseName } from '../../utils/format'
import {
  Button,
  Checkbox,
  DataTable,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  Message,
  Modal,
  Panel,
  SearchField,
  Stack,
  TableActions,
  TextAction,
} from '../../components/Primitives'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import './customerCenter.css'

type CustomerForm = {
  id: string
  customerName: string
}

type AcceptedProductDraft = {
  productId: string
  substituteProductIds: string[]
}

const CUSTOMER_SECTIONS = ['supply-products', 'priorities', 'templates'] as const
type CustomerSection = (typeof CUSTOMER_SECTIONS)[number]

function readCustomerSection(search?: string): CustomerSection {
  return readAllowedSearchParam('customerSection', CUSTOMER_SECTIONS, search) ?? 'supply-products'
}

function readCustomerId(search?: string): string {
  return new URLSearchParams(search ?? window.location.search).get('customerId')?.trim() ?? ''
}

function draftKey(drafts: AcceptedProductDraft[]) {
  return drafts
    .map((draft) => `${draft.productId}:${cleanProductIds(draft.substituteProductIds).join(',')}`)
    .sort()
    .join('|')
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

function customerInitial(name: string) {
  return Array.from(name.trim())[0] ?? '客'
}

const supplyPriorityHelp = '客户计划选择这个产品时，系统先使用主要产品库存；主要产品不足时，才按下面顺序使用备选产品库存。'

export function CustomerCenterPage({ data, reload, title = '客户中心' }: { data: AppData; reload: () => Promise<void>; title?: string }) {
  const blankCustomer: CustomerForm = { id: '', customerName: '' }
  const [selectedCustomerId, setSelectedCustomerId] = useState(() => {
    const requestedCustomerId = readCustomerId()
    return data.customers.some((row) => row.id === requestedCustomerId) ? requestedCustomerId : data.customers[0]?.id ?? ''
  })
  const [activeSection, setActiveSection] = useState<CustomerSection>(() => readCustomerSection())
  const [customerForm, setCustomerForm] = useState<CustomerForm>(blankCustomer)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null)
  const [showCustomerModal, setShowCustomerModal] = useState(false)
  const [guidedProductDrafts, setGuidedProductDrafts] = useState<AcceptedProductDraft[]>([])
  const [acceptedDrafts, setAcceptedDrafts] = useState<AcceptedProductDraft[]>([])
  const [draggedSubstitute, setDraggedSubstitute] = useState<{ productId: string; substituteProductId: string } | null>(null)
  const [customerSearch, setCustomerSearch] = useState('')
  const [message, setMessage] = useState('')
  const [savingAcceptedProducts, setSavingAcceptedProducts] = useState(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const selectedCustomer = data.customers.find((row) => row.id === selectedCustomerId)
  const productOptions = activeProducts(data)
  const activeProductIds = new Set(productOptions.map((row) => row.id))
  const visibleBindings = data.bindings.filter((row) => activeProductIds.has(row.product_id))
  const selectedBindings = visibleBindings.filter((row) => row.customer_id === selectedCustomerId)
  const selectedBindingKey = selectedBindings
    .map((row) => `${row.product_id}:${cleanProductIds(row.substitute_product_ids).join(',')}`)
    .sort()
    .join('|')
  const hasUnsavedAcceptedProducts = draftKey(acceptedDrafts) !== selectedBindingKey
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
    () => [...data.customers].sort((left, right) => left.customer_name.localeCompare(right.customer_name, 'zh-Hans-CN')),
    [data.customers],
  )
  const filteredCustomerRows = useMemo(() => {
    const query = customerSearch.trim().toLowerCase()
    if (!query) return customerRows
    return customerRows.filter((row) => row.customer_name.toLowerCase().includes(query))
  }, [customerRows, customerSearch])

  useEffect(() => {
    if (data.customers.some((row) => row.id === selectedCustomerId)) return
    setSelectedCustomerId(data.customers[0]?.id ?? '')
  }, [data.customers, selectedCustomerId])

  useEffect(() => {
    replaceSearchParams({
      customerId: selectedCustomerId || null,
      customerSection: activeSection,
    })
  }, [activeSection, selectedCustomerId])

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

  const requestCustomerSelection = useCallback(async (nextCustomerId: string, nextSection = activeSection) => {
    if (nextCustomerId === selectedCustomerId) {
      setActiveSection(nextSection)
      return
    }

    if (hasUnsavedAcceptedProducts) {
      const confirmed = await confirm({
        title: '放弃未保存的客户配置？',
        message: '当前客户的供应产品或备选顺序尚未保存。切换客户后，这些修改会丢失。',
        confirmLabel: '放弃并切换',
      })
      if (!confirmed) {
        replaceSearchParams({ customerId: selectedCustomerId || null, customerSection: activeSection })
        return
      }
    }

    setSelectedCustomerId(nextCustomerId)
    setActiveSection(nextSection)
  }, [activeSection, confirm, hasUnsavedAcceptedProducts, selectedCustomerId])

  useEffect(() => {
    const onPopState = () => {
      const requestedCustomerId = readCustomerId()
      const nextCustomerId = data.customers.some((row) => row.id === requestedCustomerId)
        ? requestedCustomerId
        : data.customers[0]?.id ?? ''
      void requestCustomerSelection(nextCustomerId, readCustomerSection())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [data.customers, requestCustomerSelection])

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
      customerName: row.customer_name,
    })
    setShowCustomerModal(true)
  }

  async function saveCustomer(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      if (editingCustomerId) {
        await patchJson(`/api/customers/${editingCustomerId}`, {
          customerName: customerForm.customerName,
        })
      } else {
        if (guidedProductDrafts.length === 0) throw new Error('请至少选择一个正在供应产品')
        const acceptedProducts = acceptedProductsPayload(guidedProductDrafts)
        await postJson('/api/customers/guided', {
          customerName: customerForm.customerName,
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
    const confirmed = await confirm({
      title: '确认删除客户',
      message: `确认彻底删除客户 ${row.customer_name}？已有计划或客户订单时会被系统拦截。`,
      confirmLabel: '删除客户',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/customers/${row.id}`)
      await reload()
      setSelectedCustomerId((prev) => (prev === row.id ? data.customers.find((item) => item.id !== row.id)?.id ?? '' : prev))
      setMessage('客户已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  function sameFamilyProducts(productId: string) {
    const product = productById.get(productId)
    if (!product) return []
    return productOptions.filter((row) =>
      row.id !== productId &&
      row.product_family === product.product_family,
    )
  }

  function normalizeDrafts(drafts: AcceptedProductDraft[]) {
    return drafts.map((draft) => {
      const product = productById.get(draft.productId)
      const substituteProductIds = cleanProductIds(draft.substituteProductIds).filter((substituteProductId) => {
        if (substituteProductId === draft.productId) return false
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

  function moveSubstituteProductByOffset(productId: string, substituteProductId: string, offset: -1 | 1) {
    setAcceptedDrafts((prev) => normalizeDrafts(prev.map((draft) => {
      if (draft.productId !== productId) return draft
      const sourceIndex = draft.substituteProductIds.indexOf(substituteProductId)
      const targetIndex = sourceIndex + offset
      if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= draft.substituteProductIds.length) return draft
      const next = [...draft.substituteProductIds]
      ;[next[sourceIndex], next[targetIndex]] = [next[targetIndex], next[sourceIndex]]
      return { ...draft, substituteProductIds: next }
    })))
  }

  async function saveAcceptedProducts() {
    if (!selectedCustomerId) return
    setMessage('')
    setSavingAcceptedProducts(true)
    try {
      if (acceptedDrafts.length === 0) throw new Error('请至少选择一个正在供应产品')
      const acceptedProducts = acceptedProductsPayload(acceptedDrafts)
      await putJson(`/api/customers/${selectedCustomerId}/accepted-products`, {
        acceptedProducts,
      })
      await reload()
      setMessage('供应产品已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setSavingAcceptedProducts(false)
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
                  <div
                    className={selected ? 'customer-product-card customer-product-card--selected' : 'customer-product-card'}
                    key={row.id}
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest('button')) return
                      toggleDraftProduct(row.id, setDrafts)
                    }}
                  >
                    <Checkbox
                      ariaLabel={row.product_name}
                      checked={selected}
                      onCheckedChange={() => toggleDraftProduct(row.id, setDrafts)}
                    />
                    <span>{row.product_name}</span>
                    <small>{row.product_code} / {row.specification}</small>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    )
  }

  function renderSupplyPriorityCard(draft: AcceptedProductDraft) {
    const product = productById.get(draft.productId) ?? productFallback(draft.productId)
    const candidates = sameFamilyProducts(draft.productId)
    const candidateIds = new Set(candidates.map((row) => row.id))
    const orderedSubstitutes = draft.substituteProductIds.filter((productId) => candidateIds.has(productId))

    return (
      <fieldset className="substitution-card" key={draft.productId} aria-label={`${product.product_name} 供应优先级`}>
        <legend>
          <span className="substitution-card__title">
            <span>主要产品：{product.product_name}</span>
            <SupplyPriorityHelp />
          </span>
          <small>{product.product_family}</small>
        </legend>
        <div className="substitution-candidates">
          {candidates.length ? candidates.map((candidate) => (
            <div
              className="substitution-candidate"
              key={candidate.id}
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('button')) return
                toggleSubstituteProduct(draft.productId, candidate.id, setAcceptedDrafts)
              }}
            >
              <Checkbox
                ariaLabel={`${candidate.product_name} 作为${product.product_name}库存不足时的备选产品`}
                checked={orderedSubstitutes.includes(candidate.id)}
                onCheckedChange={() => toggleSubstituteProduct(draft.productId, candidate.id, setAcceptedDrafts)}
              />
              <span>{candidate.product_name}</span>
            </div>
          )) : <span className="muted">没有其他同系列 active 产品可作为备选产品</span>}
        </div>
        <div className="substitution-order-list">
          <div className="substitution-order-item substitution-order-item--primary">
            <span className="substitution-rank">第 1 顺位</span>
            <span>{product.product_name}</span>
            <small>主要产品</small>
          </div>
          {orderedSubstitutes.length ? orderedSubstitutes.map((substituteProductId, index) => {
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
                <span className="substitution-rank">第 {index + 2} 顺位</span>
                <span>{substitute.product_name}</span>
                <TableActions>
                  <TextAction
                    aria-label={`将${substitute.product_name}上移`}
                    disabled={index === 0}
                    icon={<ChevronUp size={13} aria-hidden="true" />}
                    onClick={() => moveSubstituteProductByOffset(draft.productId, substituteProductId, -1)}
                  >上移</TextAction>
                  <TextAction
                    aria-label={`将${substitute.product_name}下移`}
                    disabled={index === orderedSubstitutes.length - 1}
                    icon={<ChevronDown size={13} aria-hidden="true" />}
                    onClick={() => moveSubstituteProductByOffset(draft.productId, substituteProductId, 1)}
                  >下移</TextAction>
                </TableActions>
              </div>
            )
          }) : <span className="muted">未指定备选产品</span>}
        </div>
      </fieldset>
    )
  }

  function customerSkuCount(customerId: string) {
    return visibleBindings.filter((binding) => binding.customer_id === customerId).length
  }

  return (
    <WorkspaceTabsPage
      title={title}
      label="客户配置"
      value={activeSection}
      onChange={(section) => setActiveSection(section)}
      options={[
        { value: 'supply-products', label: '供应产品' },
        { value: 'priorities', label: '供应优先级' },
        { value: 'templates', label: '分摊模板' },
      ]}
      actions={<Button icon={<Plus size={15} aria-hidden="true" />} variant="primary" onClick={() => openCustomer()}>新增客户</Button>}
    >
      <Stack>
        <Message value={message} />
        <Modal title={editingCustomerId ? '编辑客户' : '新增客户'} open={showCustomerModal} onClose={() => setShowCustomerModal(false)}>
          <FormGrid onSubmit={(event) => void saveCustomer(event)}>
            <Field label="客户名称" required value={customerForm.customerName} onChange={(customerNameValue) => setCustomerForm({ ...customerForm, customerName: customerNameValue })} />
            {!editingCustomerId ? (
              <FormSummary>
                <span>初始供应产品</span>
                {renderProductPool(guidedProductDrafts, setGuidedProductDrafts)}
              </FormSummary>
            ) : null}
            <FormActions>
              <Button type="submit" variant="primary">{editingCustomerId ? '保存客户' : '新增客户'}</Button>
              <Button onClick={() => setShowCustomerModal(false)}>取消</Button>
            </FormActions>
          </FormGrid>
        </Modal>
        {confirmDialog}
        <div className="customer-management-layout">
          <Panel title="客户" titleHint="选择客户后，右侧只展示该客户当前配置分类。">
            <div className="customer-management-list">
              <SearchField
                ariaLabel="搜索客户"
                placeholder="搜索客户"
                value={customerSearch}
                onValueChange={setCustomerSearch}
              />
              <div className="customer-management-list__body" role="list" aria-label="客户列表">
                {filteredCustomerRows.length ? filteredCustomerRows.map((row) => {
                  const skuCount = customerSkuCount(row.id)
                  const active = row.id === selectedCustomerId
                  return (
                    <div className={active ? 'customer-management-list__row customer-management-list__row--active' : 'customer-management-list__row'} key={row.id} role="listitem">
                      <button
                        aria-current={active ? 'true' : undefined}
                        aria-label={`${row.customer_name} ${skuCount} SKU`}
                        className="customer-management-list__select"
                        type="button"
                        onClick={() => void requestCustomerSelection(row.id)}
                      >
                        <span className="customer-management-list__avatar" aria-hidden="true">{customerInitial(row.customer_name)}</span>
                        <span className="customer-management-list__copy">
                          <strong>{row.customer_name}</strong>
                        </span>
                        <span className="customer-management-list__count">{skuCount} SKU</span>
                      </button>
                    </div>
                  )
                }) : <div className="empty-cell">没有匹配客户</div>}
              </div>
            </div>
          </Panel>
          <div className="customer-management-detail">
            {selectedCustomer ? <>
              <Panel
                title={selectedCustomer.customer_name}
                titleHint="当前客户的配置会保存在客户维度，不会影响其他客户。"
                actions={<TableActions>
                  <TextAction icon={<Edit3 size={13} aria-hidden="true" />} onClick={() => openCustomer(selectedCustomer)}>编辑客户</TextAction>
                  <TextAction danger icon={<Trash2 size={13} aria-hidden="true" />} onClick={() => void deleteCustomer(selectedCustomer)}>删除客户</TextAction>
                </TableActions>}
              >
                <div className="customer-management-summary" aria-label={`${selectedCustomer.customer_name} 配置摘要`}>
                  <span><small>供应产品</small><strong>{selectedBindings.length}</strong></span>
                  <span><small>备选产品</small><strong>{acceptedDrafts.reduce((sum, draft) => sum + draft.substituteProductIds.length, 0)}</strong></span>
                  <span><small>分摊模板</small><strong>{selectedTemplates.length}</strong></span>
                </div>
              </Panel>
              {activeSection === 'supply-products' ? <Panel title="供应产品" titleHint="勾选当前客户正在供应、可录入计划的主要产品；备选产品只要同类即可在供应优先级中选择。">
                {renderProductPool(acceptedDrafts, setAcceptedDrafts)}
                <FormActions inline>
                  <Button disabled={!selectedCustomerId || savingAcceptedProducts || !hasUnsavedAcceptedProducts} icon={<Check size={15} aria-hidden="true" />} variant="primary" onClick={() => void saveAcceptedProducts()}>
                    {savingAcceptedProducts ? '正在保存…' : '保存供应产品'}
                  </Button>
                </FormActions>
              </Panel> : null}
              {activeSection === 'priorities' ? <Panel title="供应优先级" titleHint="每个主要产品单独配置备选产品；第 1 顺位固定为主要产品，主要产品不足时才按后续顺位使用备选产品库存。">
                <div className="customer-management-priority-grid">
                  {acceptedDrafts.length
                    ? acceptedDrafts.map((draft) => renderSupplyPriorityCard(draft))
                    : <div className="empty-cell">请先在“供应产品”中选择主要产品</div>}
                </div>
                <FormActions inline>
                  <Button disabled={!selectedCustomerId || savingAcceptedProducts || !hasUnsavedAcceptedProducts} icon={<Check size={15} aria-hidden="true" />} variant="primary" onClick={() => void saveAcceptedProducts()}>
                    {savingAcceptedProducts ? '正在保存…' : '保存供应优先级'}
                  </Button>
                </FormActions>
              </Panel> : null}
              {activeSection === 'templates' ? <Panel title="分摊模板" titleHint="模板在客户计划页维护；这里展示当前客户可用模板。">
                <DataTable
                  rows={selectedTemplates as unknown as Record<string, unknown>[]}
                  empty="当前客户暂无分摊模板"
                  columns={[
                    { key: 'template', title: '模板', width: 'identity', render: (row) => String(row.templateName) },
                    { key: 'warehouses', title: '大仓比例', width: 'wide-content', render: (row) => (
                      (row.lines as Array<{ warehouseId: string; splitRatioPct: string }> | undefined ?? [])
                        .map((line) => `${warehouseName(data, line.warehouseId)} ${Number(line.splitRatioPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`)
                        .join(' / ')
                    ) },
                  ]}
                />
              </Panel> : null}
            </> : <EmptyState title="还没有客户" message="新增客户后，即可维护供应产品、备选顺序和分摊模板。" />}
          </div>
        </div>
      </Stack>
    </WorkspaceTabsPage>
  )
}

function SupplyPriorityHelp() {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  return (
    <span
      className="substitution-card__help-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        aria-controls={open ? tooltipId : undefined}
        aria-describedby={open ? tooltipId : undefined}
        aria-expanded={open}
        aria-label={supplyPriorityHelp}
        className="substitution-card__help"
        type="button"
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
      >
        <Info aria-hidden="true" size={13} />
      </button>
      {open ? (
        <span className="substitution-card__tooltip" id={tooltipId} role="tooltip">
          {supplyPriorityHelp}
        </span>
      ) : null}
    </span>
  )
}
