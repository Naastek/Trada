import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Edit3, FileText, Layers, PackageX, Paperclip, Plus, RefreshCw, RotateCcw, Trash2, Truck, Undo2 } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { formatDateTime } from '@trada/ui/format'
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
import { formatPactaDateTime, PACTA_TIME_ZONE } from '../utils/format'
import type {
  PactaCatalog,
  PactaContractOrderItem,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaMissingOrderContract,
} from '../types'
import type { OrderEntryLaunch } from '../draftLaunch'
import { BatchOrderEntryPanel } from './BatchOrderEntryPanel'
import { ReceiptConfirmModal, type ReceiptModalMode, type ReceiptModalTarget } from './ReceiptConfirmModal'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type OrderLifecycleFilter = 'active' | 'deleted'
type OrderStatusKey = 'pending_pickup' | 'in_transit' | 'received' | 'partial_return' | 'rejected'
type OrdersViewTab = 'list' | 'batch-entry'

const FULFILLMENT_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  ordered: '待排车',
  dispatched: '已派车在途',
  partially_received: '部分实收',
  received: '已实收',
  rejected: '整单拒收',
  cancelled: '已作废',
}

function formatRemainingDays(purgeAt: string | null | undefined): string {
  if (!purgeAt) return '—'
  const diffMs = new Date(purgeAt).getTime() - Date.now()
  if (Number.isNaN(diffMs)) return '—'
  const days = Math.max(0, Math.ceil(diffMs / 86_400_000))
  return `${days} 天`
}

interface OrderRow {
  contract: PactaContractSummary
  order: PactaContractOrderItem
  statusKey: OrderStatusKey
}

