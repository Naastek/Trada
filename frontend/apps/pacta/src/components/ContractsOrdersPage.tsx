import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FilePenLine, Pencil, Plus, RefreshCw, Truck } from 'lucide-react'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import {
  DataTableColumnGroup,
  TableColumnFilter,
  TableEmptyState,
  TableFilterHeader,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumnSpec,
  type TableActiveFilter,
} from '@trada/ui/table'
import { ContractEditorModal } from '../../../../integrations/contractEntry'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from '../api'
import { formatTons, todayDateString } from '../draftBuilder'
import type {
  CrossContractSplitPreview,
  PactaBusinessType,
  PactaCatalog,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaUserProfile,
} from '../types'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type QuotaStatusKey = 'normal' | 'low' | 'over' | 'framework'

interface ContractProductRow {
  contract: PactaContractSummary
  product: PactaContractProductProgress
  quotaStatus: QuotaStatusKey
  rowKey: string
}

function classifyQuotaStatus(p: PactaContractProductProgress): QuotaStatusKey {
  if (p.isFrameworkUnlimited || p.agreedQuantity == null) return 'framework'
  if ((p.remainingAvailableQty ?? 0) < 0) return 'over'
  if (p.agreedQuantity > 0 && (p.remainingAvailableQty ?? 0) / p.agreedQuantity <= 0.15) return 'low'
  return 'normal'
}

function formatQtyPair(boxes: number | null, tons: number | null, unit = '箱'): string {
  if (boxes == null && tons == null) return '—'
  const b = boxes != null ? `${boxes.toLocaleString('zh-CN')} ${unit}` : ''
  const t = tons != null ? `${tons.toLocaleString('zh-CN')} 吨` : ''
  if (b && t) return `${b} / ${t}`
  return b || t || '—'
}

const BUSINESS_TYPE_OPTIONS: Array<{ value: PactaBusinessType; label: string }> = [
  { value: 'normal_trade', label: '普通采销' },
  { value: 'stockpile', label: '囤货' },
  { value: 'transfer', label: '调货' },
  { value: 'sample', label: '样品' },
]

const QUOTA_STATUS_LABELS: Record<QuotaStatusKey, string> = {
  normal: '余量正常',
  low: '尾量预警',
  over: '已超发',
  framework: '框架不限量',
}

const CONTRACT_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'contract', width: 'identity', minWidth: 196 },
  { key: 'kind', width: 'status', minWidth: 72 },
  { key: 'counterparty', width: 'wide-content', minWidth: 180 },
  { key: 'product', width: 'content', minWidth: 150 },
  { key: 'validity', width: 'date', minWidth: 148 },
  { key: 'agreed', width: 'quantity', minWidth: 112 },
  { key: 'inTransit', width: 'quantity', minWidth: 128 },
  { key: 'received', width: 'quantity', minWidth: 108 },
  { key: 'remaining', width: 'content', minWidth: 156 },
  { key: 'actions', width: 'wide-actions', minWidth: 192 },
]

