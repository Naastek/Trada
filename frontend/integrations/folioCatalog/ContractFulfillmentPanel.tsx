import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import { Chip, Stack } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import {
  folioApi,
  type ContractFulfillmentOrderItem,
  type ContractFulfillmentProgress,
  type ContractProductProgress,
} from './api'

function formatQty(value: number | bigint | null | undefined, unit?: string | null): string {
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return MISSING_VALUE
  return formatQuantity(value, { scale: 3, trimZeros: true, unit: unit || undefined })
}

function formatTon(value: number | bigint | null | undefined): string {
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return ''
  return formatQuantity(value, { scale: 3, unit: '吨' })
}

function formatQtyWithTon(qty: number | bigint | null | undefined, unit: string | null | undefined, ton: number | bigint | null | undefined): string {
  if (qty === null || qty === undefined) return MISSING_VALUE
  const base = formatQty(qty, unit)
  if (!ton || unit === '吨') return base
  return `${base}（${formatTon(ton)}）`
}

function orderStatusLabel(item: ContractFulfillmentOrderItem): { label: string; tone: StatusBadgeTone } {
  if (item.receiptStatus === 'received') return { label: '足额实收', tone: 'ok' }
  if (
    item.receiptStatus === 'rejected'
    || (item.receiptStatus === 'received_with_variance' && item.allocatedReceivedBoxQty === 0)
  ) {
    return { label: '整单拒收', tone: 'danger' }
  }
  if (
    item.receiptStatus === 'partial_receipt'
    || ((item.receiptStatus === 'partial_return' || item.receiptStatus === 'received_with_variance')
      && item.returnDisposition === 'damaged_loss')
  ) {
    return { label: '部分签收', tone: 'warning' }
  }
  if (item.receiptStatus === 'partial_return' || item.receiptStatus === 'received_with_variance') {
    return { label: '部分退货', tone: 'warning' }
  }
  if (item.pickupStatus === 'picked_up') return { label: '在途待收', tone: 'info' }
  return { label: '待排车', tone: 'neutral' }
}

function deductionBasisLabel(item: ContractProductProgress, contractKind: string): string {
  if (item.quotaDeductionBasis === 'outbound') return '按提货装车量核销'
  if (item.quotaDeductionBasis === 'received') return '按到货实收量核销'
  return contractKind === 'purchase' ? '采购默认按提货量核销' : '销售默认按实收量核销'
}

