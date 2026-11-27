import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, Truck } from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import {
  DataTableColumnGroup,
  TableEmptyState,
  TableFilterHeader,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumnSpec,
  type TableActiveFilter,
} from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { formatTons, todayDateString } from '../draftBuilder'
import type {
  CrossContractSplitPreview,
  PactaBusinessType,
  PactaCatalog,
  PactaContractOrderItem,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaUserProfile,
} from '../types'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type OrderStatusKey = 'pending_pickup' | 'in_transit' | 'received' | 'variance'

interface OrderRow {
  contract: PactaContractSummary
  order: PactaContractOrderItem
  statusKey: OrderStatusKey
}

export interface PendingOrderTarget {
  contractId: string
  productId: string
}

const BUSINESS_TYPE_OPTIONS: Array<{ value: PactaBusinessType; label: string }> = [
  { value: 'normal_trade', label: '普通采销' },
  { value: 'stockpile', label: '囤货' },
  { value: 'transfer', label: '调货' },
  { value: 'sample', label: '样品' },
]

const ORDER_STATUS_LABELS: Record<OrderStatusKey, string> = {
  pending_pickup: '待排车',
  in_transit: '在途待收',
  received: '已实收',
  variance: '差异实收',
}

const ORDER_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'batch', width: 'identity', minWidth: 148 },
  { key: 'status', width: 'status', minWidth: 100 },
  { key: 'contract', width: 'identity', minWidth: 168 },
  { key: 'counterparty', width: 'wide-content', minWidth: 176 },
  { key: 'product', width: 'content', minWidth: 144 },
  { key: 'dates', width: 'date', minWidth: 156 },
  { key: 'warehouses', width: 'content', minWidth: 156 },
  { key: 'vehicle', width: 'content', minWidth: 112 },
  { key: 'orderedQty', width: 'quantity', minWidth: 96 },
  { key: 'pickupQty', width: 'quantity', minWidth: 96 },
  { key: 'receivedQty', width: 'quantity', minWidth: 96 },
  { key: 'actions', width: 'actions', minWidth: 148 },
]

function classifyOrderStatus(order: PactaContractOrderItem): OrderStatusKey {
  if (order.receiptStatus === 'received') return 'received'
  if (order.receiptStatus === 'received_with_variance') return 'variance'
  if (order.pickupStatus === 'picked_up') return 'in_transit'
  return 'pending_pickup'
}

