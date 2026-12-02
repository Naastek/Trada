import { useEffect, useState } from 'react'
import { CheckCircle2, FileText, Layers, Paperclip, Plus, RefreshCw, Truck } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { PageActions, TableActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn, type TableViewPresetInput } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { getDispatchesCache } from '../dataCache'
import { formatContractNumbersForBatch, todayDateString } from '../draftBuilder'
import type { OrderEntryLaunch } from '../draftLaunch'
import type { PactaDispatchBatch, PactaDispatchLine } from '../types'
import { ReceiptConfirmModal, type ReceiptModalTarget } from './ReceiptConfirmModal'

type StageFilter = 'pending_pickup' | 'in_transit' | 'received' | 'all'

const DISPATCH_PRESET_VIEWS: readonly TableViewPresetInput[] = [
  {
    id: 'default',
    name: '全部批次',
    config: { frozenCols: ['batch'] },
  },
  {
    id: 'by_warehouse',
    name: '按发货大仓',
    config: { groupBy: 'warehouses', frozenCols: ['batch'] },
  },
]

export function DispatchTransportPage({
  refreshKey = 0,
  onLaunchOrderEntry,
  onOpenVehicleFreight,
  onOpenVariances,
  onDataChanged,
}: {
  refreshKey?: number
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenVehicleFreight?: (vehicleGroupId: string) => void
  onOpenVariances?: () => void
  onDataChanged: () => void
}) {
  const [stage, setStage] = useState<StageFilter>('pending_pickup')
  const [batches, setBatches] = useState<PactaDispatchBatch[]>(() => getDispatchesCache('pending_pickup').read()?.batches ?? [])
  const [loading, setLoading] = useState(() => !getDispatchesCache('pending_pickup').read())
  const [error, setError] = useState('')
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([])

  // Receipt Confirmation Modal state
  const [receiptTarget, setReceiptTarget] = useState<ReceiptModalTarget | null>(null)

  const loadBatches = async (options?: { background?: boolean }) => {
    const cache = getDispatchesCache(stage)
    const cached = cache.read()
    const background = Boolean(options?.background && cached)
    if (cached && !background) {
      setBatches(cached.batches)
    }
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listDispatches({ stage })
      cache.write(data)
      setBatches(data.batches)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载提货运输台账失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }

  useEffect(() => {
    const cached = getDispatchesCache(stage).read()
    if (cached) {
      setBatches(cached.batches)
      setLoading(false)
    }
    void loadBatches({ background: Boolean(cached) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, refreshKey])

  const filteredBatches = batches

  const handleQuickFullReceipt = async (batch: PactaDispatchBatch, line: PactaDispatchLine) => {
    try {
      await api.recordReceipt(line.id, {
        receivedBoxQty: line.orderedBoxQty,
        actualReceivedDate: todayDateString(),
        varianceDisposition: 'keep_open',
      })
      toast(`已确认足额实收 ${line.orderedBoxQty} ${line.packageUnit}（${batch.code}）`)
      await loadBatches()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '实收确认失败', 'error')
    }
  }

  const openReceiptModal = (batch: PactaDispatchBatch, line: PactaDispatchLine) => {
    setReceiptTarget({
      fulfillmentLineId: line.id,
      dispatchBatchId: batch.id,
      batchCode: batch.code,
      productName: line.productName,
      packageUnit: line.packageUnit,
      orderedBoxQty: line.orderedBoxQty,
      pickupBoxQty: line.pickupBoxQty,
      receivedBoxQty: line.receivedBoxQty,
      actualReceivedDate: batch.actualReceivedDate,
      varianceReason: line.varianceReason,
      varianceDisposition: line.allocations[0]?.varianceDisposition ?? 'keep_open',
      receiptStatus: line.receiptStatus,
      receiptFiles: line.receiptFiles ?? [],
      counterpartyLabel:
        batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || null,
      vehicleNumber: line.vehicleNumber || batch.vehicles[0]?.vehicleNumber || null,
    })
  }

  const pendingSelectedBatches = batches.filter(
    (b) => selectedBatchIds.includes(b.id) && (b.fulfillmentStatus === 'ordered' || b.fulfillmentStatus === 'draft'),
  )

  return (
    <Page
      title="提货与运输"
      action={
        <PageActions>
          {pendingSelectedBatches.length >= 2 ? (
            <Button
              variant="primary"
              icon={<Layers size={14} aria-hidden="true" />}
              onClick={() =>
                onLaunchOrderEntry({
                  mode: 'from_batch',
                  batchId: pendingSelectedBatches[0]!.id,
                  mergeBatchIds: pendingSelectedBatches.slice(1).map((b) => b.id),
                })
              }
            >
              拼车派单制单 ({pendingSelectedBatches.length})
            </Button>
          ) : null}
          <Button
            variant="primary"
            icon={<Plus size={14} aria-hidden="true" />}
            onClick={() => onLaunchOrderEntry({ mode: 'direct', primaryAction: 'dispatch' })}
          >
            去制单台
          </Button>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadBatches()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        <TableToolbar label="筛选提货单据" summary={`共 ${filteredBatches.length} 笔履约批次`}>
          <SegmentedControl
            ariaLabel="履约阶段"
            value={stage}
            onChange={(v) => {
              setStage(v as StageFilter)
              setSelectedBatchIds([])
            }}
            options={[
              { value: 'pending_pickup', label: '待排车提货' },
              { value: 'in_transit', label: '在途待实收' },
              { value: 'received', label: '已实收' },
              { value: 'all', label: '全部' },
            ]}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadBatches()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载提货与运输列表..." />
        ) : (
          <DataTable<PactaDispatchBatch>
            tableId="pacta.dispatch_batches"
            viewMode="full"
            presetViews={DISPATCH_PRESET_VIEWS}
            ariaLabel="提货与运输台账"
            rows={filteredBatches}
            rowKey={(batch) => batch.id}
            stickyFirstColumn
            emptyTitle="当前阶段暂无履约订单"
            columns={[
              {
                key: 'batch',
                title: '批次号',
                width: 'identity',
                minWidth: 168,
                required: true,
                groupable: false,
                getValue: (batch) => batch.code,
                render: (batch) => {
                  const isPendingPickup = batch.fulfillmentStatus === 'ordered' || batch.fulfillmentStatus === 'draft'
                  const checked = selectedBatchIds.includes(batch.id)
                  return (
                    <div className="pacta-contract-cell">
                      {isPendingPickup ? (
                        <Checkbox
                          ariaLabel={`选择批次 ${batch.code} 参与拼车`}
                          checked={checked}
                          onCheckedChange={(next) =>
                            setSelectedBatchIds((prev) =>
                              next ? [...prev, batch.id] : prev.filter((id) => id !== batch.id),
                            )
                          }
                        />
                      ) : null}
                      <div className="pacta-cell-stack">
                        <span className="pacta-code-inline">
                          <span className="pacta-row-code">{batch.code}</span>
                          <CopyButton iconOnly label={`复制批次号 ${batch.code}`} value={batch.code} />
                        </span>
                        <MicroStatus
                          tone={
                            batch.fulfillmentStatus === 'received'
                              ? 'ok'
                              : batch.fulfillmentStatus === 'dispatched' ||
                                  batch.fulfillmentStatus === 'partially_received'
                                ? 'info'
                                : 'neutral'
                          }
                        >
                          {batch.fulfillmentStatus === 'received'
                            ? '已实收'
                            : batch.fulfillmentStatus === 'partially_received'
                              ? '部分实收'
                              : batch.fulfillmentStatus === 'dispatched'
                                ? '已派车在途'
                                : '待排车'}
                        </MicroStatus>
                      </div>
                    </div>
                  )
                },
              },
              {
                key: 'contracts',
                title: '关联合同',
                width: 'content',
                minWidth: 150,
                getValue: (batch) => {
                  const sale = formatContractNumbersForBatch(batch, 'sale')
                  const purchase = formatContractNumbersForBatch(batch, 'purchase')
                  return [sale, purchase].filter(Boolean).join(' ')
                },
                render: (batch) => {
                  const saleContracts = formatContractNumbersForBatch(batch, 'sale')
                  const purchaseContracts = formatContractNumbersForBatch(batch, 'purchase')
                  return (
                    <div className="pacta-cell-stack">
                      {saleContracts ? <span>销：{saleContracts}</span> : null}
                      {purchaseContracts ? (
                        <span className="pacta-cell-secondary">采：{purchaseContracts}</span>
                      ) : null}
                      {!saleContracts && !purchaseContracts ? (
                        <MicroStatus tone="warning">待归属</MicroStatus>
                      ) : null}
                    </div>
                  )
                },
              },
              {
                key: 'customerProduct',
                title: '客户 / 产品',
                width: 'wide-content',
                minWidth: 184,
                getValue: (batch) =>
                  `${batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || ''} ${batch.lines.map((l) => l.productName).join(' ')}`.trim(),
                render: (batch) => (
                  <div className="pacta-cell-stack">
                    <span className="pacta-cell-primary">
                      {batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || '—'}
                    </span>
                    <span className="pacta-cell-secondary">
                      {batch.lines.map((l) => `${l.productName} ×${l.orderedBoxQty}`).join('；')}
                    </span>
                  </div>
                ),
              },
              {
                key: 'quantities',
                title: '订单 / 提货 / 实收',
                width: 'quantity',
                minWidth: 140,
                numeric: true,
                groupable: false,
                getValue: (batch) => batch.lines.reduce((sum, l) => sum + l.orderedBoxQty, 0),
                render: (batch) => (
                  <div className="pacta-cell-stack">
                    {batch.lines.map((l) => (
                      <div key={l.id}>
                        {l.orderedBoxQty} / {l.pickupBoxQty ?? '—'} /{' '}
                        {l.receivedBoxQty != null ? (
                          <strong className={l.varianceBoxQty ? 'pacta-remaining-warn' : undefined}>
                            {l.receivedBoxQty}
                          </strong>
                        ) : (
                          '—'
                        )}
                      </div>
                    ))}
                  </div>
                ),
              },
              {
                key: 'warehouses',
                title: '发货大仓 → 收货仓',
                width: 'content',
                minWidth: 156,
                filterType: 'enum',
                getValue: (batch) => batch.shipFromWarehouseName || '待定仓库',
                render: (batch) => (
                  <div className="pacta-cell-stack">
                    <span>{batch.shipFromWarehouseName || '待定仓库'}</span>
                    <span className="pacta-cell-secondary">
                      → {batch.shipToLocationName || batch.destinationCity || '—'}
                    </span>
                  </div>
                ),
              },
              {
                key: 'vehicles',
                title: '车辆 / 司机',
                width: 'content',
                minWidth: 140,
                getValue: (batch) => batch.vehicles.map((v) => `${v.vehicleNumber || v.code} ${v.driverName || ''}`).join(' '),
                render: (batch) =>
                  batch.vehicles.length > 0 ? (
                    <div className="pacta-cell-stack">
                      {batch.vehicles.map((v) => (
                        <span key={v.id} className="pacta-code-inline">
                          <span>
                            {v.vehicleNumber || v.code} {v.driverName ? `· ${v.driverName}` : ''}
                          </span>
                          {v.vehicleNumber ? (
                            <CopyButton iconOnly label={`复制车牌 ${v.vehicleNumber}`} value={v.vehicleNumber} />
                          ) : null}
                          {v.driverPhone ? (
                            <CopyButton iconOnly label={`复制司机电话 ${v.driverPhone}`} value={v.driverPhone} />
                          ) : null}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="pacta-cell-secondary">未排车</span>
                  ),
              },
              {
                key: 'dates',
                title: '日期',
                width: 'date',
                minWidth: 128,
                groupable: false,
                getValue: (batch) => batch.pickupDate || batch.arrivalDate || '',
                render: (batch) => (
                  <div className="pacta-cell-secondary">
                    <div>提：{batch.pickupDate || '—'}</div>
                    <div>到：{batch.arrivalDate || '—'}</div>
                  </div>
                ),
              },
              {
                key: 'documents',
                title: '单据 / 签收单',
                width: 'status',
                minWidth: 108,
                render: (batch) => {
                  const receiptFileCount = batch.lines.reduce((sum, l) => sum + (l.receiptFiles?.length ?? 0), 0)
                  const targetLine =
                    batch.lines.find((l) => (l.receiptFiles?.length ?? 0) > 0) ??
                    batch.lines.find((l) => l.receiptStatus === 'pending_receipt') ??
                    batch.lines[0]
                  return (
                    <div className="pacta-cell-stack">
                      <span className="pacta-cell-secondary">制单 {batch.documents.length} 份</span>
                      {receiptFileCount > 0 && targetLine ? (
                        <TextAction
                          icon={<Paperclip size={12} aria-hidden="true" />}
                          onClick={() => openReceiptModal(batch, targetLine)}
                        >
                          签收单 {receiptFileCount} 份
                        </TextAction>
                      ) : (
                        <span className="pacta-cell-secondary">签收单 0 份</span>
                      )}
                    </div>
                  )
                },
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions',
                minWidth: 224,
                align: 'right',
                pinnedEnd: true,
                resizable: false,
                render: (batch) => {
                  const isPendingPickup = batch.fulfillmentStatus === 'ordered' || batch.fulfillmentStatus === 'draft'
                  const primaryLine =
                    batch.lines.find((l) => l.receiptStatus === 'pending_receipt') ?? batch.lines[0]
                  return (
                    <TableActions>
                      {isPendingPickup ? (
                        <TextAction
                          icon={<Truck size={13} aria-hidden="true" />}
                          onClick={() => onLaunchOrderEntry({ mode: 'from_batch', batchId: batch.id })}
                        >
                          去制单台排车
                        </TextAction>
                      ) : (
                        <>
                          {primaryLine && primaryLine.receiptStatus === 'pending_receipt' ? (
                            <>
                              <TextAction
                                icon={<CheckCircle2 size={13} aria-hidden="true" />}
                                onClick={() => void handleQuickFullReceipt(batch, primaryLine)}
                              >
                                足额实收
                              </TextAction>
                              <TextAction muted onClick={() => openReceiptModal(batch, primaryLine)}>
                                实收/签收单
                              </TextAction>
                            </>
                          ) : primaryLine ? (
                            <TextAction
                              icon={<Paperclip size={13} aria-hidden="true" />}
                              onClick={() => openReceiptModal(batch, primaryLine)}
                            >
                              签收单/实收
                            </TextAction>
                          ) : null}
                          <TextAction
                            muted
                            icon={<FileText size={13} aria-hidden="true" />}
                            onClick={() => onLaunchOrderEntry({ mode: 'from_batch', batchId: batch.id })}
                          >
                            进制单台
                          </TextAction>
                          {onOpenVehicleFreight && batch.vehicles[0]?.id ? (
                            <TextAction
                              muted
                              onClick={() => onOpenVehicleFreight(batch.vehicles[0]!.id)}
                            >
                              记运费
                            </TextAction>
                          ) : null}
                          {onOpenVariances && batch.lines.some((l) => (l.varianceBoxQty ?? 0) > 0) ? (
                            <TextAction
                              muted
                              onClick={() => onOpenVariances()}
                            >
                              处理货损
                            </TextAction>
                          ) : null}
                        </>
                      )}
                    </TableActions>
                  )
                },
              },
            ] satisfies DataTableColumn<PactaDispatchBatch>[]}
          />
        )}
      </section>

      <ReceiptConfirmModal
        target={receiptTarget}
        onClose={() => setReceiptTarget(null)}
        onSaved={async () => {
          await loadBatches()
          onDataChanged()
        }}
        onFilesChanged={async () => {
          await loadBatches({ background: true })
          onDataChanged()
        }}
      />
    </Page>
  )
}