export function ContractFulfillmentPanel({
  contractId,
  active,
  initialData,
}: {
  contractId: string
  active: boolean
  initialData?: ContractFulfillmentProgress | null
}) {
  const [data, setData] = useState<ContractFulfillmentProgress | null>(initialData ?? null)
  const [loading, setLoading] = useState(!initialData && active)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await folioApi.contractFulfillment(contractId)
      setData(response.fulfillment)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载合同履约进度失败')
    } finally {
      setLoading(false)
    }
  }, [contractId])

  useEffect(() => {
    if (!active || initialData) return
    void load()
  }, [active, initialData, load])

  if (loading && !data) {
    return <LoadingState message="正在加载合同约定数量与提货进度…" />
  }

  if (error && !data) {
    return <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />
  }

  if (!data) {
    return <EmptyState title="暂无履约数据" message="该合同尚未关联产品额度或履约记录。" />
  }

  return (
    <div className="folio-fulfillment">
      <Stack>
        <div className="folio-fulfillment__header">
          <div className="folio-fulfillment__chips">
            <Chip>订单行 {data.summary.totalOrderLines}</Chip>
            <Chip>待排车 {data.summary.pendingPickupLines}</Chip>
            <Chip>在途待收 {data.summary.pickedUpInTransitLines}</Chip>
            <Chip>已确认收货 {data.summary.receivedLines}</Chip>
            {(data.summary.partialReturnLines ?? 0) > 0 ? <Chip>部分退货 {data.summary.partialReturnLines}</Chip> : null}
            {(data.summary.rejectedLines ?? 0) > 0 ? <Chip>整单拒收 {data.summary.rejectedLines}</Chip> : null}
          </div>
          {!initialData ? (
            <Button variant="secondary" icon={<RefreshCw size={14} />} loading={loading} onClick={() => void load()}>
              刷新进度
            </Button>
          ) : null}
        </div>

      {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}

      <section className="folio-fulfillment__section" aria-label="分产品约定总量与履约进度">
        <h3 className="folio-fulfillment__heading">分产品约定总量与履约进度</h3>
        {data.productProgress.length === 0 ? (
          <EmptyState title={null} message="尚未维护合同涉及产品与约定数量。" />
        ) : (
          <DataTable<ContractProductProgress>
            tableId="folio.contract_fulfillment_products"
            viewMode="compact"
            ariaLabel="分产品约定总量与履约进度"
            columns={[
              {
                key: 'product',
                title: '产品与规格',
                width: 'wide-content',
                render: (item) => (
                  <>
                    <div className="folio-fulfillment__primary">{item.productName}</div>
                    <div className="folio-fulfillment__meta">
                      {[item.productSpec, deductionBasisLabel(item, data.contractKind)].filter(Boolean).join(' · ')}
                    </div>
                  </>
                ),
              },
              {
                key: 'agreed',
                title: '合同约定总量',
                width: 'quantity',
                numeric: true,
                render: (item) => {
                  const unit = item.packageUnit || item.agreedUnit || '箱'
                  if (item.isFrameworkUnlimited) return <Chip>框架不限量</Chip>
                  if (item.agreedQuantity === null) return '未约定总量'
                  return (
                    <>
                      <div className="folio-fulfillment__primary">{formatQty(item.agreedQuantity, item.agreedUnit || unit)}</div>
                      {item.agreedQtyTon !== null && item.agreedUnit !== '吨' ? (
                        <div className="folio-fulfillment__meta">{formatTon(item.agreedQtyTon)}</div>
                      ) : null}
                    </>
                  )
                },
              },
              {
                key: 'pending',
                title: '已录订单（未提货）',
                width: 'quantity',
                numeric: true,
                render: (item) => formatQtyWithTon(item.orderedPendingPickupBoxQty, item.packageUnit || item.agreedUnit || '箱', item.orderedPendingPickupTon),
              },
              {
                key: 'inTransit',
                title: '已提货（在途）',
                width: 'quantity',
                numeric: true,
                render: (item) => formatQtyWithTon(item.pickedUpInTransitBoxQty, item.packageUnit || item.agreedUnit || '箱', item.pickedUpInTransitTon),
              },
              {
                key: 'pickedUp',
                title: '累计实际提货',
                width: 'quantity',
                numeric: true,
                render: (item) => formatQtyWithTon(item.actualPickedUpBoxQty, item.packageUnit || item.agreedUnit || '箱', item.actualPickedUpTon),
              },
              {
                key: 'received',
                title: '已实收 / 核销',
                width: 'quantity',
                numeric: true,
                render: (item) => formatQtyWithTon(item.receivedBoxQty, item.packageUnit || item.agreedUnit || '箱', item.receivedTon),
              },
              {
                key: 'remaining',
                title: '剩余可用量',
                width: 'content',
                numeric: true,
                render: (item) => {
                  const unit = item.packageUnit || item.agreedUnit || '箱'
                  const isOverDispatched = item.remainingAvailableQty !== null && item.remainingAvailableQty < 0
                  const usedRatio =
                    !item.isFrameworkUnlimited && item.agreedQuantity && item.agreedQuantity > 0 && item.remainingAvailableQty !== null
                      ? Math.min(100, Math.max(0, ((item.agreedQuantity - item.remainingAvailableQty) / item.agreedQuantity) * 100))
                      : null
                  if (item.isFrameworkUnlimited) {
                    const executedTonMinor = BigInt(Math.round(item.inTransitPendingTon * 1000)) + BigInt(Math.round(item.receivedTon * 1000))
                    return (
                      <div className="folio-fulfillment__meta">
                        累计已执行 {formatQtyWithTon(item.inTransitPendingBoxQty + item.receivedBoxQty, unit, executedTonMinor)}
                      </div>
                    )
                  }
                  if (item.remainingAvailableQty === null) return '—'
                  return (
                    <div className="folio-fulfillment__remaining">
                      <span className={isOverDispatched ? 'folio-fulfillment__over' : 'folio-fulfillment__primary'}>
                        {isOverDispatched
                          ? `超发 ${formatQty(Math.abs(item.remainingAvailableQty), item.agreedUnit || unit)}`
                          : formatQty(item.remainingAvailableQty, item.agreedUnit || unit)}
                      </span>
                      {item.remainingAvailableTon !== null && item.agreedUnit !== '吨' ? (
                        <span className="folio-fulfillment__meta">{formatTon(item.remainingAvailableTon)}</span>
                      ) : null}
                      {usedRatio !== null ? (
                        <div className="folio-fulfillment__bar" aria-hidden="true">
                          <span
                            className={`folio-fulfillment__bar-fill${isOverDispatched ? ' folio-fulfillment__bar-fill--over' : ''}`}
                            style={{ width: `${usedRatio}%` }}
                          />
                        </div>
                      ) : null}
                    </div>
                  )
                },
              },
            ] satisfies DataTableColumn<ContractProductProgress>[]}
            rowKey={(item) => item.productId}
            rows={data.productProgress}
            stickyFirstColumn
            tableClassName="folio-fulfillment__table"
            viewportClassName="folio-fulfillment__table-wrap"
          />
        )}
      </section>

      <section className="folio-fulfillment__section" aria-label="订单与实际提货明细">
        <h3 className="folio-fulfillment__heading">订单与实际提货明细</h3>
        {data.orders.length === 0 ? (
          <EmptyState title={null} message="该合同暂无订单或提货记录，在 Pacta 或制单台发起履约后将自动同步显示。" />
        ) : (
          <DataTable<ContractFulfillmentOrderItem>
            tableId="folio.contract_fulfillment_orders"
            viewMode="compact"
            ariaLabel="订单与实际提货明细"
            columns={[
              {
                key: 'batch',
                title: '批次 / 状态',
                width: 'identity',
                render: (order) => {
                  const status = orderStatusLabel(order)
                  return (
                    <>
                      <div className="folio-fulfillment__primary">{order.batchCode}</div>
                      <div className="folio-fulfillment__chips">
                        <StatusBadge indicator="icon" tone={status.tone}>{status.label}</StatusBadge>
                        {order.allocationMode === 'cross_contract_split' ? (
                          <StatusBadge indicator="none" tone="neutral">跨合同拆分</StatusBadge>
                        ) : null}
                      </div>
                    </>
                  )
                },
              },
              {
                key: 'product',
                title: '产品与规格',
                width: 'wide-content',
                render: (order) => (
                  <>
                    <div className="folio-fulfillment__primary">{order.productName}</div>
                    <div className="folio-fulfillment__meta">{order.productSpec || order.packageUnit}</div>
                  </>
                ),
              },
              {
                key: 'route',
                title: '发运路线 / 车辆',
                width: 'wide-content',
                render: (order) => {
                  const route = [order.shipFromWarehouseName || '未指定发货仓', order.shipToLocationName || order.destinationCity || '—'].join(' → ')
                  return (
                    <>
                      <div className="folio-fulfillment__primary">{route}</div>
                      <div className="folio-fulfillment__meta">
                        {[order.receivingCompanyName, order.vehicleNumber || (order.pickupStatus === 'pending_pickup' ? '待排车' : '')]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </>
                  )
                },
              },
              {
                key: 'dates',
                title: '关键日期',
                width: 'content',
                render: (order) => (
                  <div className="folio-fulfillment__meta">
                    {order.orderDate ? `下单 ${order.orderDate}` : ''}
                    {order.pickupDate ? `${order.orderDate ? ' · ' : ''}提货 ${order.pickupDate}` : ''}
                    {order.actualReceivedDate
                      ? ` · 实收 ${order.actualReceivedDate}`
                      : order.arrivalDate
                        ? ` · 预计到货 ${order.arrivalDate}`
                        : ''}
                  </div>
                ),
              },
              {
                key: 'ordered',
                title: '订单量',
                width: 'quantity',
                numeric: true,
                render: (order) => formatQtyWithTon(order.allocatedOrderedBoxQty, order.packageUnit, order.allocatedOrderedQtyTon),
              },
              {
                key: 'pickup',
                title: '实际提货量',
                width: 'quantity',
                numeric: true,
                render: (order) => order.pickupStatus === 'picked_up'
                  ? formatQtyWithTon(order.allocatedPickupBoxQty ?? order.allocatedOrderedBoxQty, order.packageUnit, order.allocatedPickupQtyTon)
                  : '未提货',
              },
              {
                key: 'received',
                title: '到货实收量',
                width: 'quantity',
                numeric: true,
                render: (order) => order.allocatedReceivedBoxQty !== null
                  ? formatQtyWithTon(order.allocatedReceivedBoxQty, order.packageUnit, order.allocatedReceivedQtyTon)
                  : '待实收',
              },
            ] satisfies DataTableColumn<ContractFulfillmentOrderItem>[]}
            rowKey={(order) => order.allocationId}
            rows={data.orders}
            stickyFirstColumn
            tableClassName="folio-fulfillment__table"
            viewportClassName="folio-fulfillment__table-wrap"
          />
        )}
      </section>
      </Stack>
    </div>
  )
}