export function OrdersPage({
  catalog,
  preferences,
  initialOrderTarget,
  onClearInitialOrderTarget,
  onOpenDispatchBatch,
  onDataChanged,
}: {
  catalog: PactaCatalog
  preferences: PactaUserProfile | null
  initialOrderTarget: PendingOrderTarget | null
  onClearInitialOrderTarget: () => void
  onOpenDispatchBatch: (batchId: string) => void
  onDataChanged: () => void
}) {
  const [contracts, setContracts] = useState<PactaContractSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>('all')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string[]>([])

  // Order Entry Modal state
  const [orderModalOpen, setOrderModalOpen] = useState(false)
  const [selectedContractId, setSelectedContractId] = useState('')
  const [selectedProductId, setSelectedProductId] = useState('')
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
      const data = await api.listContracts({ kind: 'all', status: 'active' })
      setContracts(data.contracts)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载订单台账失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadContracts()
  }, [])

  const openOrderModalFor = (contract: PactaContractSummary | null, product: PactaContractProductProgress | null) => {
    const resolvedContract = contract ?? contracts[0] ?? null
    const resolvedProduct = product ?? resolvedContract?.productProgress[0] ?? null
    setSelectedContractId(resolvedContract?.contractId ?? '')
    setSelectedProductId(resolvedProduct?.productId ?? '')
    setOrderedBoxQty('')
    setBusinessType('normal_trade')
    setPairedContractId('')
    setReceivingCompanyName(resolvedContract?.counterpartyEntityNames[0] ?? '')
    setShipFromWarehouseId(preferences?.favoriteWarehouseIds?.[0] ?? catalog.shipFromWarehouses[0]?.id ?? '')
    setShipToLocationId('')
    setDestinationCity('')
    setOrderDate(todayDateString())
    setArrivalDate('')
    setOrderNotes('')
    setSplitPreview(null)
    setOrderError('')
    setOrderModalOpen(true)
  }

  // Deep-link from 合同台账 row action -> open Order Entry Modal pre-filled
  useEffect(() => {
    if (!initialOrderTarget || loading || contracts.length === 0) return
    const targetContract = contracts.find((c) => c.contractId === initialOrderTarget.contractId) ?? null
    const targetProduct =
      targetContract?.productProgress.find((p) => p.productId === initialOrderTarget.productId) ??
      targetContract?.productProgress[0] ??
      null
    openOrderModalFor(targetContract, targetProduct)
    onClearInitialOrderTarget()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderTarget, loading, contracts])

  const selectedContract = useMemo(
    () => contracts.find((c) => c.contractId === selectedContractId) ?? null,
    [contracts, selectedContractId],
  )

  const selectedProduct = useMemo(
    () => selectedContract?.productProgress.find((p) => p.productId === selectedProductId) ?? null,
    [selectedContract, selectedProductId],
  )

  // Trigger live cross-contract tail split preview whenever ordered qty exceeds remaining available quota
  useEffect(() => {
    if (!orderModalOpen || !selectedContract || !selectedProduct || !selectedProduct.productId) {
      setSplitPreview(null)
      return
    }
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setSplitPreview(null)
      return
    }
    if (
      selectedProduct.isFrameworkUnlimited ||
      selectedProduct.remainingAvailableQty == null ||
      selectedProduct.remainingAvailableQty >= qty
    ) {
      setSplitPreview(null)
      return
    }

    let cancelled = false
    setSplitLoading(true)
    const timer = window.setTimeout(() => {
      void api
        .previewSplit({
          primaryContractId: selectedContract.contractId,
          productId: selectedProduct.productId,
          requestedBoxQty: qty,
          unitWeightKg: selectedProduct.unitWeightKg,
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
  }, [orderModalOpen, selectedContract, selectedProduct, orderedBoxQty])

  const pairedContractOptions = useMemo(() => {
    if (!selectedContract) return []
    const oppositeKind = selectedContract.contractKind === 'sale' ? 'purchase' : 'sale'
    return contracts
      .filter(
        (c) =>
          c.contractKind === oppositeKind &&
          (!selectedProduct?.productId || c.productProgress.some((p) => p.productId === selectedProduct.productId)),
      )
      .map((c) => ({
        value: c.contractId,
        label: `${c.originalContractNumber || c.code} · ${c.counterpartyEntityNames[0] || c.title}`,
      }))
  }, [selectedContract, selectedProduct, contracts])

  const rows = useMemo<OrderRow[]>(() => {
    const out: OrderRow[] = []
    for (const contract of contracts) {
      for (const order of contract.orders) {
        out.push({
          contract,
          order,
          statusKey: classifyOrderStatus(order),
        })
      }
    }
    return out
  }, [contracts])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter(({ contract, order, statusKey }) => {
      if (kindFilter !== 'all' && contract.contractKind !== kindFilter) return false
      if (statusFilter.length && !statusFilter.includes(statusKey)) return false
      if (q) {
        const hay = [
          order.batchCode,
          contract.code,
          contract.originalContractNumber,
          contract.title,
          contract.customerGroupName,
          ...contract.counterpartyEntityNames,
          order.productName,
          order.vehicleNumber,
          order.shipFromWarehouseName,
          order.shipToLocationName,
          order.destinationCity,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, kindFilter, statusFilter, search])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
    if (statusFilter.length) {
      list.push({
        key: 'status',
        label: '状态',
        value: statusFilter.map((v) => ORDER_STATUS_LABELS[v as OrderStatusKey] ?? v).join('、'),
        onRemove: () => setStatusFilter([]),
      })
    }
    return list
  }, [statusFilter])

  const handleSubmitOrder = async (jumpToDispatch: boolean) => {
    if (!selectedContract || !selectedProduct) {
      setOrderError('请先选择关联合同与产品')
      return
    }
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setOrderError('请输入正整数订单箱数')
      return
    }
    if (!selectedProduct.productId) {
      setOrderError('该合同尚未绑定标准产品，请先在合同台账维护合同产品')
      return
    }

    setSubmittingOrder(true)
    setOrderError('')
    try {
      const direction: 'sale' | 'purchase' = selectedContract.contractKind === 'purchase' ? 'purchase' : 'sale'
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
          folioContractId: selectedContract.contractId,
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
        selectedContract.counterpartyEntityIds[0] &&
        preferences?.customerHeaderDefaults?.[selectedContract.counterpartyEntityIds[0]]
          ? preferences.customerHeaderDefaults[selectedContract.counterpartyEntityIds[0]]
          : null
      const defaultServiceId = selectedContract.ownEntityIds[0] || catalog.serviceCompanies[0]?.id || null

      const hasOverflowPending = Boolean(splitPreview && splitPreview.overflowPendingBoxQty > 0)
      const contractNumbers =
        splitPreview && splitPreview.needsSplit
          ? splitPreview.allocations.map((a) => a.originalContractNumber || a.contractCode).filter(Boolean).join(' / ')
          : selectedContract.originalContractNumber || selectedContract.code

      const created = await api.createOrder({
        businessType,
        attributionStatus: hasOverflowPending ? 'pending_attribution' : 'matched',
        attributionReason: hasOverflowPending
          ? `合同尾量超出 ${splitPreview!.overflowPendingBoxQty} 箱，待续签新合同建档后归属`
          : null,
        customerGroupId: selectedContract.customerGroupId,
        customerEntityId: direction === 'sale' ? (selectedContract.counterpartyEntityIds[0] ?? null) : null,
        receivingCompanyName: receivingCompanyName.trim() || null,
        upstreamEntityId: direction === 'purchase' ? (selectedContract.counterpartyEntityIds[0] ?? null) : null,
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
            productId: selectedProduct.productId,
            packageUnit: selectedProduct.packageUnit || '箱',
            unitWeightKg: selectedProduct.unitWeightKg,
            orderedBoxQty: qty,
            allocations,
          },
        ],
      })

      toast(`已录入订单 ${created.batchCode}${splitPreview?.needsSplit ? '（已跨合同顺延拆分）' : ''}`)
      setOrderModalOpen(false)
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
      await api.cancelBatch(batchId, '从订单管理页作废')
      toast(`已作废批次 ${batchCode}`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
    }
  }

  const resetAllFilters = () => {
    setSearch('')
    setStatusFilter([])
  }

  return (
    <Page
      title="订单管理"
      action={
        <PageActions>
          <Button
            variant="primary"
            icon={<Plus size={14} aria-hidden="true" />}
            disabled={contracts.length === 0}
            onClick={() => openOrderModalFor(null, null)}
          >
            录入订单
          </Button>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadContracts()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        <TableToolbar
          label="筛选订单"
          activeFilters={activeFilters}
          onReset={activeFilters.length || search ? resetAllFilters : undefined}
          summary={`共 ${filteredRows.length} 笔订单`}
        >
          <SegmentedControl
            ariaLabel="合同方向"
            value={kindFilter}
            onChange={(v) => setKindFilter(v as ContractKindFilter)}
            options={[
              { value: 'all', label: '全部采销' },
              { value: 'sale', label: '销售订单' },
              { value: 'purchase', label: '采购订单' },
            ]}
          />
          <SearchField
            ariaLabel="搜索批次号、合同号、主体、产品或车牌"
            className="pacta-toolbar-search"
            placeholder="搜索批次号、合同号、主体、产品、车牌..."
            value={search}
            onValueChange={setSearch}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载订单明细..." />
        ) : (
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={ORDER_TABLE_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>批次号</th>
                  <th>
                    <TableFilterHeader
                      label="状态"
                      active={statusFilter.length > 0}
                      filter={({ close }) => (
                        <TableFilterOptions
                          label="状态"
                          options={(Object.keys(ORDER_STATUS_LABELS) as OrderStatusKey[]).map((k) => ({
                            value: k,
                            label: ORDER_STATUS_LABELS[k],
                          }))}
                          value={statusFilter}
                          onChange={setStatusFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      )}
                    />
                  </th>
                  <th>关联合同</th>
                  <th>往来主体 / 集团</th>
                  <th>产品</th>
                  <th>下单 / 提货 / 到货</th>
                  <th>发货大仓 → 收货仓</th>
                  <th>车牌</th>
                  <th className="pacta-num">订单量</th>
                  <th className="pacta-num">提货量</th>
                  <th className="pacta-num">实收量</th>
                  <th className="pacta-actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <TableEmptyState
                    colSpan={ORDER_TABLE_COLUMNS.length}
                    title="暂无履约订单"
                    action={
                      activeFilters.length || search ? (
                        <Button onClick={resetAllFilters}>清空筛选</Button>
                      ) : contracts.length > 0 ? (
                        <Button variant="primary" icon={<Plus size={14} aria-hidden="true" />} onClick={() => openOrderModalFor(null, null)}>
                          录入订单
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  filteredRows.map(({ contract, order }) => (
                    <tr key={`${contract.contractId}:${order.allocationId}`} className="pacta-row">
                      <td>
                        <div className="pacta-cell-stack">
                          <span className="pacta-row-code">{order.batchCode}</span>
                          {order.allocationMode === 'cross_contract_split' ? (
                            <span className="pacta-badge pacta-badge--warn">跨合同拆分</span>
                          ) : null}
                        </div>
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
                      <td>
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">
                            {contract.originalContractNumber || contract.title}
                          </span>
                          <span className="pacta-row-code">{contract.code}</span>
                        </div>
                      </td>
                      <td>
                        <div className="pacta-cell-stack">
                          <span>{contract.counterpartyEntityNames.join('、') || '—'}</span>
                          {contract.customerGroupName ? (
                            <span className="pacta-cell-secondary">{contract.customerGroupName}</span>
                          ) : null}
                        </div>
                      </td>
                      <td>{order.productName}</td>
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
                      <td className="pacta-actions-col">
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
                  ))
                )}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </section>

      <Modal
        open={orderModalOpen}
        onClose={() => setOrderModalOpen(false)}
        title={
          selectedContract
            ? `录入订单 · ${selectedContract.originalContractNumber || selectedContract.code}`
            : '录入订单'
        }
        mobilePresentation="sheet"
      >
        <div className="pacta-form-stack">
          <FormGrid>
            <SelectField
              label="关联合同"
              value={selectedContractId}
              onChange={(id) => {
                setSelectedContractId(id)
                const nextContract = contracts.find((c) => c.contractId === id) ?? null
                setSelectedProductId(nextContract?.productProgress[0]?.productId ?? '')
                setReceivingCompanyName(nextContract?.counterpartyEntityNames[0] ?? '')
                setPairedContractId('')
              }}
              options={contracts.map((c) => ({
                value: c.contractId,
                label: `[${c.contractKind === 'sale' ? '销售' : '采购'}] ${c.originalContractNumber || c.code} · ${c.counterpartyEntityNames[0] || c.title}`,
              }))}
              required
            />
            <SelectField
              label="合同产品"
              value={selectedProductId}
              onChange={setSelectedProductId}
              options={(selectedContract?.productProgress ?? []).map((p) => ({
                value: p.productId,
                label: `${p.productName}${p.productSpec ? ` (${p.productSpec})` : ''}`,
              }))}
              required
            />
          </FormGrid>

          {selectedProduct ? (
            <div className="pacta-summary-strip">
              <div className="pacta-summary-metric">
                <span>产品规格</span>
                <strong>
                  {selectedProduct.productName}
                  {selectedProduct.productSpec ? ` (${selectedProduct.productSpec})` : ''}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>约定总量</span>
                <strong>
                  {selectedProduct.isFrameworkUnlimited || selectedProduct.agreedQuantity == null
                    ? '框架不限量'
                    : `${selectedProduct.agreedQuantity} ${selectedProduct.agreedUnit || '箱'}`}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>在途待收</span>
                <strong>{selectedProduct.inTransitPendingBoxQty} 箱</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>剩余可用</span>
                <strong
                  className={
                    (selectedProduct.remainingAvailableQty ?? 0) < 0 ? 'pacta-remaining-over' : undefined
                  }
                >
                  {selectedProduct.isFrameworkUnlimited || selectedProduct.remainingAvailableQty == null
                    ? '不限量'
                    : `${selectedProduct.remainingAvailableQty} ${selectedProduct.agreedUnit || '箱'}`}
                </strong>
              </div>
            </div>
          ) : null}

          {orderError ? <InlineStatus status="error" message={orderError} /> : null}

          <FormGrid>
            <NumericField
              label={`订单数量（${selectedProduct?.packageUnit || '箱'}）`}
              value={orderedBoxQty}
              onChange={setOrderedBoxQty}
              required
              placeholder="输入箱数"
              description={
                orderedBoxQty && selectedProduct?.unitWeightKg
                  ? `折合 ${formatTons(Number.parseInt(orderedBoxQty, 10), selectedProduct.unitWeightKg) || '0'} 吨`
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
              label={
                selectedContract?.contractKind === 'sale'
                  ? '配对上游采购合同（可选）'
                  : '配对下游销售合同（可选）'
              }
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
                      {alloc.splitSequence === 0 ? '① 结清旧合同' : '② 顺延新合同'}：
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
            <Button onClick={() => setOrderModalOpen(false)}>取消</Button>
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
      </Modal>
    </Page>
  )
}
