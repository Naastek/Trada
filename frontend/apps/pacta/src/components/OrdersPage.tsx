import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileText, Layers, Paperclip, Plus, RefreshCw, Trash2, Truck } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page, useConfirmDialog } from '@trada/ui/surfaces'
import {
  DataTable,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumn,
  type DataTableRowContextMenuItem,
  type TableActiveFilter,
  type TableViewPresetInput,
} from '@trada/ui/table'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import { getContractsCache } from '../dataCache'
import { todayDateString } from '../draftBuilder'
import type {
  PactaCatalog,
  PactaContractOrderItem,
  PactaContractSummary,
} from '../types'
import type { OrderEntryLaunch } from '../draftLaunch'
import { BatchOrderEntryPanel } from './BatchOrderEntryPanel'
import { ReceiptConfirmModal, type ReceiptModalTarget } from './ReceiptConfirmModal'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type OrderStatusKey = 'pending_pickup' | 'in_transit' | 'received' | 'variance'
type OrdersViewTab = 'list' | 'batch-entry'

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

const ORDER_PRESET_VIEWS: readonly TableViewPresetInput[] = [
  {
    id: 'default',
    name: '全部订单',
    config: { frozenCols: ['batch'] },
  },
  {
    id: 'by_status',
    name: '按履约状态',
    config: { groupBy: 'status', frozenCols: ['batch'] },
  },
  {
    id: 'by_product',
    name: '按产品分组',
    config: { groupBy: 'product', frozenCols: ['batch'] },
  },
]

function classifyOrderStatus(order: PactaContractOrderItem): OrderStatusKey {
  if (order.receiptStatus === 'received') return 'received'
  if (order.receiptStatus === 'received_with_variance') return 'variance'
  if (order.pickupStatus === 'picked_up') return 'in_transit'
  return 'pending_pickup'
}

