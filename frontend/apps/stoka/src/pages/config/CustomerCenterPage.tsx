import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { HelpTip } from '@trada/ui/surfaces'
import { FolioRecordEditorModal, type FolioRecord } from '../../../../../integrations/folioCatalog'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { AppData, Product } from '../../types'
import { requestErrorMessage, postJson, putJson } from '../../api/client'
import { activeProducts } from '../../utils/format'
import {
  Button,
  Checkbox,
  CheckboxField,
  FormActions,
  Message,
  Panel,
  Stack,
  TableActions,
  TextAction,
} from '../../components/Primitives'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import './customerCenter.css'

type AcceptedProductDraft = {
  productId: string
  substituteProductIds: string[]
}

const CUSTOMER_SECTIONS = ['supply-products', 'priorities'] as const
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

const supplyPriorityHelp = '备选产品配置仅保留为参考。当前库存预测和缺口计算按各产品独立计算，不自动替代。'

export function CustomerCenterPage({ data, reload, title = '客户中心', canManage = true }: { data: AppData; reload: () => Promise<void>; title?: string; canManage?: boolean }) {
  const [selectedCustomerId, setSelectedCustomerId] = useState(() => {
    const requestedCustomerId = readCustomerId()
    return data.customers.some((row) => row.id === requestedCustomerId) ? requestedCustomerId : data.customers[0]?.id ?? ''
  })
  const [activeSection, setActiveSection] = useState<CustomerSection>(() => readCustomerSection())

  const [acceptedDrafts, setAcceptedDrafts] = useState<AcceptedProductDraft[]>([])
  const [draggedSubstitute, setDraggedSubstitute] = useState<{ productId: string; substituteProductId: string } | null>(null)
  const [message, setMessage] = useState('')
  const [savingAcceptedProducts, setSavingAcceptedProducts] = useState(false)
  const [folioEditor, setFolioEditor] = useState<{ recordId?: string | null } | null>(null)
  const [pendingAdoption, setPendingAdoption] = useState<{ recordId: string; label: string; error: string; submitting: boolean } | null>(null)
  const customerInitialFields = useMemo(() => ({ 往来角色: ['客户'] }), [])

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
  const productById = useMemo(() => new Map(productOptions.map((row) => [row.id, row])), [productOptions])
  const productFamilies = useMemo(() => {
    const groups = new Map<string, Product[]>()
    for (const product of productOptions) {
      const family = product.product_family.trim() || '待分类'
      groups.set(family, [...(groups.get(family) ?? []), product])
    }
    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))
  }, [productOptions])
  const customerOptions = [...data.customers]
    .sort((left, right) => left.customer_name.localeCompare(right.customer_name, 'zh-Hans-CN'))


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
      const nextSection = readCustomerSection()
      if (new URLSearchParams(window.location.search).get('customerSection') !== nextSection) {
        replaceSearchParams({ customerSection: nextSection })
      }
      void requestCustomerSelection(nextCustomerId, nextSection)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [data.customers, requestCustomerSelection])

  function sameFamilyProducts(productId: string) {
    const product = productById.get(productId)
    if (!product?.product_family.trim()) return []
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
    if (!canManage || !selectedCustomerId) return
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
      setMessage(requestErrorMessage(error, '保存失败'))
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
                  canManage ? (
                    <CheckboxField
                      checked={selected}
                      className="customer-product-chip"
                      description={`${row.product_code} / ${row.specification}`}
                      key={row.id}
                      label={row.product_name}
                      onCheckedChange={() => toggleDraftProduct(row.id, setDrafts)}
                    />
                  ) : (
                    <CheckboxField
                      checked={selected}
                      className="customer-product-chip"
                      description={`${row.product_code} / ${row.specification}`}
                      key={row.id}
                      label={row.product_name}
                      readOnly
                    />
                  )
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
              onClick={canManage ? (event) => {
                if (event.target instanceof Element && event.target.closest('button')) return
                toggleSubstituteProduct(draft.productId, candidate.id, setAcceptedDrafts)
              } : undefined}
            >
              {canManage ? (
                <Checkbox
                  ariaLabel={`${candidate.product_name} 作为${product.product_name}库存不足时的备选产品`}
                  checked={orderedSubstitutes.includes(candidate.id)}
                  onCheckedChange={() => toggleSubstituteProduct(draft.productId, candidate.id, setAcceptedDrafts)}
                />
              ) : (
                <Checkbox
                  ariaLabel={`${candidate.product_name} 作为${product.product_name}库存不足时的备选产品`}
                  checked={orderedSubstitutes.includes(candidate.id)}
                  readOnly
                />
              )}
              <span>{candidate.product_name}</span>
            </div>
          )) : <span className="muted">没有其他同系列启用状态产品可作为备选产品</span>}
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
                className={canManage ? 'substitution-order-item' : 'substitution-order-item substitution-order-item--read-only'}
                data-testid={`substitute-${draft.productId}-${substituteProductId}`}
                draggable={canManage}
                key={substituteProductId}
                onDragStart={(event) => {
                  if (!canManage) return
                  event.dataTransfer?.setData('text/plain', substituteProductId)
                  setDraggedSubstitute({ productId: draft.productId, substituteProductId })
                }}
                onDragOver={(event) => {
                  if (canManage) event.preventDefault()
                }}
                onDrop={(event) => {
                  if (!canManage) return
                  event.preventDefault()
                  const draggedId = draggedSubstitute?.productId === draft.productId
                    ? draggedSubstitute.substituteProductId
                    : event.dataTransfer?.getData('text/plain')
                  if (draggedId) moveSubstituteProduct(draft.productId, draggedId, substituteProductId)
                  setDraggedSubstitute(null)
                }}
              >
                {canManage ? <GripVertical size={14} aria-hidden="true" /> : null}
                <span className="substitution-rank">第 {index + 2} 顺位</span>
                <span>{substitute.product_name}</span>
                {canManage ? <TableActions>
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
                </TableActions> : null}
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

  async function adoptCustomerRecord(recordId: string, label: string) {
    setPendingAdoption({ recordId, label, error: '', submitting: true })
    try {
      await postJson('/api/folio-catalog/customers/adopt', { recordId })
      await reload()
      setPendingAdoption(null)
      setSelectedCustomerId(recordId)
      setMessage('往来集团已保存并接入 Stoka')
    } catch (reason) {
      setPendingAdoption({
        recordId,
        label,
        error: requestErrorMessage(reason, '接入 Stoka 失败，请重试'),
        submitting: false,
      })
    }
  }

  async function handleFolioSaved(record: FolioRecord) {
    const isCreate = !folioEditor?.recordId
    if (!isCreate) {
      await reload()
      return
    }
    const label = String(record.fields?.['集团名称'] ?? record.code ?? record.id)
    await adoptCustomerRecord(record.id, label)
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
      ]}
      actions={canManage ? <PageActions><Button variant="primary" onClick={() => setFolioEditor({ recordId: null })}>新增往来集团</Button></PageActions> : undefined}
    >
      <Stack>
        <Message value={message} />
        {pendingAdoption?.error ? (
          <ErrorState
            title="Folio 往来集团已保存，但接入 Stoka 失败"
            message={`${pendingAdoption.label}（${pendingAdoption.recordId}）：${pendingAdoption.error}`}
            action={
              <PageActions>
                <Button variant="primary" loading={pendingAdoption.submitting} onClick={() => void adoptCustomerRecord(pendingAdoption.recordId, pendingAdoption.label)}>重试接入 Stoka</Button>
                <Button disabled={pendingAdoption.submitting} onClick={() => setPendingAdoption(null)}>关闭</Button>
              </PageActions>
            }
          />
        ) : null}
        {confirmDialog}
        <FolioRecordEditorModal
          open={Boolean(folioEditor)}
          catalogKey="groups"
          recordId={folioEditor?.recordId ?? null}
          initialFields={folioEditor?.recordId ? undefined : customerInitialFields}
          toastEventName="stoka:toast"
          onClose={() => setFolioEditor(null)}
          onSaved={(record) => { void handleFolioSaved(record) }}
        />
        <div className="customer-center-content">
          <div className="customer-center-toolbar">
            <ScrollArea className="customer-center-customer-tabs-scroll-area" viewportClassName="customer-center-customer-tabs"  viewportProps={{ "aria-label": "当前往来集团", "role": "group" }}>
              {customerOptions.map((customer) => {
                const selected = customer.id === selectedCustomerId
                return <button
                  aria-pressed={selected}
                  className={selected ? 'customer-center-customer-tab customer-center-customer-tab--selected' : 'customer-center-customer-tab'}
                  key={customer.id}
                  type="button"
                  onClick={() => void requestCustomerSelection(customer.id)}
                >
                  <span>{customer.customer_name}</span>
                  <small>{customerSkuCount(customer.id)} SKU</small>
                </button>
              })}

            </ScrollArea>
          </div>
            {selectedCustomer ? <>
              <Panel
                title={selectedCustomer.customer_name}
                titleHint="当前客户的配置会保存在客户维度，不会影响其他客户。"
                actions={canManage && selectedCustomer.folio_record_id ? <Button onClick={() => setFolioEditor({ recordId: selectedCustomer.folio_record_id })}>编辑 Folio 资料</Button> : undefined}
              >
                <div className="customer-management-summary" aria-label={`${selectedCustomer.customer_name} 配置摘要`}>
                  <span><small>供应产品</small><strong>{selectedBindings.length}</strong></span>
                  <span><small>备选产品</small><strong>{acceptedDrafts.reduce((sum, draft) => sum + draft.substituteProductIds.length, 0)}</strong></span>
                </div>
              </Panel>
              {activeSection === 'supply-products' ? <Panel title="供应产品" titleHint="勾选当前客户正在供应、可录入计划的主要产品；备选产品只要同类即可在供应优先级中选择。">
                {renderProductPool(acceptedDrafts, setAcceptedDrafts)}
                {canManage ? <div className="customer-center-save-actions"><FormActions inline>
                  <Button disabled={!selectedCustomerId || savingAcceptedProducts || !hasUnsavedAcceptedProducts} icon={<Check size={15} aria-hidden="true" />} variant="primary" onClick={() => void saveAcceptedProducts()} loading={savingAcceptedProducts}>
                    {'保存供应产品'}
                  </Button>
                </FormActions></div> : null}
              </Panel> : null}
              {activeSection === 'priorities' ? <Panel title="供应优先级" titleHint={supplyPriorityHelp}>
                <div className="customer-management-priority-grid">
                  {acceptedDrafts.length
                    ? acceptedDrafts.map((draft) => renderSupplyPriorityCard(draft))
                    : <div className="empty-cell">请先在“供应产品”中选择主要产品</div>}
                </div>
                {canManage ? <div className="customer-center-save-actions"><FormActions inline>
                  <Button disabled={!selectedCustomerId || savingAcceptedProducts || !hasUnsavedAcceptedProducts} icon={<Check size={15} aria-hidden="true" />} variant="primary" onClick={() => void saveAcceptedProducts()} loading={savingAcceptedProducts}>
                    {'保存供应优先级'}
                  </Button>
                </FormActions></div> : null}
              </Panel> : null}
            </> : <EmptyState title="还没有客户" message="点击右上角「新增往来集团」可直接录入 Folio 共同资料。" />}
        </div>
      </Stack>
    </WorkspaceTabsPage>
  )
}

function SupplyPriorityHelp() {
  return <HelpTip label="供应优先级说明" content={supplyPriorityHelp} />
}
