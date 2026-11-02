import { ScrollArea } from '@trada/ui/scrollArea'
import { HelpTip } from '@trada/ui/surfaces'
import { FolioNumber } from '../../components/FolioNumber'
import { FolioBindingDialog } from '../../components/FolioBindingDialog'
import { goToFolioCreate } from '../../components/folioNavigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { AppData, Product } from '../../types'
import { postJson, putJson, requestErrorStatus, requestJson } from '../../api/client'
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
import { EmptyState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import './customerCenter.css'

type AcceptedProductDraft = {
  productId: string
  substituteProductIds: string[]
}

type FolioRecord = {
  code?: string | null
  id: string
  kind: string
  availability: string
  fields: Record<string, unknown>
}

type FolioCatalog = {
  records: FolioRecord[]
  mappings?: Array<{ sourceTable?: unknown; recordId?: unknown }>
}

type FolioProductCandidate = {
  product: FolioRecord
  sku: FolioRecord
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

function isUsableFolioRecord(record: FolioRecord) {
  return record.availability === 'available' && record.fields['资料状态'] !== '停用'
}

function folioLabel(record: FolioRecord, field: string) {
  const value = record.fields[field]
  return typeof value === 'string' && value.trim() ? value.trim() : '未命名资料'
}

function catalogMappedRecordIds(catalog: FolioCatalog | null, sourceTable: 'customers' | 'products') {
  return new Set((catalog?.mappings ?? [])
    .filter((mapping) => mapping.sourceTable === sourceTable && typeof mapping.recordId === 'string')
    .map((mapping) => mapping.recordId as string))
}

const supplyPriorityHelp = '备选产品配置仅保留为参考。当前库存预测和缺口计算按各产品独立计算，不自动替代。'

export function CustomerCenterPage({ data, reload, title = '客户中心', canManage = true }: { data: AppData; reload: () => Promise<void>; title?: string; canManage?: boolean }) {
  const [associateCustomer, setAssociateCustomer] = useState(false)
  const [selectedCustomerId, setSelectedCustomerId] = useState(() => {
    const requestedCustomerId = readCustomerId()
    return data.customers.some((row) => row.id === requestedCustomerId) ? requestedCustomerId : data.customers[0]?.id ?? ''
  })
  const [activeSection, setActiveSection] = useState<CustomerSection>(() => readCustomerSection())
  const [folioCatalogs, setFolioCatalogs] = useState<{ customers: FolioCatalog | null; products: FolioCatalog | null }>({ customers: null, products: null })
  const [folioCatalogErrors, setFolioCatalogErrors] = useState<{ customers: string; products: string }>({ customers: '', products: '' })
  const [bindingFolioRecordId, setBindingFolioRecordId] = useState<string | null>(null)
  const [acceptedDrafts, setAcceptedDrafts] = useState<AcceptedProductDraft[]>([])
  const [draggedSubstitute, setDraggedSubstitute] = useState<{ productId: string; substituteProductId: string } | null>(null)
  const [message, setMessage] = useState('')
  const [savingAcceptedProducts, setSavingAcceptedProducts] = useState(false)
  const mountedRef = useRef(false)
  const selectedCustomerIdRef = useRef(selectedCustomerId)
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
  const folioCustomerCandidates = useMemo(() => {
    const mapped = catalogMappedRecordIds(folioCatalogs.customers, 'customers')
    return (folioCatalogs.customers?.records ?? []).filter((record) =>
      record.kind === 'groups' &&
      isUsableFolioRecord(record) &&
      Array.isArray(record.fields['往来角色']) &&
      record.fields['往来角色'].includes('客户') &&
      !mapped.has(record.id),
    )
  }, [folioCatalogs.customers])
  const folioProductCandidates = useMemo(() => {
    const catalog = folioCatalogs.products
    const mapped = catalogMappedRecordIds(catalog, 'products')
    const usableProducts = new Map((catalog?.records ?? [])
      .filter((record) => record.kind === 'products' && isUsableFolioRecord(record))
      .map((record) => [record.id, record]))
    return (catalog?.records ?? []).flatMap((sku): FolioProductCandidate[] => {
      if (sku.kind !== 'skus' || !isUsableFolioRecord(sku) || mapped.has(sku.id)) return []
      const productIds = sku.fields['所属产品']
      if (!Array.isArray(productIds) || productIds.length !== 1 || typeof productIds[0] !== 'string') return []
      const product = usableProducts.get(productIds[0])
      return product ? [{ product, sku }] : []
    })
  }, [folioCatalogs.products])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    selectedCustomerIdRef.current = selectedCustomerId
  }, [selectedCustomerId])

  useEffect(() => {
    if (!canManage) return
    let cancelled = false
    const loadCatalog = async (sourceTable: 'customers' | 'products') => {
      try {
        const catalog = await requestJson<FolioCatalog>(`/api/folio-catalog?sourceTable=${sourceTable}`)
        if (cancelled) return
        setFolioCatalogs((current) => ({ ...current, [sourceTable]: catalog }))
        setFolioCatalogErrors((current) => ({ ...current, [sourceTable]: '' }))
      } catch (error) {
        if (cancelled) return
        setFolioCatalogErrors((current) => ({
          ...current,
          [sourceTable]: requestErrorStatus(error) === 403
            ? `无权使用 Folio ${sourceTable === 'customers' ? '客户' : '产品'}资料。请确认已开通相应资料维护权限。`
            : error instanceof Error ? error.message : `Folio ${sourceTable === 'customers' ? '客户' : '产品'}目录加载失败`,
        }))
      }
    }
    void loadCatalog('customers')
    void loadCatalog('products')
    return () => { cancelled = true }
  }, [canManage])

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
    if (bindingFolioRecordId) {
      replaceSearchParams({ customerId: selectedCustomerId || null, customerSection: activeSection })
      return
    }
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
  }, [activeSection, bindingFolioRecordId, confirm, hasUnsavedAcceptedProducts, selectedCustomerId])

  function markFolioRecordBound(sourceTable: 'customers' | 'products', recordId: string) {
    setFolioCatalogs((current) => {
      const catalog = current[sourceTable]
      if (!catalog) return current
      return {
        ...current,
        [sourceTable]: {
          ...catalog,
          mappings: [...(catalog.mappings ?? []), { sourceTable, recordId }],
        },
      }
    })
  }

  async function selectFolioCustomer(record: FolioRecord) {
    if (!canManage || bindingFolioRecordId) return
    if (hasUnsavedAcceptedProducts) {
      const confirmed = await confirm({
        title: '放弃未保存的客户配置？',
        message: '当前客户的供应产品或备选顺序尚未保存。切换客户后，这些修改会丢失。',
        confirmLabel: '放弃并切换',
      })
      if (!confirmed) return
    }
    setBindingFolioRecordId(record.id)
    setMessage('')
    try {
      const result = await postJson<{ sourceId: string }>('/api/folio-bindings', {
        sourceTable: 'customers',
        folioRecordId: record.id,
      })
      await reload()
      if (!mountedRef.current) return
      markFolioRecordBound('customers', record.id)
      setSelectedCustomerId(result.sourceId)
      setMessage('已选用共同客户')
    } catch (error) {
      if (mountedRef.current) setMessage(requestErrorStatus(error) === 403
        ? '无权配置业务资料。请确认已开通 Folio 和 Stoka 资料维护权限。'
        : error instanceof Error ? error.message : '共同客户选用失败')
    } finally {
      if (mountedRef.current) setBindingFolioRecordId(null)
    }
  }

  async function selectFolioProduct(candidate: FolioProductCandidate) {
    if (!canManage || bindingFolioRecordId || !selectedCustomerId) return
    const customerId = selectedCustomerId
    setBindingFolioRecordId(candidate.sku.id)
    setMessage('')
    try {
      const result = await postJson<{ sourceId: string }>('/api/folio-bindings', {
        sourceTable: 'products',
        folioRecordId: candidate.product.id,
        folioSkuRecordId: candidate.sku.id,
      })
      await reload()
      if (!mountedRef.current || selectedCustomerIdRef.current !== customerId) return
      markFolioRecordBound('products', candidate.sku.id)
      setAcceptedDrafts((drafts) => drafts.some((draft) => draft.productId === result.sourceId)
        ? drafts
        : [...drafts, { productId: result.sourceId, substituteProductIds: [] }])
    } catch (error) {
      if (mountedRef.current) setMessage(requestErrorStatus(error) === 403
        ? '无权配置业务资料。请确认已开通 Folio 和 Stoka 资料维护权限。'
        : error instanceof Error ? error.message : '共同产品选用失败')
    } finally {
      if (mountedRef.current) setBindingFolioRecordId(null)
    }
  }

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
        {canManage && folioProductCandidates.length ? (
          <div className="customer-product-family">
            <h3>Folio 共同产品</h3>
            <div className="customer-product-grid">
              {folioProductCandidates.map((candidate) => {
                const label = `Folio：${folioLabel(candidate.product, '产品名称')} / ${folioLabel(candidate.sku, '规格名称')}`
                return <CheckboxField
                  checked={false}
                  className="customer-product-chip"
                  description="选中后加入当前未保存的供应产品"
                  disabled={Boolean(bindingFolioRecordId)}
                  key={candidate.sku.id}
                  label={label}
                  onCheckedChange={(checked) => {
                    if (checked) void selectFolioProduct(candidate)
                  }}
                />
              })}
            </div>
          </div>
        ) : null}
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

  return (
    <><FolioBindingDialog sourceTable="customers" open={associateCustomer} existing={selectedCustomer ? { sourceId: selectedCustomer.id, name: selectedCustomer.customer_name, fields: { customerName: selectedCustomer.customer_name } } : undefined} onClose={() => setAssociateCustomer(false)} onSaved={reload} />
    <WorkspaceTabsPage
      title={title}
      label="客户配置"
      value={activeSection}
      onChange={(section) => setActiveSection(section)}
      options={[
        { value: 'supply-products', label: '供应产品' },
        { value: 'priorities', label: '供应优先级' },
      ]}
      actions={canManage ? <TableActions><Button onClick={() => goToFolioCreate('customers')}>去 Folio 新增</Button></TableActions> : undefined}
    >
      <Stack>
        <Message value={message} />
        <Message value={folioCatalogErrors.customers} />
        <Message value={folioCatalogErrors.products} />
        {confirmDialog}
        <div className="customer-center-content">
          <div className="customer-center-toolbar">
            <ScrollArea className="customer-center-customer-tabs-scroll-area" viewportClassName="customer-center-customer-tabs"  viewportProps={{ "aria-label": "当前往来集团", "role": "group" }}>
              {customerOptions.map((customer) => {
                const selected = customer.id === selectedCustomerId
                return <button
                  aria-pressed={selected}
                  className={selected ? 'customer-center-customer-tab customer-center-customer-tab--selected' : 'customer-center-customer-tab'}
                  disabled={Boolean(bindingFolioRecordId)}
                  key={customer.id}
                  type="button"
                  onClick={() => void requestCustomerSelection(customer.id)}
                >
                  <span>{customer.customer_name}</span>
                  <small>{customerSkuCount(customer.id)} SKU</small>
                </button>
              })}
              {canManage ? folioCustomerCandidates.map((customer) => <button
                aria-label={`选用 Folio 往来集团 ${folioLabel(customer, '集团名称')}`}
                aria-pressed={false}
                className="customer-center-customer-tab"
                disabled={Boolean(bindingFolioRecordId)}
                key={customer.id}
                type="button"
                onClick={() => void selectFolioCustomer(customer)}
              >
                <span>{folioLabel(customer, '集团名称')}</span>
                <small>{customer.code?.trim() || '待补号'}</small>
              </button>) : null}
            </ScrollArea>
          </div>
            {selectedCustomer ? <>
              <Panel
                title={selectedCustomer.customer_name}
                titleHint="当前客户的配置会保存在客户维度，不会影响其他客户。"

              >
                <div>Folio 资料编号：<FolioNumber table="customers" sourceId={selectedCustomer.id} onAssociate={canManage ? () => setAssociateCustomer(true) : undefined} /></div>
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
            </> : <EmptyState title="还没有客户" message="请在 Folio 新增资料，或在上方直接选用共同客户。" />}
        </div>
      </Stack>
    </WorkspaceTabsPage></>
  )
}

function SupplyPriorityHelp() {
  return <HelpTip label="供应优先级说明" content={supplyPriorityHelp} />
}