export function OrdersPage({
  catalog,
  refreshKey = 0,
  onLaunchOrderEntry,
  onOpenDispatchBatch,
  onOpenVariances,
  onDataChanged,
}: {
  catalog: PactaCatalog
  refreshKey?: number
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenDispatchBatch: (batchId: string) => void
  onOpenVariances?: () => void
  onDataChanged: () => void
}) {
  const ordersCache = getContractsCache('all', 'active')
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => ordersCache.read()?.contracts ?? [])
  const [loading, setLoading] = useState(() => !ordersCache.read())
  const [error, setError] = useState('')
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>('all')
  const [statusFilter, setStatusFilter] = useState<string[]>([])
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([])
  const [batchTabOpen, setBatchTabOpen] = useState(false)
  const [batchTabDirty, setBatchTabDirty] = useState(false)
  const [activeTab, setActiveTab] = useState<OrdersViewTab>('list')
  const [receiptTarget, setReceiptTarget] = useState<ReceiptModalTarget | null>(null)

  const openReceiptModalForOrder = (contract: PactaContractSummary, order: PactaContractOrderItem) => {
    setReceiptTarget({
      fulfillmentLineId: order.fulfillmentLineId,
      dispatchBatchId: order.dispatchBatchId,
      batchCode: order.batchCode,
      productName: order.productName,
      packageUnit: order.packageUnit,
      orderedBoxQty: order.lineOrderedBoxQty ?? order.allocatedOrderedBoxQty,
      pickupBoxQty: order.linePickupBoxQty ?? order.allocatedPickupBoxQty,
      receivedBoxQty: order.lineReceivedBoxQty ?? order.allocatedReceivedBoxQty,
      actualReceivedDate: order.actualReceivedDate,
      varianceReason: order.varianceReason,
      varianceDisposition: order.varianceDisposition,
      receiptStatus: order.receiptStatus,
      receiptFiles: order.receiptFiles ?? [],
      counterpartyLabel:
        order.receivingCompanyName ||
        order.counterpartyName ||
        contract.counterpartyEntityNames[0] ||
        contract.customerGroupName ||
        null,
      vehicleNumber: order.vehicleNumber,
    })
  }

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
    return rows.filter(({ contract, statusKey }) => {
      if (kindFilter !== 'all' && contract.contractKind !== kindFilter) return false
      if (statusFilter.length && !statusFilter.includes(statusKey)) return false
      return true
    })
  }, [rows, kindFilter, statusFilter])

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

  const { confirm, confirmDialog } = useConfirmDialog()

  const handleCancelBatch = async (batchId: string, batchCode: string) => {
    const ok = await confirm({
      title: '确认作废发运批次',
      message: `确定作废批次 ${batchCode} 吗？`,
      impact: ['作废后该批次下的履约扣减将回滚，操作不可撤销。'],
      confirmLabel: '按住作废批次',
      confirmMode: 'hold',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await api.cancelBatch(batchId, '从订单管理页作废')
      toast(`已作废批次 ${batchCode}`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
    }
  }

  const handleQuickFullReceipt = async (order: PactaContractOrderItem) => {
    const qty = order.lineOrderedBoxQty ?? order.allocatedOrderedBoxQty
    try {
      await api.recordReceipt(order.fulfillmentLineId, {
        receivedBoxQty: qty,
        actualReceivedDate: todayDateString(),
        varianceDisposition: 'keep_open',
      })
      toast(`已确认足额实收 ${qty} ${order.packageUnit}（${order.batchCode}）`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '实收确认失败', 'error')
    }
  }

  const pendingSelectedBatchIds = useMemo(() => {
    const validPending = new Set(
      rows.filter(({ order }) => order.pickupStatus === 'pending_pickup').map(({ order }) => order.dispatchBatchId),
    )
    return selectedBatchIds.filter((id) => validPending.has(id))
  }, [rows, selectedBatchIds])

  const resetAllFilters = () => {
    setStatusFilter([])
  }

  const openBatchEntryTab = () => {
    setBatchTabOpen(true)
    setActiveTab('batch-entry')
  }

  const handleCloseTab = async (tabId: string) => {
    if (tabId !== 'batch-entry') return
    if (batchTabDirty) {
      const ok = await confirm({
        title: '放弃未保存的批量录单草稿',
        message: '批量录单工作表中还有尚未保存的订单行，关闭后将清空这些草稿。',
        confirmLabel: '确认关闭',
        confirmVariant: 'danger',
      })
      if (!ok) return
    }
    setBatchTabOpen(false)
    setBatchTabDirty(false)
    setActiveTab('list')
  }

  const tabOptions = useMemo<WorkspaceTab<OrdersViewTab>[]>(() => {
    const list: WorkspaceTab<OrdersViewTab>[] = [{ value: 'list', label: '订单台账', closable: false }]
    if (batchTabOpen) {
      list.push({
        value: 'batch-entry',
        label: '批量录单',
        closable: true,
        dirty: batchTabDirty,
      })
    }
    return list
  }, [batchTabOpen, batchTabDirty])

  return (
    <>
      <DocumentTabsBar
        label="订单管理标签"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
        onCloseTab={(tabId) => void handleCloseTab(tabId)}
        onAddTab={openBatchEntryTab}
        addTabLabel="批量录单"
        actions={
          activeTab === 'list' ? (
            <PageActions>
              {pendingSelectedBatchIds.length >= 2 ? (
                <Button
                  variant="primary"
                  icon={<Layers size={14} aria-hidden="true" />}
                  onClick={() =>
                    onLaunchOrderEntry({
                      mode: 'from_batch',
                      batchId: pendingSelectedBatchIds[0]!,
                      mergeBatchIds: pendingSelectedBatchIds.slice(1),
                    })
                  }
                >
                  拼车派单制单 ({pendingSelectedBatchIds.length})
                </Button>
              ) : null}
              <Button
                variant="primary"
                icon={<Plus size={14} aria-hidden="true" />}
                onClick={openBatchEntryTab}
              >
                批量录单
              </Button>
              <Button
                variant="secondary"
                icon={<FileText size={14} aria-hidden="true" />}
                onClick={() => onLaunchOrderEntry({ mode: 'direct', primaryAction: 'order' })}
              >
                去制单台
              </Button>
              <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadContracts()}>
                刷新
              </Button>
            </PageActions>
          ) : undefined
        }
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page title="订单管理">
          <section className="panel">
            <TableToolbar
              label="筛选订单"
              activeFilters={activeFilters}
              onReset={activeFilters.length ? resetAllFilters : undefined}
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
            </TableToolbar>

            {error ? (
              <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
            ) : null}
            {loading ? (
              <LoadingState message="正在加载订单明细..." />
            ) : (
              <DataTable<OrderRow>
                tableId="pacta.orders"
                viewMode="full"
                presetViews={ORDER_PRESET_VIEWS}
                ariaLabel="订单台账"
                rows={filteredRows}
                rowKey={({ contract, order }) => `${contract.contractId}:${order.allocationId}`}
                stickyFirstColumn
                emptyTitle="暂无履约订单"
                emptyAction={
                  activeFilters.length ? (
                    <Button onClick={resetAllFilters}>清除筛选</Button>
                  ) : (
                    <Button
                      variant="primary"
                      icon={<Plus size={14} aria-hidden="true" />}
                      onClick={openBatchEntryTab}
                    >
                      批量录单
                    </Button>
                  )
                }
            columns={[
              {
                key: 'batch',
                title: '批次号',
                width: 'identity',
                minWidth: 168,
                required: true,
                groupable: false,
                getValue: ({ order }) => order.batchCode,
                render: ({ order }) => {
                  const isPendingPickup = order.pickupStatus === 'pending_pickup'
                  const checked = selectedBatchIds.includes(order.dispatchBatchId)
                  return (
                    <div className="pacta-contract-cell">
                      {isPendingPickup ? (
                        <Checkbox
                          ariaLabel={`选择批次 ${order.batchCode} 参与拼车`}
                          checked={checked}
                          onCheckedChange={(next) =>
                            setSelectedBatchIds((prev) =>
                              next
                                ? prev.includes(order.dispatchBatchId)
                                  ? prev
                                  : [...prev, order.dispatchBatchId]
                                : prev.filter((id) => id !== order.dispatchBatchId),
                            )
                          }
                        />
                      ) : null}
                      <div className="pacta-cell-stack">
                        <span className="pacta-code-inline">
                          <span className="pacta-row-code">{order.batchCode}</span>
                          <CopyButton iconOnly label={`复制批次号 ${order.batchCode}`} value={order.batchCode} />
                        </span>
                        {order.allocationMode === 'cross_contract_split' ? (
                          <MicroStatus tone="warning">跨合同拆分</MicroStatus>
                        ) : null}
                      </div>
                    </div>
                  )
                },
              },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                minWidth: 108,
                filterType: 'enum',
                getValue: ({ statusKey }) => ORDER_STATUS_LABELS[statusKey],
                filterActive: statusFilter.length > 0,
                filterAriaLabel: '状态',
                filterControl: ({ close }) => (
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
                ),
                render: ({ order }) => (
                  <MicroStatus
                    tone={
                      order.receiptStatus === 'received'
                        ? 'ok'
                        : order.receiptStatus === 'received_with_variance'
                          ? 'warning'
                          : order.pickupStatus === 'picked_up'
                            ? 'info'
                            : 'neutral'
                    }
                  >
                    {order.receiptStatus === 'received'
                      ? '已实收'
                      : order.receiptStatus === 'received_with_variance'
                        ? `差异实收(差${order.varianceBoxQty ?? 0})`
                        : order.pickupStatus === 'picked_up'
                          ? '在途待收'
                          : '待排车'}
                  </MicroStatus>
                ),
              },
              {
                key: 'contract',
                title: '关联合同',
                width: 'identity',
                minWidth: 168,
                getValue: ({ contract }) => `${contract.title || contract.code} ${contract.code}`,
                render: ({ contract }) => (
                  <div className="pacta-cell-stack">
                    <span className="pacta-cell-primary">
                      {contract.title || contract.code}
                    </span>
                    <span className="pacta-row-code">{contract.code}</span>
                  </div>
                ),
              },
              {
                key: 'counterparty',
                title: '往来主体 / 集团',
                width: 'wide-content',
                minWidth: 176,
                filterType: 'enum',
                getValue: ({ contract }) => contract.counterpartyEntityNames.join('、') || contract.customerGroupName || '',
                render: ({ contract }) => (
                  <div className="pacta-cell-stack">
                    <span>{contract.counterpartyEntityNames.join('、') || '—'}</span>
                    {contract.customerGroupName ? (
                      <span className="pacta-cell-secondary">{contract.customerGroupName}</span>
                    ) : null}
                  </div>
                ),
              },
              {
                key: 'product',
                title: '产品',
                width: 'content',
                minWidth: 144,
                filterType: 'enum',
                getValue: ({ order }) => order.productName,
                render: ({ order }) => order.productName,
              },
              {
                key: 'dates',
                title: '下单 / 提货 / 到货',
                width: 'date',
                minWidth: 164,
                groupable: false,
                getValue: ({ order }) => order.orderDate || order.pickupDate || order.arrivalDate || '',
                render: ({ order }) => (
                  <span className="pacta-cell-secondary">
                    {order.orderDate || '—'} / {order.pickupDate || '—'} / {order.arrivalDate || '—'}
                  </span>
                ),
              },
              {
                key: 'warehouses',
                title: '发货大仓 → 收货仓',
                width: 'content',
                minWidth: 164,
                getValue: ({ order }) => `${order.shipFromWarehouseName || '待定仓库'} → ${order.shipToLocationName || order.destinationCity || '—'}`,
                render: ({ order }) =>
                  `${order.shipFromWarehouseName || '待定仓库'} → ${order.shipToLocationName || order.destinationCity || '—'}`,
              },
              {
                key: 'vehicle',
                title: '车牌',
                width: 'content',
                minWidth: 112,
                getValue: ({ order }) => order.vehicleNumber || '待排车',
                render: ({ order }) => order.vehicleNumber || '待排车',
              },
              {
                key: 'orderedQty',
                title: '订单量',
                width: 'quantity',
                minWidth: 104,
                numeric: true,
                groupable: false,
                getValue: ({ order }) => order.allocatedOrderedBoxQty,
                render: ({ order }) => `${order.allocatedOrderedBoxQty} ${order.packageUnit}`,
              },
              {
                key: 'pickupQty',
                title: '提货量',
                width: 'quantity',
                minWidth: 104,
                numeric: true,
                groupable: false,
                getValue: ({ order }) => order.allocatedPickupBoxQty ?? null,
                render: ({ order }) =>
                  order.allocatedPickupBoxQty != null ? `${order.allocatedPickupBoxQty} ${order.packageUnit}` : '—',
              },
              {
                key: 'receivedQty',
                title: '实收量',
                width: 'quantity',
                minWidth: 104,
                numeric: true,
                groupable: false,
                getValue: ({ order }) => order.allocatedReceivedBoxQty ?? null,
                render: ({ order }) =>
                  order.allocatedReceivedBoxQty != null ? `${order.allocatedReceivedBoxQty} ${order.packageUnit}` : '—',
              },
              {
                key: 'receiptFiles',
                title: '签收单',
                width: 'status',
                minWidth: 92,
                groupable: false,
                getValue: ({ order }) => order.receiptFileCount ?? order.receiptFiles?.length ?? 0,
                render: ({ contract, order }) => {
                  const count = order.receiptFileCount ?? order.receiptFiles?.length ?? 0
                  return count > 0 ? (
                    <TextAction
                      icon={<Paperclip size={13} aria-hidden="true" />}
                      onClick={() => openReceiptModalForOrder(contract, order)}
                    >
                      {count} 份
                    </TextAction>
                  ) : (
                    <span className="pacta-cell-secondary">—</span>
                  )
                },
              },
              ] satisfies DataTableColumn<OrderRow>[]}
              rowContextMenu={{
                exclusiveGroup: 'pacta-row-actions',
                title: ({ order }) => order.batchCode,
                subtitle: ({ contract, order }) => `${order.productName} · ${contract.title || contract.code}`,
                label: ({ order }) => `批次 ${order.batchCode} 操作`,
                items: ({ contract, order }) => {
                  const items: DataTableRowContextMenuItem[] = []
                  if (order.pickupStatus === 'pending_pickup') {
                    items.push({
                      key: 'dispatch',
                      label: '排车制单',
                      icon: <Truck size={14} aria-hidden="true" />,
                      onSelect: () => onOpenDispatchBatch(order.dispatchBatchId),
                    })
                  } else {
                    if (order.receiptStatus === 'pending_receipt') {
                      items.push(
                        {
                          key: 'quick-receipt',
                          label: '足额实收',
                          icon: <CheckCircle2 size={14} aria-hidden="true" />,
                          onSelect: () => void handleQuickFullReceipt(order),
                        },
                        {
                          key: 'receipt-modal',
                          label: '实收/签收单',
                          icon: <Paperclip size={14} aria-hidden="true" />,
                          onSelect: () => openReceiptModalForOrder(contract, order),
                        },
                      )
                    } else {
                      items.push({
                        key: 'receipt-modal',
                        label: '签收单/实收',
                        icon: <Paperclip size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order),
                      })
                    }
                    items.push({
                      key: 'workbench',
                      label: '进制单台',
                      icon: <FileText size={14} aria-hidden="true" />,
                      onSelect: () => onOpenDispatchBatch(order.dispatchBatchId),
                    })
                    if (onOpenVariances && (order.varianceBoxQty ?? 0) > 0) {
                      items.push({
                        key: 'variances',
                        label: '处理货损',
                        icon: <AlertTriangle size={14} aria-hidden="true" />,
                        onSelect: () => onOpenVariances(),
                      })
                    }
                  }
                  items.push({
                    key: 'cancel-batch',
                    label: '作废批次',
                    icon: <Trash2 size={14} aria-hidden="true" />,
                    variant: 'danger',
                    onSelect: () => void handleCancelBatch(order.dispatchBatchId, order.batchCode),
                  })
                  return items
                },
              }}
              />
            )}
          </section>
        </Page>
      </div>

      {batchTabOpen ? (
        <div hidden={activeTab !== 'batch-entry'} style={activeTab === 'batch-entry' ? undefined : { display: 'none' }}>
          <Page title="批量录单">
            <BatchOrderEntryPanel
              catalog={catalog}
              contracts={contracts}
              onDirtyChange={setBatchTabDirty}
              onSaved={() => {
                void loadContracts()
                onDataChanged()
                setActiveTab('list')
              }}
            />
          </Page>
        </div>
      ) : null}

      <ReceiptConfirmModal
        target={receiptTarget}
        onClose={() => setReceiptTarget(null)}
        onSaved={async () => {
          await loadContracts()
          onDataChanged()
        }}
        onFilesChanged={async () => {
          await loadContracts({ background: true })
          onDataChanged()
        }}
      />

      {confirmDialog}
    </>
  )
}
