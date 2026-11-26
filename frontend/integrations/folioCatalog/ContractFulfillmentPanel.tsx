import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Chip, Stack } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import {
  folioApi,
  type ContractFulfillmentOrderItem,
  type ContractFulfillmentProgress,
  type ContractProductProgress,
} from './api'

function formatQty(value: number | null | undefined, unit?: string | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const text = Number.isInteger(value) ? value.toLocaleString('zh-CN') : value.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
  return unit ? `${text} ${unit}` : text
}

function formatTon(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  return `${value.toLocaleString('zh-CN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} 吨`
}

function formatQtyWithTon(qty: number | null | undefined, unit: string | null | undefined, ton: number | null | undefined): string {
  if (qty === null || qty === undefined) return '—'
  const base = formatQty(qty, unit)
  if (!ton || unit === '吨') return base
  return `${base}（${formatTon(ton)}）`
}

function orderStatusLabel(item: ContractFulfillmentOrderItem): { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' } {
  if (item.receiptStatus === 'received') return { label: '已实收', tone: 'success' }
  if (item.receiptStatus === 'received_with_variance') return { label: '差异实收', tone: 'warning' }
  if (item.pickupStatus === 'picked_up') return { label: '已提货·在途', tone: 'info' }
  return { label: '已录订单·未提货', tone: 'neutral' }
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
            <Chip>未提货 {data.summary.pendingPickupLines}</Chip>
            <Chip>已提货在途 {data.summary.pickedUpInTransitLines}</Chip>
            <Chip>已实收 {data.summary.receivedLines}</Chip>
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
          <div className="folio-fulfillment__table-wrap">
            <table className="folio-fulfillment__table">
              <thead>
                <tr>
                  <th>产品与规格</th>
                  <th>合同约定总量</th>
                  <th>已录订单（未提货）</th>
                  <th>已提货（在途）</th>
                  <th>累计实际提货</th>
                  <th>已实收 / 核销</th>
                  <th>剩余可用量</th>
                </tr>
              </thead>
              <tbody>
                {data.productProgress.map((item) => {
                  const unit = item.packageUnit || item.agreedUnit || '箱'
                  const isOverDispatched = item.remainingAvailableQty !== null && item.remainingAvailableQty < 0
                  const usedRatio =
                    !item.isFrameworkUnlimited && item.agreedQuantity && item.agreedQuantity > 0 && item.remainingAvailableQty !== null
                      ? Math.min(100, Math.max(0, ((item.agreedQuantity - item.remainingAvailableQty) / item.agreedQuantity) * 100))
                      : null

                  return (
                    <tr key={item.productId}>
                      <td>
                        <div className="folio-fulfillment__primary">{item.productName}</div>
                        <div className="folio-fulfillment__meta">
                          {[item.productSpec, deductionBasisLabel(item, data.contractKind)].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td>
                        {item.isFrameworkUnlimited ? (
                          <Chip>框架不限量</Chip>
                        ) : item.agreedQuantity !== null ? (
                          <>
                            <div className="folio-fulfillment__primary">{formatQty(item.agreedQuantity, item.agreedUnit || unit)}</div>
                            {item.agreedQtyTon !== null && item.agreedUnit !== '吨' ? (
                              <div className="folio-fulfillment__meta">{formatTon(item.agreedQtyTon)}</div>
                            ) : null}
                          </>
                        ) : (
                          '未约定总量'
                        )}
                      </td>
                      <td>{formatQtyWithTon(item.orderedPendingPickupBoxQty, unit, item.orderedPendingPickupTon)}</td>
                      <td>{formatQtyWithTon(item.pickedUpInTransitBoxQty, unit, item.pickedUpInTransitTon)}</td>
                      <td>{formatQtyWithTon(item.actualPickedUpBoxQty, unit, item.actualPickedUpTon)}</td>
                      <td>{formatQtyWithTon(item.receivedBoxQty, unit, item.receivedTon)}</td>
                      <td>
                        {item.isFrameworkUnlimited ? (
                          <div className="folio-fulfillment__meta">
                            累计已执行 {formatQtyWithTon(item.inTransitPendingBoxQty + item.receivedBoxQty, unit, item.inTransitPendingTon + item.receivedTon)}
                          </div>
                        ) : item.remainingAvailableQty !== null ? (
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
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="folio-fulfillment__section" aria-label="订单与实际提货明细">
        <h3 className="folio-fulfillment__heading">订单与实际提货明细</h3>
        {data.orders.length === 0 ? (
          <EmptyState title={null} message="该合同暂无订单或提货记录，在 Pacta 或制单台发起履约后将自动同步显示。" />
        ) : (
          <div className="folio-fulfillment__table-wrap">
            <table className="folio-fulfillment__table">
              <thead>
                <tr>
                  <th>批次 / 状态</th>
                  <th>产品与规格</th>
                  <th>发运路线 / 车辆</th>
                  <th>关键日期</th>
                  <th>订单量</th>
                  <th>实际提货量</th>
                  <th>到货实收量</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => {
                  const status = orderStatusLabel(order)
                  const route = [order.shipFromWarehouseName || '未指定发货仓', order.shipToLocationName || order.destinationCity || '—'].join(' → ')
                  return (
                    <tr key={order.allocationId}>
                      <td>
                        <div className="folio-fulfillment__primary">{order.batchCode}</div>
                        <div className="folio-fulfillment__chips">
                          <span className={`folio-fulfillment__badge folio-fulfillment__badge--${status.tone}`}>{status.label}</span>
                          {order.allocationMode === 'cross_contract_split' ? (
                            <span className="folio-fulfillment__badge folio-fulfillment__badge--neutral">跨合同拆分</span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div className="folio-fulfillment__primary">{order.productName}</div>
                        <div className="folio-fulfillment__meta">{order.productSpec || order.packageUnit}</div>
                      </td>
                      <td>
                        <div className="folio-fulfillment__primary">{route}</div>
                        <div className="folio-fulfillment__meta">
                          {[order.receivingCompanyName, order.vehicleNumber || (order.pickupStatus === 'pending_pickup' ? '待排车' : '')]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </div>
                      </td>
                      <td>
                        <div className="folio-fulfillment__meta">
                          {order.orderDate ? `下单 ${order.orderDate}` : ''}
                          {order.pickupDate ? `${order.orderDate ? ' · ' : ''}提货 ${order.pickupDate}` : ''}
                          {order.actualReceivedDate
                            ? ` · 实收 ${order.actualReceivedDate}`
                            : order.arrivalDate
                              ? ` · 预计到货 ${order.arrivalDate}`
                              : ''}
                        </div>
                      </td>
                      <td>{formatQtyWithTon(order.allocatedOrderedBoxQty, order.packageUnit, order.allocatedOrderedQtyTon)}</td>
                      <td>
                        {order.pickupStatus === 'picked_up'
                          ? formatQtyWithTon(order.allocatedPickupBoxQty ?? order.allocatedOrderedBoxQty, order.packageUnit, order.allocatedPickupQtyTon)
                          : '未提货'}
                      </td>
                      <td>
                        {order.allocatedReceivedBoxQty !== null
                          ? formatQtyWithTon(order.allocatedReceivedBoxQty, order.packageUnit, order.allocatedReceivedQtyTon)
                          : '待实收'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </Stack>
    </div>
  )
}
