import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, Truck } from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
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
import { getContractsCache } from '../dataCache'
import type {
  PactaContractOrderItem,
  PactaContractSummary,
} from '../types'
import type { OrderEntryLaunch } from '../draftLaunch'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type OrderStatusKey = 'pending_pickup' | 'in_transit' | 'received' | 'variance'

interface OrderRow {
  contract: PactaContractSummary
  order: PactaContractOrderItem
  statusKey: OrderStatusKey
}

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
  refreshKey = 0,
  onLaunchOrderEntry,
  onOpenDispatchBatch,
  onDataChanged,
}: {
  refreshKey?: number
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenDispatchBatch: (batchId: string) => void
  onDataChanged: () => void
}) {
  const ordersCache = getContractsCache('all', 'active')
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => ordersCache.read()?.contracts ?? [])
  const [loading, setLoading] = useState(() => !ordersCache.read())
  const [error, setError] = useState('')
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>('all')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string[]>([])

  const loadContracts = async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background && ordersCache.read())
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listContracts({ kind: 'all', status: 'active' })
      ordersCache.write(data)
      setContracts(data.contracts)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载订单台账失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }

  useEffect(() => {
    void loadContracts({ background: Boolean(ordersCache.read()) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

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
            onClick={() => onLaunchOrderEntry({ mode: 'direct', primaryAction: 'order' })}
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
                        <Button onClick={resetAllFilters}>清除筛选</Button>
                      ) : contracts.length > 0 ? (
                        <Button
                          variant="primary"
                          icon={<Plus size={14} aria-hidden="true" />}
                          onClick={() => onLaunchOrderEntry({ mode: 'direct', primaryAction: 'order' })}
                        >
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
                        {order.shipFromWarehouseName || '待定仓库'} → {order.shipToLocationName || order.destinationCity || '—'}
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
    </Page>
  )
}