export function ContractsOrdersPage({
  catalog,
  preferences,
  kindFilter,
  onKindFilterChange,
  onOpenDispatchBatch,
  onOpenOrderForContract,
  onOpenContractEntry,
  externalEditContractId,
  onClearExternalEditContractId,
  onDataChanged,
}: {
  catalog: PactaCatalog
  preferences: PactaUserProfile | null
  kindFilter: ContractKindFilter
  onKindFilterChange: (next: ContractKindFilter) => void
  onOpenDispatchBatch: (batchId: string) => void
  onOpenOrderForContract?: (target: { contractId: string; productId: string }) => void
  onOpenContractEntry?: () => void
  externalEditContractId?: string | null
  onClearExternalEditContractId?: () => void
  onDataChanged: () => void
}) {
  const [contracts, setContracts] = useState<PactaContractSummary[]>([])
  const [editingContractId, setEditingContractId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState<string[]>([])
  const [counterpartyFilter, setCounterpartyFilter] = useState<string[]>([])
  const [productFilter, setProductFilter] = useState<string[]>([])
  const [quotaFilter, setQuotaFilter] = useState<string[]>([])
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})

  // Order Entry Modal state
  const [orderModal, setOrderModal] = useState<{
    contract: PactaContractSummary
    product: PactaContractProductProgress
  } | null>(null)
  const [orderedBoxQty, setOrderedBoxQty] = useState('')
  const [businessType, setBusinessType] = useState<PactaBusinessType>('normal_trade')
  const [pairedContractId, setPairedContractId] = useState('')
  const [receivingCompanyName, setReceivingCompanyName] = useState('')
  const [shipFromWarehouseId, setShipFromWarehouseId] = useState('')
  const [shipToLocationId, setShipToLocationId] = useState('')
  const [destinationCity, setDestinationCity] = useState('')
  const [orderDate, setOrderDate] = useState(todayDateString())
  const [arrivalDate, setArrivalDate] = useState('')
  const [orderNotes, setOrderNotes] = useState('')
  const [splitPreview, setSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [splitLoading, setSplitLoading] = useState(false)
  const [submittingOrder, setSubmittingOrder] = useState(false)
  const [orderError, setOrderError] = useState('')

  const loadContracts = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await api.listContracts({ kind: kindFilter, status: 'active' })
      setContracts(data.contracts)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载合同履约进度失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadContracts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kindFilter])

  useEffect(() => {
    if (externalEditContractId) {
      setEditingContractId(externalEditContractId)
    }
  }, [externalEditContractId])

  const rows = useMemo<ContractProductRow[]>(() => {
    const out: ContractProductRow[] = []
    for (const contract of contracts) {
      if (contract.productProgress.length === 0) {
        out.push({
          contract,
          product: {
            quotaId: `${contract.contractId}:empty`,
            productId: '',
            productCode: null,
            productName: '未登记产品',
            productSpec: '',
            packageUnit: '箱',
            unitWeightKg: null,
            agreedQuantity: null,
            agreedUnit: null,
            agreedQtyTon: null,
            isFrameworkUnlimited: contract.documentNature === 'framework',
            quotaDeductionBasis: 'auto_direction',
            orderedPendingPickupBoxQty: 0,
            orderedPendingPickupTon: 0,
            pickedUpInTransitBoxQty: 0,
            pickedUpInTransitTon: 0,
            inTransitPendingBoxQty: 0,
            inTransitPendingTon: 0,
            actualPickedUpBoxQty: 0,
            actualPickedUpTon: 0,
            receivedBoxQty: 0,
            receivedTon: 0,
            closedVarianceBoxQty: 0,
            closedVarianceTon: 0,
            remainingAvailableQty: null,
            remainingAvailableTon: null,
          },
          quotaStatus: contract.documentNature === 'framework' ? 'framework' : 'normal',
          rowKey: `${contract.contractId}:empty`,
        })
      } else {
        for (const product of contract.productProgress) {
          out.push({
            contract,
            product,
            quotaStatus: classifyQuotaStatus(product),
            rowKey: `${contract.contractId}:${product.productId}`,
          })
        }
      }
    }
    return out
  }, [contracts])

  const filterOptions = useMemo(() => {
    const groups = new Map<string, string>()
    const parties = new Map<string, string>()
    const products = new Map<string, string>()
    for (const r of rows) {
      if (r.contract.customerGroupId && r.contract.customerGroupName) {
        groups.set(r.contract.customerGroupId, r.contract.customerGroupName)
      }
      for (const name of r.contract.counterpartyEntityNames) {
        if (name) parties.set(name, name)
      }
      if (r.product.productId) {
        products.set(r.product.productId, `${r.product.productName}${r.product.productSpec ? ` (${r.product.productSpec})` : ''}`)
      }
    }
    return {
      groups: [...groups.entries()].map(([value, label]) => ({ value, label })),
      parties: [...parties.entries()].map(([value, label]) => ({ value, label })),
      products: [...products.entries()].map(([value, label]) => ({ value, label })),
      quotas: (Object.keys(QUOTA_STATUS_LABELS) as QuotaStatusKey[]).map((k) => ({
        value: k,
        label: QUOTA_STATUS_LABELS[k],
      })),
    }
  }, [rows])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((row) => {
      if (groupFilter.length && (!row.contract.customerGroupId || !groupFilter.includes(row.contract.customerGroupId))) {
        return false
      }
      if (counterpartyFilter.length && !row.contract.counterpartyEntityNames.some((n) => counterpartyFilter.includes(n))) {
        return false
      }
      if (productFilter.length && !productFilter.includes(row.product.productId)) {
        return false
      }
      if (quotaFilter.length && !quotaFilter.includes(row.quotaStatus)) {
        return false
      }
      if (q) {
        const hay = [
          row.contract.code,
          row.contract.originalContractNumber,
          row.contract.title,
          row.contract.customerGroupName,
          ...row.contract.counterpartyEntityNames,
          row.product.productName,
          row.product.productSpec,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, groupFilter, counterpartyFilter, productFilter, quotaFilter, search])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
    if (groupFilter.length) {
      list.push({
        key: 'group',
        label: '集团',
        value: groupFilter.map((v) => filterOptions.groups.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setGroupFilter([]),
      })
    }
    if (counterpartyFilter.length) {
      list.push({
        key: 'counterparty',
        label: '往来主体',
        value: counterpartyFilter.join('、'),
        onRemove: () => setCounterpartyFilter([]),
      })
    }
    if (productFilter.length) {
      list.push({
        key: 'product',
        label: '产品',
        value: productFilter.map((v) => filterOptions.products.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setProductFilter([]),
      })
    }
    if (quotaFilter.length) {
      list.push({
        key: 'quota',
        label: '余量状态',
        value: quotaFilter.map((v) => QUOTA_STATUS_LABELS[v as QuotaStatusKey] ?? v).join('、'),
        onRemove: () => setQuotaFilter([]),
      })
    }
    return list
  }, [groupFilter, counterpartyFilter, productFilter, quotaFilter, filterOptions])

  const openOrderModal = (contract: PactaContractSummary, product: PactaContractProductProgress) => {
    setOrderModal({ contract, product })
    setOrderedBoxQty('')
    setBusinessType('normal_trade')
    setPairedContractId('')
    setReceivingCompanyName(contract.counterpartyEntityNames[0] ?? '')
    setShipFromWarehouseId(preferences?.favoriteWarehouseIds?.[0] ?? catalog.shipFromWarehouses[0]?.id ?? '')
    setShipToLocationId('')
    setDestinationCity('')
    setOrderDate(todayDateString())
    setArrivalDate('')
    setOrderNotes('')
    setSplitPreview(null)
    setOrderError('')
  }

  // Trigger live cross-contract tail split preview whenever ordered qty exceeds remaining available quota
  useEffect(() => {
    if (!orderModal || !orderModal.product.productId) {
      setSplitPreview(null)
      return
    }
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setSplitPreview(null)
      return
    }
    const prod = orderModal.product
    if (prod.isFrameworkUnlimited || prod.remainingAvailableQty == null || prod.remainingAvailableQty >= qty) {
      setSplitPreview(null)
      return
    }

    let cancelled = false
    setSplitLoading(true)
    const timer = window.setTimeout(() => {
      void api
        .previewSplit({
          primaryContractId: orderModal.contract.contractId,
          productId: prod.productId,
          requestedBoxQty: qty,
          unitWeightKg: prod.unitWeightKg,
        })
        .then((res) => {
          if (!cancelled) setSplitPreview(res.preview)
        })
        .catch(() => {
          if (!cancelled) setSplitPreview(null)
        })
        .finally(() => {
          if (!cancelled) setSplitLoading(false)
        })
    }, 180)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [orderModal, orderedBoxQty])

  const pairedContractOptions = useMemo(() => {
    if (!orderModal) return []
    const oppositeKind = orderModal.contract.contractKind === 'sale' ? 'purchase' : 'sale'
    return contracts
      .filter(
        (c) =>
          c.contractKind === oppositeKind &&
          (!orderModal.product.productId || c.productProgress.some((p) => p.productId === orderModal.product.productId)),
      )
      .map((c) => ({
        value: c.contractId,
        label: `${c.originalContractNumber || c.code} · ${c.counterpartyEntityNames[0] || c.title}`,
      }))
  }, [orderModal, contracts])

  const handleSubmitOrder = async (jumpToDispatch: boolean) => {
    if (!orderModal) return
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setOrderError('请输入正整数订单箱数')
      return
    }
    if (!orderModal.product.productId) {
      setOrderError('该合同尚未绑定标准产品，请先在 Folio 维护合同产品')
      return
    }

    setSubmittingOrder(true)
    setOrderError('')
    try {
      const { contract, product } = orderModal
      const direction: 'sale' | 'purchase' = contract.contractKind === 'purchase' ? 'purchase' : 'sale'
      const allocations: Array<Record<string, unknown>> = []

      if (splitPreview && splitPreview.needsSplit && splitPreview.allocations.length > 0) {
        for (const part of splitPreview.allocations) {
          if (!part.folioContractId) continue
          allocations.push({
            contractDirection: direction,
            folioContractId: part.folioContractId,
            allocatedOrderedBoxQty: part.allocatedBoxQty,
            allocationMode: part.allocationMode,
            splitSequence: part.splitSequence,
            allocationStatus: part.allocationStatus,
          })
        }
      } else {
        allocations.push({
          contractDirection: direction,
          folioContractId: contract.contractId,
          allocatedOrderedBoxQty: qty,
          allocationMode: 'single',
          splitSequence: 0,
          allocationStatus: 'confirmed',
        })
      }

      if (pairedContractId) {
        const oppDir: 'sale' | 'purchase' = direction === 'sale' ? 'purchase' : 'sale'
        allocations.push({
          contractDirection: oppDir,
          folioContractId: pairedContractId,
          allocatedOrderedBoxQty: qty,
          allocationMode: 'single',
          splitSequence: 0,
          allocationStatus: 'confirmed',
        })
      }

      const shipTo = catalog.locations.find((l) => l.id === shipToLocationId)
      const headerDefaults =
        contract.counterpartyEntityIds[0] && preferences?.customerHeaderDefaults?.[contract.counterpartyEntityIds[0]]
          ? preferences.customerHeaderDefaults[contract.counterpartyEntityIds[0]]
          : null
      const defaultServiceId =
        contract.ownEntityIds[0] || catalog.serviceCompanies[0]?.id || null

      const hasOverflowPending = Boolean(splitPreview && splitPreview.overflowPendingBoxQty > 0)
      const contractNumbers =
        splitPreview && splitPreview.needsSplit
          ? splitPreview.allocations.map((a) => a.originalContractNumber || a.contractCode).filter(Boolean).join(' / ')
          : contract.originalContractNumber || contract.code

      const created = await api.createOrder({
        businessType,
        attributionStatus: hasOverflowPending ? 'pending_attribution' : 'matched',
        attributionReason: hasOverflowPending
          ? `合同尾量超出 ${splitPreview!.overflowPendingBoxQty} 箱，待续签新合同建档后归属`
          : null,
        customerGroupId: contract.customerGroupId,
        customerEntityId: direction === 'sale' ? (contract.counterpartyEntityIds[0] ?? null) : null,
        receivingCompanyName: receivingCompanyName.trim() || null,
        upstreamEntityId: direction === 'purchase' ? (contract.counterpartyEntityIds[0] ?? null) : null,
        pickupServiceEntityId: headerDefaults?.pickupServiceEntityId || defaultServiceId,
        deliveryServiceEntityId: headerDefaults?.deliveryServiceEntityId || defaultServiceId,
        shipFromWarehouseId: shipFromWarehouseId || null,
        shipToLocationId: shipToLocationId || null,
        destinationCity: destinationCity.trim() || shipTo?.region || null,
        receiverName: shipTo?.receiverName || null,
        receiverPhone: shipTo?.receiverPhone || null,
        receiverAddress: shipTo?.receiverAddress || null,
        orderDate: orderDate || todayDateString(),
        arrivalDate: arrivalDate || null,
        rawDownstreamContractNumber: direction === 'sale' ? contractNumbers : null,
        rawUpstreamContractNumber: direction === 'purchase' ? contractNumbers : null,
        notes: orderNotes.trim() || null,
        lines: [
          {
            productId: product.productId,
            packageUnit: product.packageUnit || '箱',
            unitWeightKg: product.unitWeightKg,
            orderedBoxQty: qty,
            allocations,
          },
        ],
      })

      toast(`已录入订单 ${created.batchCode}${splitPreview?.needsSplit ? '（已跨合同顺延拆分）' : ''}`)
      setOrderModal(null)
      await loadContracts()
      onDataChanged()
      if (jumpToDispatch) {
        onOpenDispatchBatch(created.dispatchBatchId)
      }
    } catch (cause) {
      setOrderError(cause instanceof ApiError ? cause.message : '订单录入失败')
    } finally {
      setSubmittingOrder(false)
    }
  }

  const handleCancelBatch = async (batchId: string, batchCode: string) => {
    try {
      await api.cancelBatch(batchId, '从合同与订单页作废')
      toast(`已作废批次 ${batchCode}`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
    }
  }

  const resetAllFilters = () => {
    setSearch('')
    setGroupFilter([])
    setCounterpartyFilter([])
    setProductFilter([])
    setQuotaFilter([])
  }

  return (
    <Page
      title="合同台账"
      action={
        <PageActions>
          {onOpenContractEntry ? (
            <Button variant="primary" icon={<FilePenLine size={14} aria-hidden="true" />} onClick={onOpenContractEntry}>
              录入合同
            </Button>
          ) : null}
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadContracts()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        <TableToolbar
          label="筛选合同"
          activeFilters={activeFilters}
          onReset={activeFilters.length || search ? resetAllFilters : undefined}
          summary={`共 ${filteredRows.length} 项合同产品`}
        >
          <SegmentedControl
            ariaLabel="合同方向"
            value={kindFilter}
            onChange={(v) => onKindFilterChange(v as ContractKindFilter)}
            options={[
              { value: 'all', label: '全部采销' },
              { value: 'sale', label: '销售合同' },
              { value: 'purchase', label: '采购合同' },
            ]}
          />
          <SearchField
            ariaLabel="搜索合同号、FC 编码、产品或主体"
            className="pacta-toolbar-search"
            placeholder="搜索合同号、FC 码、产品、主体..."
            value={search}
            onValueChange={setSearch}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载合同履约台账..." />
        ) : (
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={CONTRACT_TABLE_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>合同编号</th>
                  <th>方向</th>
                  <th>
                    <div className="trada-table-filter-header">
                      <span className="trada-table-filter-header__label">往来主体 / 集团</span>
                      <TableColumnFilter active={groupFilter.length > 0} label="集团">
                        {({ close }) => (
                          <TableFilterOptions
                            label="集团"
                            options={filterOptions.groups}
                            value={groupFilter}
                            onChange={setGroupFilter}
                            allowMultiSelect
                            onRequestClose={close}
                          />
                        )}
                      </TableColumnFilter>
                      <TableColumnFilter active={counterpartyFilter.length > 0} label="往来主体">
                        {({ close }) => (
                          <TableFilterOptions
                            label="往来主体"
                            options={filterOptions.parties}
                            value={counterpartyFilter}
                            onChange={setCounterpartyFilter}
                            allowMultiSelect
                            onRequestClose={close}
                          />
                        )}
                      </TableColumnFilter>
                    </div>
                  </th>
                  <th>
                    <TableFilterHeader
                      label="产品与规格"
                      active={productFilter.length > 0}
                      filter={({ close }) => (
                        <TableFilterOptions
                          label="产品"
                          options={filterOptions.products}
                          value={productFilter}
                          onChange={setProductFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      )}
                    />
                  </th>
                  <th>有效期</th>
                  <th className="pacta-num">约定总量</th>
                  <th className="pacta-num">在途待收</th>
                  <th className="pacta-num">已实收</th>
                  <th className="pacta-num">
                    <TableFilterHeader
                      className="pacta-filter-header--right"
                      label="剩余可用"
                      active={quotaFilter.length > 0}
                      filter={({ close }) => (
                        <TableFilterOptions
                          label="余量状态"
                          options={filterOptions.quotas}
                          value={quotaFilter}
                          onChange={setQuotaFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      )}
                    />
                  </th>
                  <th className="pacta-actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <TableEmptyState
                    colSpan={CONTRACT_TABLE_COLUMNS.length}
                    title="暂无匹配的采销合同"
                    action={
                      activeFilters.length || search ? (
                        <Button onClick={resetAllFilters}>清空筛选</Button>
                      ) : undefined
                    }
                  />
                ) : filteredRows.map((row) => {
                  const { contract, product, quotaStatus, rowKey } = row
                  const expanded = Boolean(expandedKeys[rowKey])
                  const unit = product.agreedUnit || product.packageUnit || '箱'
                  const committed = product.inTransitPendingBoxQty + product.receivedBoxQty + product.closedVarianceBoxQty
                  const ratio =
                    product.agreedQuantity && product.agreedQuantity > 0
                      ? Math.min(100, Math.round((committed / product.agreedQuantity) * 100))
                      : 0
                  const relatedOrders = contract.orders.filter(
                    (o) => !product.productId || o.productId === product.productId,
                  )

                  return (
                    <Fragment key={rowKey}>
                      <tr className="pacta-row">
                        <td>
                          <div className="pacta-contract-cell">
                            <button
                              type="button"
                              className="pacta-expand-toggle"
                              aria-label={expanded ? '收起履约明细' : '展开履约明细'}
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedKeys((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))
                              }
                            >
                              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </button>
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">
                                {contract.originalContractNumber || contract.title}
                              </span>
                              <span className="pacta-row-code">{contract.code}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span
                            className={`pacta-badge ${
                              contract.contractKind === 'sale'
                                ? 'pacta-badge--sale'
                                : 'pacta-badge--purchase'
                            }`}
                          >
                            {contract.contractKind === 'sale' ? '销售' : '采购'}
                          </span>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{contract.counterpartyEntityNames.join('、') || '—'}</span>
                            {contract.customerGroupName ? (
                              <span className="pacta-cell-secondary">{contract.customerGroupName}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{product.productName}</span>
                            {product.productSpec ? (
                              <span className="pacta-cell-secondary">{product.productSpec}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="pacta-cell-secondary">
                          {contract.effectiveDate || '—'} ~ {contract.expiryDate || '长期'}
                        </td>
                        <td className="pacta-num">
                          {product.isFrameworkUnlimited || product.agreedQuantity == null ? (
                            <span className="pacta-badge">框架不限量</span>
                          ) : (
                            <div className="pacta-cell-stack">
                              <span>
                                {product.agreedQuantity.toLocaleString('zh-CN')} {unit}
                              </span>
                              {product.agreedQtyTon != null ? (
                                <span className="pacta-cell-secondary">{product.agreedQtyTon} 吨</span>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="pacta-num">
                          <div className="pacta-cell-stack">
                            <span>{formatQtyPair(product.inTransitPendingBoxQty, product.inTransitPendingTon, unit)}</span>
                            <span className="pacta-cell-secondary">
                              待排 {product.orderedPendingPickupBoxQty} · 在途 {product.pickedUpInTransitBoxQty}
                            </span>
                          </div>
                        </td>
                        <td className="pacta-num">
                          {formatQtyPair(product.receivedBoxQty, product.receivedTon, unit)}
                        </td>
                        <td className="pacta-num">
                          {product.isFrameworkUnlimited || product.remainingAvailableQty == null ? (
                            <span className="pacta-cell-secondary">
                              已执行 {committed.toLocaleString('zh-CN')} {unit}
                            </span>
                          ) : (
                            <div className="pacta-quota-bar">
                              <span
                                className={
                                  quotaStatus === 'over'
                                    ? 'pacta-remaining-over'
                                    : quotaStatus === 'low'
                                      ? 'pacta-remaining-warn'
                                      : undefined
                                }
                              >
                                {product.remainingAvailableQty < 0
                                  ? `超发 ${Math.abs(product.remainingAvailableQty)} ${unit}`
                                  : `${product.remainingAvailableQty.toLocaleString('zh-CN')} ${unit}`}
                                {product.remainingAvailableTon != null
                                  ? ` (${product.remainingAvailableTon}t)`
                                  : ''}
                              </span>
                              <div className="pacta-quota-track" aria-hidden="true">
                                <div
                                  className={`pacta-quota-fill${
                                    quotaStatus === 'over'
                                      ? ' pacta-quota-fill--over'
                                      : quotaStatus === 'low'
                                        ? ' pacta-quota-fill--warn'
                                        : ''
                                  }`}
                                  style={{ width: `${ratio}%` }}
                                />
                              </div>
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="pacta-row-actions">
                            <Button
                              icon={<Pencil size={13} aria-hidden="true" />}
                              onClick={() => setEditingContractId(contract.contractId)}
                            >
                              编辑合同
                            </Button>
                            <Button
                              variant="primary"
                              icon={<Plus size={14} aria-hidden="true" />}
                              onClick={() => {
                                if (onOpenOrderForContract) {
                                  onOpenOrderForContract({
                                    contractId: contract.contractId,
                                    productId: product.productId,
                                  })
                                } else {
                                  openOrderModal(contract, product)
                                }
                              }}
                            >
                              录入订单
                            </Button>
                          </div>
                        </td>
                      </tr>

                      {expanded ? (
                        <tr className="pacta-expanded-row">
                          <td colSpan={CONTRACT_TABLE_COLUMNS.length}>
                            {relatedOrders.length === 0 ? (
                              <span className="pacta-cell-secondary">该合同下暂无履约订单</span>
                            ) : (
                              <table className="pacta-subtable">
                                <thead>
                                  <tr>
                                    <th>批次号</th>
                                    <th>状态</th>
                                    <th>日期（下单 / 提货 / 到货）</th>
                                    <th>发货大仓 → 收货仓</th>
                                    <th>车牌</th>
                                    <th className="pacta-num">订单量</th>
                                    <th className="pacta-num">提货量</th>
                                    <th className="pacta-num">实收量</th>
                                    <th style={{ textAlign: 'right' }}>操作</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {relatedOrders.map((order) => (
                                    <tr key={order.allocationId} className="pacta-subrow">
                                      <td>
                                        <span className="pacta-row-code">{order.batchCode}</span>
                                        {order.allocationMode === 'cross_contract_split' ? (
                                          <span className="pacta-badge pacta-badge--warn" style={{ marginLeft: 6 }}>
                                            跨合同拆分
                                          </span>
                                        ) : null}
                                      </td>
                                      <td>
                                        <span
                                          className={`pacta-badge ${
                                            order.receiptStatus === 'received'
                                              ? 'pacta-badge--success'
                                              : order.receiptStatus === 'received_with_variance'
                                                ? 'pacta-badge--warn'
                                                : order.pickupStatus === 'picked_up'
                                                  ? 'pacta-badge--purchase'
                                                  : ''
                                          }`}
                                        >
                                          {order.receiptStatus === 'received'
                                            ? '已实收'
                                            : order.receiptStatus === 'received_with_variance'
                                              ? `差异实收(差${order.varianceBoxQty ?? 0})`
                                              : order.pickupStatus === 'picked_up'
                                                ? '在途待收'
                                                : '待排车'}
                                        </span>
                                      </td>
                                      <td className="pacta-cell-secondary">
                                        {order.orderDate || '—'} / {order.pickupDate || '—'} / {order.arrivalDate || '—'}
                                      </td>
                                      <td>
                                        {order.shipFromWarehouseName || '未定大仓'} → {order.shipToLocationName || order.destinationCity || '—'}
                                      </td>
                                      <td>{order.vehicleNumber || '待排车'}</td>
                                      <td className="pacta-num">
                                        {order.allocatedOrderedBoxQty} {order.packageUnit}
                                      </td>
                                      <td className="pacta-num">
                                        {order.allocatedPickupBoxQty != null ? `${order.allocatedPickupBoxQty} ${order.packageUnit}` : '—'}
                                      </td>
                                      <td className="pacta-num">
                                        {order.allocatedReceivedBoxQty != null ? `${order.allocatedReceivedBoxQty} ${order.packageUnit}` : '—'}
                                      </td>
                                      <td style={{ textAlign: 'right' }}>
                                        <div className="pacta-row-actions">
                                          <TextAction
                                            icon={<Truck size={13} aria-hidden="true" />}
                                            onClick={() => onOpenDispatchBatch(order.dispatchBatchId)}
                                          >
                                            {order.pickupStatus === 'pending_pickup' ? '排车制单' : '提货与实收'}
                                          </TextAction>
                                          <TextAction
                                            danger
                                            className="pacta-row-secondary-action"
                                            onClick={() => void handleCancelBatch(order.dispatchBatchId, order.batchCode)}
                                          >
                                            作废
                                          </TextAction>
                                        </div>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </section>

      <Modal
        open={Boolean(orderModal)}
        onClose={() => setOrderModal(null)}
        title={
          orderModal
            ? `录入订单 · ${orderModal.contract.originalContractNumber || orderModal.contract.code}`
            : '录入订单'
        }
        mobilePresentation="sheet"
      >
        {orderModal ? (
          <div className="pacta-form-stack">
            <div className="pacta-summary-strip">
              <div className="pacta-summary-metric">
                <span>产品规格</span>
                <strong>
                  {orderModal.product.productName}
                  {orderModal.product.productSpec ? ` (${orderModal.product.productSpec})` : ''}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>约定总量</span>
                <strong>
                  {orderModal.product.isFrameworkUnlimited || orderModal.product.agreedQuantity == null
                    ? '框架不限量'
                    : `${orderModal.product.agreedQuantity} ${orderModal.product.agreedUnit || '箱'}`}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>在途待收</span>
                <strong>{orderModal.product.inTransitPendingBoxQty} 箱</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>剩余可用</span>
                <strong
                  className={
                    (orderModal.product.remainingAvailableQty ?? 0) < 0 ? 'pacta-remaining-over' : undefined
                  }
                >
                  {orderModal.product.isFrameworkUnlimited || orderModal.product.remainingAvailableQty == null
                    ? '不限量'
                    : `${orderModal.product.remainingAvailableQty} ${orderModal.product.agreedUnit || '箱'}`}
                </strong>
              </div>
            </div>

            {orderError ? <InlineStatus status="error" message={orderError} /> : null}

            <FormGrid>
              <NumericField
                label={`订单数量（${orderModal.product.packageUnit || '箱'}）`}
                value={orderedBoxQty}
                onChange={setOrderedBoxQty}
                required
                placeholder="输入箱数"
                description={
                  orderedBoxQty && orderModal.product.unitWeightKg
                    ? `折合 ${formatTons(Number.parseInt(orderedBoxQty, 10), orderModal.product.unitWeightKg) || '0'} 吨`
                    : undefined
                }
              />
              <SelectField
                label="业务性质"
                value={businessType}
                onChange={(v) => setBusinessType((v as PactaBusinessType) || 'normal_trade')}
                options={BUSINESS_TYPE_OPTIONS}
                showEmptyOption={false}
              />
              <SelectField
                label={orderModal.contract.contractKind === 'sale' ? '配对上游采购合同（可选）' : '配对下游销售合同（可选）'}
                value={pairedContractId}
                onChange={setPairedContractId}
                options={pairedContractOptions}
                emptyLabel="暂不配对"
              />
              <Field
                label="实际收货公司抬头"
                value={receivingCompanyName}
                onChange={setReceivingCompanyName}
                placeholder="如集团下属分子公司名称"
              />
              <SelectField
                label="计划发货大仓"
                value={shipFromWarehouseId}
                onChange={setShipFromWarehouseId}
                options={catalog.shipFromWarehouses.map((w) => ({
                  value: w.id,
                  label: `${w.name}${w.locationKind === 'xsy_port_warehouse' ? '（港口大仓）' : ''}`,
                }))}
                emptyLabel="排车时再定"
              />
              <SelectField
                label="客户收货仓 / DC"
                value={shipToLocationId}
                onChange={(v) => {
                  setShipToLocationId(v)
                  const loc = catalog.locations.find((l) => l.id === v)
                  if (loc?.region && !destinationCity) setDestinationCity(loc.region)
                }}
                options={catalog.receivingWarehouses.map((w) => ({
                  value: w.id,
                  label: `${w.name}${w.region ? ` · ${w.region}` : ''}`,
                }))}
                emptyLabel="请选择收货仓"
              />
              <Field label="送达城市" value={destinationCity} onChange={setDestinationCity} placeholder="如：江苏昆山" />
              <Field label="下单日期" type="date" value={orderDate} onChange={setOrderDate} />
              <Field label="要求到货日期" type="date" value={arrivalDate} onChange={setArrivalDate} />
            </FormGrid>

            <TextAreaField
              label="订单备注"
              value={orderNotes}
              onChange={setOrderNotes}
              rows={2}
              placeholder="可选填写交货批次要求或特殊说明"
            />

            {splitLoading ? <InlineStatus status="saving" message="正在测算跨合同尾量顺延拆分..." /> : null}
            {splitPreview && splitPreview.needsSplit ? (
              <div className="pacta-split-preview" role="status">
                <div className="pacta-split-preview__title">
                  旧合同尾量不足（可用 {splitPreview.primaryAvailableBoxQty ?? 0} 箱），已自动生成跨合同顺延拆分方案：
                </div>
                <div className="pacta-split-list">
                  {splitPreview.allocations.map((alloc) => (
                    <div key={`${alloc.folioContractId}-${alloc.splitSequence}`} className="pacta-split-item">
                      <span>
                        {alloc.splitSequence === 0 ? '① 结清旧合同' : `② 顺延新合同`}：
                        <strong>{alloc.originalContractNumber || alloc.contractCode}</strong>
                      </span>
                      <span>
                        {alloc.allocatedBoxQty} 箱{alloc.allocatedTon != null ? `（${alloc.allocatedTon} 吨）` : ''}
                      </span>
                    </div>
                  ))}
                  {splitPreview.overflowPendingBoxQty > 0 ? (
                    <div className="pacta-split-item pacta-remaining-over">
                      <span>无可用续签合同，超出部分将进入「待归属单据」</span>
                      <span>{splitPreview.overflowPendingBoxQty} 箱</span>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            <ModalActions>
              <Button onClick={() => setOrderModal(null)}>取消</Button>
              <Button loading={submittingOrder} onClick={() => void handleSubmitOrder(false)}>
                仅保存订单
              </Button>
              <Button
                variant="primary"
                loading={submittingOrder}
                onClick={() => void handleSubmitOrder(true)}
              >
                保存并前往提货制单
              </Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>

      <ContractEditorModal
        open={Boolean(editingContractId)}
        apiBasePath={TRADA_API_BASE_PATHS.pacta}
        sessionExpiredEventName={SESSION_EXPIRED_EVENT}
        contractId={editingContractId}
        onClose={() => {
          setEditingContractId(null)
          onClearExternalEditContractId?.()
        }}
        onOpenDuplicateContract={(dup) => setEditingContractId(dup.id)}
        onSaved={() => {
          toast('合同已更新')
          void loadContracts()
          onDataChanged()
        }}
      />
    </Page>
  )
}
