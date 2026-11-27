import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, FileText, Layers, Plus, RefreshCw, Truck } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { getDispatchesCache } from '../dataCache'
import { formatContractNumbersForBatch, todayDateString } from '../draftBuilder'
import type { OrderEntryLaunch } from '../draftLaunch'
import type { PactaDispatchBatch, PactaDispatchLine } from '../types'

type StageFilter = 'pending_pickup' | 'in_transit' | 'received' | 'all'

const DISPATCH_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'batch', width: 'identity', minWidth: 168 },
  { key: 'contracts', width: 'content', minWidth: 150 },
  { key: 'customerProduct', width: 'wide-content', minWidth: 184 },
  { key: 'quantities', width: 'quantity', minWidth: 132 },
  { key: 'warehouses', width: 'content', minWidth: 156 },
  { key: 'vehicles', width: 'content', minWidth: 140 },
  { key: 'dates', width: 'date', minWidth: 120 },
  { key: 'documents', width: 'status', minWidth: 72 },
  { key: 'actions', width: 'wide-actions', minWidth: 196 },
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
  const [search, setSearch] = useState('')
  const [batches, setBatches] = useState<PactaDispatchBatch[]>(() => getDispatchesCache('pending_pickup').read()?.batches ?? [])
  const [loading, setLoading] = useState(() => !getDispatchesCache('pending_pickup').read())
  const [error, setError] = useState('')
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([])

  // Receipt Confirmation Modal state
  const [receiptTarget, setReceiptTarget] = useState<{ batch: PactaDispatchBatch; line: PactaDispatchLine } | null>(null)
  const [receivedBoxQty, setReceivedBoxQty] = useState('')
  const [actualReceivedDate, setActualReceivedDate] = useState(todayDateString())
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceDisposition, setVarianceDisposition] = useState<'keep_open' | 'close_as_fulfilled'>('keep_open')
  const [savingReceipt, setSavingReceipt] = useState(false)
  const [receiptError, setReceiptError] = useState('')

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

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return batches
    return batches.filter((batch) => {
      const hay = [
        batch.code,
        batch.customerGroupName,
        batch.customerEntityName,
        batch.receivingCompanyName,
        batch.shipFromWarehouseName,
        batch.shipToLocationName,
        batch.destinationCity,
        formatContractNumbersForBatch(batch, 'sale'),
        formatContractNumbersForBatch(batch, 'purchase'),
        ...batch.vehicles.map((v) => `${v.vehicleNumber ?? ''} ${v.driverName ?? ''}`),
        ...batch.lines.map((l) => l.productName),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [batches, search])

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

  const openVarianceReceiptModal = (batch: PactaDispatchBatch, line: PactaDispatchLine) => {
    setReceiptTarget({ batch, line })
    setReceivedBoxQty(String(line.receivedBoxQty ?? line.orderedBoxQty))
    setActualReceivedDate(batch.actualReceivedDate || todayDateString())
    setVarianceReason(line.varianceReason || '')
    setVarianceDisposition('keep_open')
    setReceiptError('')
  }

  const handleSubmitReceipt = async () => {
    if (!receiptTarget) return
    const qty = Number.parseInt(receivedBoxQty, 10)
    if (!Number.isInteger(qty) || qty < 0) {
      setReceiptError('实收箱数必须是非负整数')
      return
    }
    setSavingReceipt(true)
    setReceiptError('')
    try {
      await api.recordReceipt(receiptTarget.line.id, {
        receivedBoxQty: qty,
        actualReceivedDate: actualReceivedDate || todayDateString(),
        varianceReason: varianceReason.trim() || null,
        varianceDisposition,
      })
      toast(`已回填实收 ${qty} ${receiptTarget.line.packageUnit}，合同余量已实时更新`)
      setReceiptTarget(null)
      await loadBatches()
      onDataChanged()
    } catch (cause) {
      setReceiptError(cause instanceof ApiError ? cause.message : '实收回填失败')
    } finally {
      setSavingReceipt(false)
    }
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
          <SearchField
            ariaLabel="搜索批次号、合同号、车牌、客户或产品"
            className="pacta-toolbar-search"
            placeholder="搜索批次、合同号、车牌、司机、产品..."
            value={search}
            onValueChange={setSearch}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadBatches()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载提货与运输列表..." />
        ) : (
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={DISPATCH_TABLE_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>批次号</th>
                  <th>关联合同</th>
                  <th>客户 / 产品</th>
                  <th className="pacta-num">订单 / 提货 / 实收</th>
                  <th>发货大仓 → 收货仓</th>
                  <th>车辆 / 司机</th>
                  <th>日期</th>
                  <th>单据</th>
                  <th className="pacta-actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredBatches.length === 0 ? (
                  <TableEmptyState colSpan={DISPATCH_TABLE_COLUMNS.length} title="当前阶段暂无履约订单" />
                ) : (
                  filteredBatches.map((batch) => {
                    const isPendingPickup = batch.fulfillmentStatus === 'ordered' || batch.fulfillmentStatus === 'draft'
                    const checked = selectedBatchIds.includes(batch.id)
                    const saleContracts = formatContractNumbersForBatch(batch, 'sale')
                    const purchaseContracts = formatContractNumbersForBatch(batch, 'purchase')
                    const primaryLine = batch.lines[0]

                    return (
                      <tr key={batch.id} className="pacta-row">
                        <td>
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
                              <span className="pacta-row-code">{batch.code}</span>
                              <span
                                className={`pacta-badge ${
                                  batch.fulfillmentStatus === 'received'
                                    ? 'pacta-badge--success'
                                    : batch.fulfillmentStatus === 'dispatched' ||
                                        batch.fulfillmentStatus === 'partially_received'
                                      ? 'pacta-badge--purchase'
                                      : ''
                                }`}
                              >
                                {batch.fulfillmentStatus === 'received'
                                  ? '已实收'
                                  : batch.fulfillmentStatus === 'partially_received'
                                    ? '部分实收'
                                    : batch.fulfillmentStatus === 'dispatched'
                                      ? '已派车在途'
                                      : '待排车'}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            {saleContracts ? <span>销：{saleContracts}</span> : null}
                            {purchaseContracts ? (
                              <span className="pacta-cell-secondary">采：{purchaseContracts}</span>
                            ) : null}
                            {!saleContracts && !purchaseContracts ? (
                              <span className="pacta-badge pacta-badge--warn">待归属</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span className="pacta-cell-primary">
                              {batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || '—'}
                            </span>
                            <span className="pacta-cell-secondary">
                              {batch.lines.map((l) => `${l.productName} ×${l.orderedBoxQty}`).join('；')}
                            </span>
                          </div>
                        </td>
                        <td className="pacta-num">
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
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{batch.shipFromWarehouseName || '待定大仓'}</span>
                            <span className="pacta-cell-secondary">
                              → {batch.shipToLocationName || batch.destinationCity || '—'}
                            </span>
                          </div>
                        </td>
                        <td>
                          {batch.vehicles.length > 0 ? (
                            <div className="pacta-cell-stack">
                              {batch.vehicles.map((v) => (
                                <span key={v.id}>
                                  {v.vehicleNumber || v.code} {v.driverName ? `· ${v.driverName}` : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="pacta-cell-secondary">未排车</span>
                          )}
                        </td>
                        <td className="pacta-cell-secondary">
                          <div>提：{batch.pickupDate || '—'}</div>
                          <div>到：{batch.arrivalDate || '—'}</div>
                        </td>
                        <td>
                          <span className="pacta-cell-secondary">{batch.documents.length} 份</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="pacta-row-actions">
                            {isPendingPickup ? (
                              <Button
                                variant="primary"
                                icon={<Truck size={14} aria-hidden="true" />}
                                onClick={() => onLaunchOrderEntry({ mode: 'from_batch', batchId: batch.id })}
                              >
                                去制单台排车
                              </Button>
                            ) : (
                              <>
                                {primaryLine && primaryLine.receiptStatus === 'pending_receipt' ? (
                                  <>
                                    <Button
                                      variant="primary"
                                      icon={<CheckCircle2 size={14} aria-hidden="true" />}
                                      onClick={() => void handleQuickFullReceipt(batch, primaryLine)}
                                    >
                                      足额实收
                                    </Button>
                                    <Button onClick={() => openVarianceReceiptModal(batch, primaryLine)}>
                                      差异回填
                                    </Button>
                                  </>
                                ) : null}
                                <TextAction
                                  icon={<FileText size={13} aria-hidden="true" />}
                                  onClick={() => onLaunchOrderEntry({ mode: 'from_batch', batchId: batch.id })}
                                >
                                  进制单台
                                </TextAction>
                                {onOpenVehicleFreight && batch.vehicles[0]?.id ? (
                                  <TextAction
                                    className="pacta-row-secondary-action"
                                    onClick={() => onOpenVehicleFreight(batch.vehicles[0]!.id)}
                                  >
                                    记运费
                                  </TextAction>
                                ) : null}
                                {onOpenVariances && batch.lines.some((l) => (l.varianceBoxQty ?? 0) > 0) ? (
                                  <TextAction
                                    className="pacta-row-secondary-action"
                                    onClick={() => onOpenVariances()}
                                  >
                                    处理货损
                                  </TextAction>
                                ) : null}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </section>

      {/* Receipt Confirmation Modal */}
      <Modal
        open={Boolean(receiptTarget)}
        onClose={() => setReceiptTarget(null)}
        title={receiptTarget ? `到货实收回填 · ${receiptTarget.batch.code}` : '到货实收回填'}
        mobilePresentation="sheet"
      >
        {receiptTarget ? (
          <div className="pacta-form-stack">
            <div className="pacta-summary-strip">
              <div className="pacta-summary-metric">
                <span>产品</span>
                <strong>{receiptTarget.line.productName}</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>发运订单量</span>
                <strong>
                  {receiptTarget.line.orderedBoxQty} {receiptTarget.line.packageUnit}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>实际提货量</span>
                <strong>
                  {receiptTarget.line.pickupBoxQty ?? receiptTarget.line.orderedBoxQty} {receiptTarget.line.packageUnit}
                </strong>
              </div>
            </div>

            {receiptError ? <InlineStatus status="error" message={receiptError} /> : null}

            <FormGrid>
              <NumericField
                label={`客户实收数量（${receiptTarget.line.packageUnit}）`}
                value={receivedBoxQty}
                onChange={setReceivedBoxQty}
                required
              />
              <Field
                label="实际签收日期"
                type="date"
                value={actualReceivedDate}
                onChange={setActualReceivedDate}
              />
              <SelectField
                label="短少途损余量处理"
                value={varianceDisposition}
                onChange={(v) => setVarianceDisposition((v as 'keep_open' | 'close_as_fulfilled') || 'keep_open')}
                options={[
                  { value: 'keep_open', label: '按实收计履约，释放短少余量' },
                  { value: 'close_as_fulfilled', label: '不再补发，短少按已履约结清' },
                ]}
                showEmptyOption={false}
              />
            </FormGrid>

            <TextAreaField
              label="途损 / 差异原因说明"
              value={varianceReason}
              onChange={setVarianceReason}
              rows={2}
              placeholder="如：运输途中破损 1 箱（足额实收可留空）"
            />

            <ModalActions>
              <Button onClick={() => setReceiptTarget(null)}>取消</Button>
              <Button variant="primary" loading={savingReceipt} onClick={() => void handleSubmitReceipt()}>
                确认实收并同步合同余量
              </Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>
    </Page>
  )
}