const ORDER_STATUS_LABELS: Record<OrderStatusKey, string> = {
  pending_pickup: '待排车',
  in_transit: '在途待收',
  received: '足额实收',
  partial_return: '部分退货',
  rejected: '整单拒收',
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
  if (order.receiptStatus === 'rejected') return 'rejected'
  if (order.receiptStatus === 'partial_return') return 'partial_return'
  if (order.receiptStatus === 'received_with_variance') {
    const rec = order.lineReceivedBoxQty ?? order.allocatedReceivedBoxQty
    return rec === 0 ? 'rejected' : 'partial_return'
  }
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
  const [deletedBatches, setDeletedBatches] = useState<PactaDispatchBatch[]>([])
  const [lifecycleFilter, setLifecycleFilter] = useState<OrderLifecycleFilter>('active')
  const [loading, setLoading] = useState(() => !ordersCache.read())
  const [error, setError] = useState('')
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>('all')
  const [statusFilter, setStatusFilter] = useState<string[]>([])
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([])
  const [batchTabOpen, setBatchTabOpen] = useState(false)
  const [batchTabDirty, setBatchTabDirty] = useState(false)
  const [activeTab, setActiveTab] = useState<OrdersViewTab>('list')
  const [receiptTarget, setReceiptTarget] = useState<ReceiptModalTarget | null>(null)
  const [restoreChoiceDialog, setRestoreChoiceDialog] = useState<{
    batchId: string
    batchCode: string
    missingContracts: PactaMissingOrderContract[]
  } | null>(null)
  const [recycleBusy, setRecycleBusy] = useState(false)

  const openReceiptModalForOrder = (
    contract: PactaContractSummary,
    order: PactaContractOrderItem,
    mode: ReceiptModalMode,
  ) => {
    setReceiptTarget({
      mode,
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
      returnDisposition: order.returnDisposition ?? 'reusable',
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

  const loadDeletedBatches = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await api.listBatches({ lifecycle: 'deleted' })
      setDeletedBatches(data.batches)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载订单回收站失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (lifecycleFilter === 'deleted') {
      void loadDeletedBatches()
    } else {
      void loadContracts({ background: Boolean(ordersCache.read()) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, lifecycleFilter])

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

  const handleDeleteBatch = async (batchId: string, batchCode: string) => {
    const ok = await confirm({
      title: '确认删除订单',
      message: `确定将订单 ${batchCode} 移入回收站吗？`,
      impact: [
        '移入回收站后保留 30 天，期间可随时恢复。',
        '同时立即解除对关联合同删除的阻断，并回滚该订单占用的合同履约额度。',
      ],
      confirmLabel: '确认删除',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await api.deleteBatch(batchId)
      toast(`已将订单 ${batchCode} 移入回收站（30 天内可恢复）`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '删除订单失败', 'error')
    }
  }

  const handleRestoreBatch = async (
    batchId: string,
    batchCode: string,
    mode: 'default' | 'restore_with_contracts' | 'restore_as_pending_attribution' = 'default',
  ) => {
    setRecycleBusy(true)
    try {
      const res = await api.restoreBatch(batchId, mode)
      setRestoreChoiceDialog(null)
      toast(
        res.detachedToPendingAttribution
          ? `已恢复订单 ${batchCode} 至「待归属」，可重新关联生效合同`
          : `已恢复订单 ${batchCode}`,
      )
      await loadDeletedBatches()
      onDataChanged()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        const body = cause.body as {
          code?: string
          missingContracts?: PactaMissingOrderContract[]
        } | undefined
        if (body?.code === 'contracts_missing' && Array.isArray(body.missingContracts)) {
          setRestoreChoiceDialog({
            batchId,
            batchCode,
            missingContracts: body.missingContracts,
          })
          return
        }
      }
      toast(cause instanceof ApiError ? cause.message : '恢复订单失败', 'error')
    } finally {
      setRecycleBusy(false)
    }
  }

  const handlePurgeBatch = async (batchId: string, batchCode: string) => {
    const ok = await confirm({
      title: '确认立即彻底删除订单',
      message: `确定立即彻底删除订单 ${batchCode} 吗？`,
      impact: ['删除后将立即从数据库与附件中物理移除，无法通过回收站恢复。'],
      confirmLabel: '确认彻底删除',
      confirmVariant: 'danger',
    })
    if (!ok) return
    setRecycleBusy(true)
    try {
      await api.purgeBatch(batchId)
      toast(`已彻底删除订单 ${batchCode}`)
      await loadDeletedBatches()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '彻底删除失败', 'error')
    } finally {
      setRecycleBusy(false)
    }
  }

  const handleEmptyBatchRecycleBin = async () => {
    if (!deletedBatches.length) return
    const preview = deletedBatches.slice(0, 3).map((b) => b.code).join('、')
    const ok = await confirm({
      title: '确认清空订单回收站',
      message: `确定立即彻底清空当前回收站内的 ${deletedBatches.length} 笔已删除订单（含 ${preview}${deletedBatches.length > 3 ? ' 等' : ''}）吗？`,
      impact: ['清空后将立即从数据库与附件中物理移除，无法恢复。'],
      confirmLabel: `确认清空 ${deletedBatches.length} 笔`,
      confirmVariant: 'danger',
    })
    if (!ok) return
    setRecycleBusy(true)
    try {
      const res = await api.purgeBatchRecycleBin()
      toast(`已彻底清空 ${res.purged} 笔已删除订单`)
      await loadDeletedBatches()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '清空回收站失败', 'error')
    } finally {
      setRecycleBusy(false)
    }
  }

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
              <Button
                icon={<RefreshCw size={14} aria-hidden="true" />}
                onClick={() => (lifecycleFilter === 'deleted' ? void loadDeletedBatches() : void loadContracts())}
              >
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
              activeFilters={lifecycleFilter === 'active' ? activeFilters : []}
              onReset={lifecycleFilter === 'active' && activeFilters.length ? resetAllFilters : undefined}
              summary={
                lifecycleFilter === 'deleted'
                  ? `回收站共 ${deletedBatches.length} 笔已删除订单（30 天内可恢复）`
                  : `共 ${filteredRows.length} 笔订单`
              }
              actions={
                lifecycleFilter === 'deleted' && deletedBatches.length > 0 ? (
                  <Button
                    variant="danger"
                    icon={<Trash2 size={14} aria-hidden="true" />}
                    disabled={recycleBusy}
                    onClick={() => void handleEmptyBatchRecycleBin()}
                  >
                    清空回收站
                  </Button>
                ) : undefined
              }
            >
              <SegmentedControl
                ariaLabel="列表范围"
                value={lifecycleFilter}
                onChange={(v) => setLifecycleFilter(v as OrderLifecycleFilter)}
                options={[
                  { value: 'active', label: '正常订单' },
                  { value: 'deleted', label: '回收站' },
                ]}
              />
              {lifecycleFilter === 'active' ? (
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
              ) : null}
            </TableToolbar>

            {error ? (
              <ErrorState
                message={error}
                action={
                  <Button onClick={() => (lifecycleFilter === 'deleted' ? void loadDeletedBatches() : void loadContracts())}>
                    重试
                  </Button>
                }
              />
            ) : null}
            {loading ? (
              <LoadingState message={lifecycleFilter === 'deleted' ? '正在加载订单回收站...' : '正在加载订单明细...'} />
            ) : lifecycleFilter === 'deleted' ? (
              <DataTable<PactaDispatchBatch>
                tableId="pacta.orders.deleted"
                viewMode="compact"
                ariaLabel="订单回收站"
                rows={deletedBatches}
                rowKey={(b) => b.id}
                emptyTitle="订单回收站为空"
                columns={[
                  {
                    key: 'code',
                    title: '发运批次',
                    width: 'content',
                    minWidth: 120,
                    render: (b) => <CopyButton value={b.code} />,
                  },
                  {
                    key: 'status',
                    title: '原履约状态',
                    width: 'status',
                    minWidth: 100,
                    render: (b) => (
                      <MicroStatus tone="neutral">
                        {FULFILLMENT_STATUS_LABELS[b.fulfillmentStatus] ?? b.fulfillmentStatus}
                      </MicroStatus>
                    ),
                  },
                  {
                    key: 'contracts',
                    title: '原关联合同',
                    width: 'content',
                    minWidth: 180,
                    render: (b) => {
                      const labels = [
                        ...new Set(
                          b.lines.flatMap((l) =>
                            l.allocations.map((a) => (a.contractTitle ? `${a.contractCode} · ${a.contractTitle}` : a.contractCode)),
                          ),
                        ),
                      ]
                      return labels.length ? labels.join('；') : '无合同/待归属'
                    },
                  },
                  {
                    key: 'products',
                    title: '产品与数量',
                    width: 'content',
                    minWidth: 180,
                    render: (b) =>
                      b.lines.map((l) => `${l.productName} ${l.orderedBoxQty}${l.packageUnit}`).join('、') || '—',
                  },
                  {
                    key: 'createdBy',
                    title: '发起人',
                    width: 'content',
                    minWidth: 100,
                    render: (b) => b.createdByDisplayName?.trim() || '—',
                  },
                  {
                    key: 'createdAt',
                    title: '添加时间',
                    width: 'date',
                    minWidth: 140,
                    render: (b) => formatPactaDateTime(b.createdAt),
                  },
                  {
                    key: 'deletedBy',
                    title: '删除人',
                    width: 'content',
                    minWidth: 100,
                    render: (b) => b.deletedByDisplayName || '—',
                  },
                  {
                    key: 'deletedAt',
                    title: '删除时间',
                    width: 'date',
                    minWidth: 140,
                    render: (b) => (b.deletedAt ? b.deletedAt.slice(0, 16).replace('T', ' ') : '—'),
                  },
                  {
                    key: 'remaining',
                    title: '剩余保留',
                    width: 'status',
                    minWidth: 96,
                    render: (b) => formatRemainingDays(b.purgeAt),
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    minWidth: 150,
                    render: (b) => (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                        <TextAction
                          icon={<RotateCcw size={13} aria-hidden="true" />}
                          disabled={recycleBusy}
                          onClick={() => void handleRestoreBatch(b.id, b.code)}
                        >
                          恢复
                        </TextAction>
                        <TextAction
                          danger
                          disabled={recycleBusy}
                          onClick={() => void handlePurgeBatch(b.id, b.code)}
                        >
                          彻底删除
                        </TextAction>
                      </span>
                    ),
                  },
                ]}
              />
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
                render: ({ order, statusKey }) => (
                  <MicroStatus
                    tone={
                      statusKey === 'received'
                        ? 'ok'
                        : statusKey === 'partial_return'
                          ? 'warning'
                          : statusKey === 'rejected'
                            ? 'danger'
                            : statusKey === 'in_transit'
                              ? 'info'
                              : 'neutral'
                    }
                  >
                    {statusKey === 'received'
                      ? '足额实收'
                      : statusKey === 'partial_return'
                        ? `部分退货 (退 ${order.varianceBoxQty ?? 0} ${order.packageUnit})`
                        : statusKey === 'rejected'
                          ? '整单拒收'
                          : statusKey === 'in_transit'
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
                title: '收货单据',
                width: 'status',
                minWidth: 100,
                groupable: false,
                getValue: ({ order }) => order.receiptFileCount ?? order.receiptFiles?.length ?? 0,
                render: ({ contract, order }) => {
                  const count = order.receiptFileCount ?? order.receiptFiles?.length ?? 0
                  if (count > 0) {
                    return (
                      <TextAction
                        icon={<Paperclip size={13} aria-hidden="true" />}
                        onClick={() => openReceiptModalForOrder(contract, order, 'files_only')}
                      >
                        {count} 份
                      </TextAction>
                    )
                  }
                  if (order.receiptStatus !== 'pending_receipt') {
                    return (
                      <TextAction onClick={() => openReceiptModalForOrder(contract, order, 'files_only')}>
                        上传单据
                      </TextAction>
                    )
                  }
                  return <span className="pacta-cell-secondary">—</span>
                },
              },
              {
                key: 'createdBy',
                title: '发起人',
                width: 'content',
                minWidth: 108,
                filterType: 'enum',
                getValue: ({ order }) => order.createdByDisplayName?.trim() || '',
                render: ({ order }) => order.createdByDisplayName?.trim() || '—',
              },
              {
                key: 'createdAt',
                title: '添加时间',
                width: 'date',
                minWidth: 148,
                groupable: false,
                getValue: ({ order }) => formatDateTime(order.createdAt, { timeZone: PACTA_TIME_ZONE, empty: '' }),
                render: ({ order }) => formatPactaDateTime(order.createdAt),
              },
              ] satisfies DataTableColumn<OrderRow>[]}
              rowContextMenu={{
                exclusiveGroup: 'pacta-row-actions',
                title: ({ order }) => order.batchCode,
                subtitle: ({ contract, order }) => `${order.productName} · ${contract.title || contract.code}`,
                label: ({ order }) => `批次 ${order.batchCode} 操作`,
                items: ({ contract, order, statusKey }) => {
                  const items: DataTableRowContextMenuItem[] = []
                  if (order.pickupStatus === 'pending_pickup') {
                    items.push({
                      key: 'dispatch',
                      label: '排车制单',
                      icon: <Truck size={14} aria-hidden="true" />,
                      onSelect: () => onOpenDispatchBatch(order.dispatchBatchId),
                    })
                  } else if (order.receiptStatus === 'pending_receipt') {
                    items.push(
                      {
                        key: 'full-receipt',
                        label: '足额实收',
                        icon: <CheckCircle2 size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order, 'full_receipt'),
                      },
                      {
                        key: 'partial-return',
                        label: '部分退货',
                        icon: <Undo2 size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order, 'partial_return'),
                      },
                      {
                        key: 'rejected',
                        label: '整单拒收',
                        icon: <PackageX size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order, 'rejected'),
                      },
                    )
                  } else {
                    items.push(
                      {
                        key: 'receipt-files',
                        label: '查看 / 补传收货单据',
                        icon: <Paperclip size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order, 'files_only'),
                      },
                      {
                        key: 'edit-receipt',
                        label: '更正收货结果',
                        icon: <Edit3 size={14} aria-hidden="true" />,
                        onSelect: () => openReceiptModalForOrder(contract, order, 'edit'),
                      },
                    )
                    if (
                      onOpenVariances &&
                      (statusKey === 'partial_return' || statusKey === 'rejected')
                    ) {
                      items.push({
                        key: 'variances',
                        label: '登记货损索赔 / 扣款',
                        icon: <AlertTriangle size={14} aria-hidden="true" />,
                        onSelect: () => onOpenVariances(),
                      })
                    }
                  }
                  items.push(
                    {
                      key: 'delete-batch',
                      label: '删除订单（移入回收站）',
                      icon: <Trash2 size={14} aria-hidden="true" />,
                      variant: 'danger',
                      onSelect: () => void handleDeleteBatch(order.dispatchBatchId, order.batchCode),
                    },
                    {
                      key: 'cancel-batch',
                      label: '作废批次',
                      icon: <Trash2 size={14} aria-hidden="true" />,
                      variant: 'danger',
                      onSelect: () => void handleCancelBatch(order.dispatchBatchId, order.batchCode),
                    },
                  )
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

      <Modal
        open={Boolean(restoreChoiceDialog)}
        onClose={() => setRestoreChoiceDialog(null)}
        title={`恢复订单 · ${restoreChoiceDialog?.batchCode ?? ''}`}
      >
        {restoreChoiceDialog ? (
          <>
            <p style={{ marginTop: 0 }}>
              该订单关联的以下合同当前不在生效状态，请选择恢复方式：
            </p>
            <ul style={{ margin: '8px 0 16px', paddingLeft: 20 }}>
              {restoreChoiceDialog.missingContracts.map((mc, idx) => (
                <li key={`${mc.contractId ?? mc.code}-${idx}`}>
                  <strong>{mc.code}</strong>
                  {mc.title ? ` · ${mc.title}` : ''}（
                  {mc.state === 'in_recycle_bin' ? '在 30 天回收站内' : '已满 30 天或已彻底清理'}）
                </li>
              ))}
            </ul>
            <ModalActions align="end">
              {restoreChoiceDialog.missingContracts.some((mc) => mc.state === 'in_recycle_bin' && mc.canRestore) ? (
                <Button
                  variant="primary"
                  disabled={recycleBusy}
                  onClick={() =>
                    void handleRestoreBatch(
                      restoreChoiceDialog.batchId,
                      restoreChoiceDialog.batchCode,
                      'restore_with_contracts',
                    )
                  }
                >
                  连同合同一并恢复
                </Button>
              ) : null}
              <Button
                disabled={recycleBusy}
                onClick={() =>
                  void handleRestoreBatch(
                    restoreChoiceDialog.batchId,
                    restoreChoiceDialog.batchCode,
                    'restore_as_pending_attribution',
                  )
                }
              >
                解绑原合同并恢复（待归属）
              </Button>
              <Button disabled={recycleBusy} onClick={() => setRestoreChoiceDialog(null)}>
                取消
              </Button>
            </ModalActions>
          </>
        ) : null}
      </Modal>

      {confirmDialog}
    </>
  )
}
