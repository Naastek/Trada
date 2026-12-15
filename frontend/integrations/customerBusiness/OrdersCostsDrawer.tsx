import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, ChevronUp, ExternalLink, GitBranch, Lock, Plus } from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { MISSING_VALUE, formatDate, formatMoney, formatQuantity } from '@trada/ui/format'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Drawer } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { CustomerBusinessLineageAnchor } from './CustomerBusinessLineageModal'
import type {
  CustomerBusinessApiClient,
  CustomerBusinessCostsPayload,
  CustomerBusinessHost,
  CustomerBusinessHostActions,
  CustomerBusinessOrdersPayload,
  PanoramaCostRow,
  PanoramaOrderRow,
} from './types'

export type DrawerTabKey = 'all' | 'orders' | 'costs'

export interface OrdersCostsDrawerAnchor {
  scopeKind: 'deal' | 'contract'
  scopeId: string
  scopeLabel: string
  customerKey: string
  customerName: string
  parentDeal?: { id: string; code: string; name: string } | null
  initialTab: DrawerTabKey
}

export interface OrdersCostsDrawerProps {
  host: CustomerBusinessHost
  api: CustomerBusinessApiClient
  anchor: OrdersCostsDrawerAnchor | null
  onClose: () => void
  onSwitchAnchor: (next: OrdersCostsDrawerAnchor) => void
  onOpenLineageModal?: (next: CustomerBusinessLineageAnchor) => void
  hostActions?: CustomerBusinessHostActions
  canAccessPacta?: boolean
  canWrite?: boolean
  /** 'drawer' (default) renders slide-over Drawer; 'inline' embeds directly as the 3rd column focus stage */
  presentation?: 'drawer' | 'inline'
  /** Notifies parent when orders/costs tab changes so switching rail anchors preserves the current tab */
  onActiveTabChange?: (tab: DrawerTabKey) => void
  /** Shows loading state while parent workspace is switching to a different customer */
  loadingOverride?: boolean
}

const COST_TYPE_LABELS: Record<string, string> = {
  freight: '运费',
  warehousing: '仓储费',
  handling: '装卸/操作费',
  customs: '报关/清关费',
  inspection: '检验检疫费',
  insurance: '保险费',
  commission: '佣金/代理费',
  sample: '样品费',
  other: '其他费用',
}

const BORNE_BY_LABELS: Record<'company' | 'supplier' | 'customer', string> = {
  company: '我方承担',
  supplier: '供应商承担',
  customer: '客户承担',
}

const SOURCE_SCOPE_META: Record<
  PanoramaCostRow['sourceScope'],
  { label: string; toneClass: string }
> = {
  deal_bundle: { label: '子业务统包', toneClass: 'cbp-micro-tag--warning' },
  contract_direct: { label: '关联合同', toneClass: 'cbp-micro-tag--brand' },
  order_allocated: { label: '订单分摊', toneClass: 'cbp-micro-tag--ok' },
}

const FULFILLMENT_STATUS_LABELS: Record<string, string> = {
  ordered: '待提货',
  dispatched: '已排车',
  picked_up: '在途',
  received: '已实收',
  completed: '已完成',
  cancelled: '已取消',
}

export function OrdersCostsDrawer({
  host,
  api,
  anchor,
  onClose,
  onSwitchAnchor,
  onOpenLineageModal,
  hostActions,
  canAccessPacta = false,
  canWrite = false,
  presentation = 'drawer',
  onActiveTabChange,
  loadingOverride = false,
}: OrdersCostsDrawerProps) {
  const [activeTab, setActiveTab] = useState<DrawerTabKey>(presentation === 'inline' ? 'all' : 'orders')
  const [ordersData, setOrdersData] = useState<CustomerBusinessOrdersPayload | null>(null)
  const [costsData, setCostsData] = useState<CustomerBusinessCostsPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({})
  const [expandedCostIds, setExpandedCostIds] = useState<Record<string, boolean>>({})

  const handleTabChange = useCallback(
    (next: DrawerTabKey) => {
      setActiveTab(next)
      onActiveTabChange?.(next)
    },
    [onActiveTabChange],
  )

  useEffect(() => {
    if (!anchor) return
    setActiveTab(anchor.initialTab)
    onActiveTabChange?.(anchor.initialTab)
    setExpandedOrderIds({})
    setExpandedCostIds({})
  }, [anchor, onActiveTabChange])

  useEffect(() => {
    if (!anchor || loadingOverride) return
    let cancelled = false
    setLoading(true)
    setError(null)

    Promise.all([
      api.fetchOrders({
        scopeKind: anchor.scopeKind,
        scopeId: anchor.scopeId,
        customerKey: anchor.customerKey,
      }),
      api.fetchCosts({
        scopeKind: anchor.scopeKind,
        scopeId: anchor.scopeId,
        customerKey: anchor.customerKey,
      }),
    ])
      .then(([ordersRes, costsRes]) => {
        if (cancelled) return
        setOrdersData(ordersRes)
        setCostsData(costsRes)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '加载订单与费用明细失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, anchor, loadingOverride])

  const effectiveParentDeal =
    ordersData?.parentDeal ?? costsData?.parentDeal ?? anchor?.parentDeal ?? null

  const switchToParentDeal = (tab: DrawerTabKey = activeTab) => {
    if (!anchor || !effectiveParentDeal) return
    onSwitchAnchor({
      scopeKind: 'deal',
      scopeId: effectiveParentDeal.id,
      scopeLabel: effectiveParentDeal.name || effectiveParentDeal.code,
      customerKey: anchor.customerKey,
      customerName: anchor.customerName,
      parentDeal: null,
      initialTab: tab,
    })
  }

  const orderColumns = useMemo<DataTableColumn<PanoramaOrderRow>[]>(
    () => [
      {
        key: 'batchCode',
        title: '批次 / 单号',
        pinned: true,
        minWidth: 94,
        pixelWidth: 96,
        render: (row) => (
          <div className="cbp-contract-cell">
            <span className="cbp-contract-cell__code">{row.batchCode || MISSING_VALUE}</span>
            <span className="cbp-contract-cell__sub">
              {row.sourceKind === 'legacy_execution' ? '历史执行记录' : row.vehicleGroupCode || '履约批次'}
            </span>
          </div>
        ),
      },
      {
        key: 'dispatchDate',
        title: '发运日期',
        minWidth: 82,
        pixelWidth: 86,
        render: (row) => <span className="cbp-num">{formatDate(row.dispatchDate, { timeZone: 'Asia/Shanghai' })}</span>,
      },
      {
        key: 'vehicleNumber',
        title: '车牌 / 船名',
        minWidth: 74,
        pixelWidth: 78,
        render: (row) => row.vehicleNumber || MISSING_VALUE,
      },
      {
        key: 'productName',
        title: '产品',
        minWidth: 80,
        pixelWidth: 84,
        render: (row) => row.productName || MISSING_VALUE,
      },
      {
        key: 'contractSplits',
        title: '合同拆分（采 / 销）',
        minWidth: 112,
        pixelWidth: 116,
        render: (row) => {
          const pAllocs = row.purchaseAllocations ?? []
          const sAllocs = row.saleAllocations ?? []
          const pMasked = row.maskedPurchaseAllocationCount ?? 0
          const sMasked = row.maskedSaleAllocationCount ?? 0
          const totalCount = pAllocs.length + sAllocs.length + pMasked + sMasked
          const isMulti = totalCount > 1 || pMasked > 0 || sMasked > 0
          const expanded = Boolean(expandedOrderIds[row.id])

          if (totalCount === 0) {
            const fallback = [row.purchaseContractCode, row.saleContractCode].filter(Boolean).join(' ➔ ')
            return fallback ? <span className="cbp-num">{fallback}</span> : <span className="cbp-muted">{MISSING_VALUE}</span>
          }

          return (
            <div className="cbp-split-cell">
              <div className="cbp-split-cell__head">
                <span className="cbp-num">
                  {totalCount === 1
                    ? (pAllocs[0]?.contractCode ?? sAllocs[0]?.contractCode ?? MISSING_VALUE)
                    : `采 ${pAllocs.length + pMasked} 份 / 销 ${sAllocs.length + sMasked} 份`}
                </span>
                {isMulti ? (
                  <button
                    type="button"
                    className="cbp-inline-expand-btn"
                    data-testid={`cbp-order-split-toggle-${row.id}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setExpandedOrderIds((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
                    }}
                  >
                    {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    <span>{expanded ? '收起' : `展开 ${totalCount} 份`}</span>
                  </button>
                ) : null}
              </div>
              {expanded ? (
                <div className="cbp-inline-detail" data-testid={`cbp-order-split-detail-${row.id}`}>
                  {pAllocs.map((pa) => (
                    <div key={pa.allocationId} className="cbp-inline-detail__row">
                      <span className="cbp-micro-tag">采</span>
                      <strong>{pa.contractCode ?? MISSING_VALUE}</strong>
                      {pa.tierLabel ? <span className="cbp-muted">[{pa.tierLabel}]</span> : null}
                      <span className="cbp-num">
                        {pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon !== null
                          ? formatQuantity(pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon!, {
                              scale: 3,
                              trimZeros: true,
                              unit: '吨',
                            })
                          : MISSING_VALUE}
                      </span>
                      {pa.amount && pa.currency ? (
                        <span className="cbp-num">
                          {formatMoney(pa.amount, { currency: pa.currency, scale: 2 })}
                        </span>
                      ) : null}
                    </div>
                  ))}
                  {pMasked > 0 ? (
                    <div className="cbp-inline-detail__masked">
                      另含 {pMasked} 份范围外采购分配（已脱敏）
                    </div>
                  ) : null}
                  {sAllocs.map((sa) => (
                    <div key={sa.allocationId} className="cbp-inline-detail__row">
                      <span className="cbp-micro-tag cbp-micro-tag--brand">销</span>
                      <strong>{sa.contractCode ?? MISSING_VALUE}</strong>
                      {sa.tierLabel ? <span className="cbp-muted">[{sa.tierLabel}]</span> : null}
                      <span className="cbp-num">
                        {sa.receivedQtyTon ?? sa.pickupQtyTon ?? sa.orderedQtyTon !== null
                          ? formatQuantity(sa.receivedQtyTon ?? sa.pickupQtyTon ?? sa.orderedQtyTon!, {
                              scale: 3,
                              trimZeros: true,
                              unit: '吨',
                            })
                          : MISSING_VALUE}
                      </span>
                      {sa.amount && sa.currency ? (
                        <span className="cbp-num">
                          {formatMoney(sa.amount, { currency: sa.currency, scale: 2 })}
                        </span>
                      ) : null}
                    </div>
                  ))}
                  {sMasked > 0 ? (
                    <div className="cbp-inline-detail__masked">
                      另含 {sMasked} 份范围外销售分配（已脱敏）
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'tonnage',
        title: '约定 / 提货 / 实收（吨）',
        numeric: true,
        minWidth: 124,
        pixelWidth: 132,
        render: (row) => {
          const ordered =
            row.orderedQtyTon !== null
              ? formatQuantity(row.orderedQtyTon, { scale: 3, trimZeros: true })
              : MISSING_VALUE
          const pickup =
            row.pickupQtyTon !== null
              ? formatQuantity(row.pickupQtyTon, { scale: 3, trimZeros: true })
              : MISSING_VALUE
          const received =
            row.receivedQtyTon !== null
              ? formatQuantity(row.receivedQtyTon, { scale: 3, trimZeros: true })
              : MISSING_VALUE
          return (
            <div className="cbp-contract-cell" style={{ alignItems: 'flex-end' }}>
              <span className="cbp-num">
                {ordered} / {pickup} / {received}
              </span>
              {row.orderedBoxQty !== null ? (
                <span className="cbp-contract-cell__sub cbp-num">
                  {row.orderedBoxQty} {row.packageUnit}
                </span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'orderContractAmount',
        title: '订单合同金额',
        numeric: true,
        minWidth: 118,
        pixelWidth: 122,
        render: (row) =>
          row.orderContractAmount !== null && row.currency ? (
            <span className="cbp-num">
              {formatMoney(row.orderContractAmount, { currency: row.currency, scale: 2 })}
            </span>
          ) : (
            <span className="cbp-muted" title={row.orderAmountMissingReason ?? '缺商业条款单价'}>
              {MISSING_VALUE}
            </span>
          ),
      },
      {
        key: 'costCount',
        title: '关联费用',
        numeric: true,
        minWidth: 58,
        pixelWidth: 64,
        render: (row) =>
          row.costCount > 0 ? (
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              onClick={(e) => {
                e.stopPropagation()
                handleTabChange('costs')
              }}
              title="切换查看本范围关联费用"
            >
              费 {row.costCount}
            </button>
          ) : (
            <span className="cbp-num cbp-muted">{MISSING_VALUE}</span>
          ),
      },
      {
        key: 'status',
        title: '履约状态',
        minWidth: 62,
        pixelWidth: 68,
        render: (row) => {
          const label = FULFILLMENT_STATUS_LABELS[row.fulfillmentStatus] ?? row.fulfillmentStatus
          const tone =
            row.fulfillmentStatus === 'received' || row.fulfillmentStatus === 'completed'
              ? 'cbp-micro-tag--ok'
              : row.fulfillmentStatus === 'cancelled'
                ? 'cbp-micro-tag--danger'
                : 'cbp-micro-tag--brand'
          return <span className={`cbp-micro-tag ${tone}`}>{label}</span>
        },
      },
    ],
    [expandedOrderIds, handleTabChange],
  )

  const costColumns = useMemo<DataTableColumn<PanoramaCostRow>[]>(
    () => [
      {
        key: 'code',
        title: '费用单号',
        pinned: true,
        minWidth: 108,
        render: (row) => (
          <div className="cbp-contract-cell">
            <span className="cbp-contract-cell__code cbp-num">{row.code || MISSING_VALUE}</span>
            <span className="cbp-contract-cell__sub">
              {formatDate(row.expectedPaymentDate || row.createdAt, { timeZone: 'Asia/Shanghai' })}
            </span>
          </div>
        ),
      },
      {
        key: 'sourceScope',
        title: '来源范围',
        minWidth: 92,
        render: (row) => {
          const meta = SOURCE_SCOPE_META[row.sourceScope]
          return <span className={`cbp-micro-tag ${meta.toneClass}`}>{meta.label}</span>
        },
      },
      {
        key: 'label',
        title: '费用类别与分摊明细',
        minWidth: 220,
        render: (row) => {
          const allocLines = row.allocationLines ?? []
          const maskedCount = row.maskedAllocationCount ?? 0
          const hasExpandable =
            allocLines.length > 0 || row.contractRefs.length > 1 || maskedCount > 0 || row.sourceScope === 'deal_bundle'
          const expanded = Boolean(expandedCostIds[row.id])

          return (
            <div className="cbp-split-cell">
              <div className="cbp-contract-cell">
                <span className="cbp-contract-cell__code">
                  {COST_TYPE_LABELS[row.costType] ?? row.costType} · {row.label}
                </span>
                <span className="cbp-contract-cell__sub">
                  {row.payeePartyName ? `收款方：${row.payeePartyName}` : row.notes || MISSING_VALUE}
                </span>
              </div>
              {hasExpandable ? (
                <div className="cbp-split-cell__head" style={{ marginTop: 3 }}>
                  <button
                    type="button"
                    className="cbp-inline-expand-btn"
                    data-testid={`cbp-cost-alloc-toggle-${row.id}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setExpandedCostIds((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
                    }}
                  >
                    {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    <span>
                      {expanded
                        ? '收起分摊'
                        : row.sourceScope === 'deal_bundle'
                          ? '子业务统包说明'
                          : allocLines.length > 0
                            ? `分摊明细 (${allocLines.length}${maskedCount > 0 ? `+${maskedCount}脱敏` : ''})`
                            : `关联合同 (${row.contractRefs.length})`}
                    </span>
                  </button>
                </div>
              ) : null}
              {expanded ? (
                <div className="cbp-inline-detail" data-testid={`cbp-cost-alloc-detail-${row.id}`}>
                  {row.sourceScope === 'deal_bundle' ? (
                    <div className="cbp-inline-detail__row">
                      <span>子业务统包费用（直挂子业务「{row.dealName || MISSING_VALUE}」，不强拆到单份合同）</span>
                    </div>
                  ) : null}
                  {allocLines.map((al) => (
                    <div key={al.id} className="cbp-inline-detail__row">
                      <strong>{al.batchCode || MISSING_VALUE}</strong>
                      {al.contractCodes.length > 0 ? (
                        <span className="cbp-muted">{al.contractCodes.join('、')}</span>
                      ) : null}
                      {al.productName ? <span className="cbp-muted">{al.productName}</span> : null}
                      <span className="cbp-num">
                        {al.allocatedAmount !== null
                          ? formatMoney(al.allocatedAmount, { currency: row.currency, scale: 2 })
                          : MISSING_VALUE}
                      </span>
                      {!al.inCurrentScope ? <span className="cbp-micro-tag">同授权他单</span> : null}
                    </div>
                  ))}
                  {allocLines.length === 0 && row.contractRefs.length > 0 ? (
                    <div className="cbp-inline-detail__row">
                      <span>关联合同：{row.contractRefs.map((c) => c.code).join('、')}</span>
                    </div>
                  ) : null}
                  {maskedCount > 0 ? (
                    <div className="cbp-inline-detail__masked">
                      另含 {maskedCount} 笔范围外拼车分摊（已脱敏，不展示外单与整票原额）
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'borneBy',
        title: '承担方',
        minWidth: 82,
        render: (row) => BORNE_BY_LABELS[row.borneBy] ?? row.borneBy,
      },
      {
        key: 'effectiveAmount',
        title: '整票有效金额',
        numeric: true,
        minWidth: 122,
        render: (row) =>
          row.isScopeTruncated || row.effectiveAmount === null ? (
            <span
              className="cbp-muted"
              title="跨授权集团拼单费用，已遮罩整票总额，仅计本账号可见分摊额"
            >
              {MISSING_VALUE}
            </span>
          ) : (
            <span className="cbp-num">
              {formatMoney(row.effectiveAmount, { currency: row.currency, scale: 2 })}
            </span>
          ),
      },
      {
        key: 'scopedAmount',
        title: '本范围归属 / 分摊金额',
        numeric: true,
        minWidth: 136,
        render: (row) =>
          row.scopedAmount !== null ? (
            <span className="cbp-num" style={{ fontWeight: 600 }}>
              {formatMoney(row.scopedAmount, { currency: row.currency, scale: 2 })}
            </span>
          ) : (
            <span className="cbp-muted">{MISSING_VALUE}</span>
          ),
      },
      {
        key: 'status',
        title: '状态',
        minWidth: 96,
        render: (row) => (
          <div className="cbp-micro-dots">
            <span
              className={`cbp-micro-tag ${
                row.status === 'reconciled'
                  ? 'cbp-micro-tag--ok'
                  : row.status === 'actual'
                    ? 'cbp-micro-tag--brand'
                    : 'cbp-micro-tag--warning'
              }`}
            >
              {row.status === 'reconciled' ? '已核平' : row.status === 'actual' ? '实绩' : '预估'}
            </span>
            {row.isLocked ? (
              <span className="cbp-micro-tag" title="财务已锁账">
                <Lock size={11} aria-hidden="true" />
              </span>
            ) : null}
          </div>
        ),
      },
    ],
    [expandedCostIds],
  )

  const drawerTitle = anchor
    ? anchor.scopeKind === 'deal'
      ? `子业务明细 · ${anchor.scopeLabel}`
      : `合同明细 · ${anchor.scopeLabel}`
    : '明细'

  const isInline = presentation === 'inline'
  const showLoading = loading || loadingOverride

  const actionButtons = anchor ? (
    <div className="cbp-stage-actions">
      {onOpenLineageModal ? (
        <Button
          variant="secondary"
          icon={<GitBranch size={14} />}
          data-testid="cbp-drawer-open-lineage"
          onClick={() =>
            onOpenLineageModal({
              anchorKind: anchor.scopeKind,
              anchorId: anchor.scopeId,
              label: anchor.scopeLabel,
              customerKey: anchor.customerKey,
            })
          }
        >
          上下游链路
        </Button>
      ) : null}
      {host === 'pacta' && canWrite && hostActions?.onRecordCost && (isInline || activeTab === 'costs') ? (
        <Button
          variant={isInline ? 'primary' : 'secondary'}
          icon={<Plus size={14} />}
          onClick={() =>
            hostActions.onRecordCost?.({
              scopeKind: anchor.scopeKind,
              scopeId: anchor.scopeId,
              label: anchor.scopeLabel,
            })
          }
        >
          登记费用
        </Button>
      ) : null}
      {host === 'richer' && hostActions?.onOpenInPacta ? (
        <Button
          variant="secondary"
          icon={<ExternalLink size={14} />}
          disabled={!canAccessPacta}
          title={canAccessPacta ? '前往 Pacta 办理履约或登记费用' : '当前账号尚未开通 Pacta 访问权限'}
          onClick={() =>
            hostActions.onOpenInPacta?.({
              customerKey: anchor.customerKey,
              dealId: anchor.scopeKind === 'deal' ? anchor.scopeId : effectiveParentDeal?.id ?? null,
              contractId: anchor.scopeKind === 'contract' ? anchor.scopeId : null,
              action: activeTab === 'costs' ? 'record_cost' : 'view',
            })
          }
        >
          在 Pacta 办理
        </Button>
      ) : null}
    </div>
  ) : null

  const breadcrumbNav = anchor ? (
    <nav className="cbp-breadcrumb" aria-label="业务层级面包屑">
      <span>{anchor.customerName}</span>
      {anchor.scopeKind === 'contract' && effectiveParentDeal ? (
        <>
          <ChevronRight size={13} aria-hidden="true" />
          <button
            type="button"
            className="cbp-breadcrumb__btn"
            data-testid="cbp-breadcrumb-parent-deal"
            onClick={() => switchToParentDeal(activeTab)}
          >
            {effectiveParentDeal.name || effectiveParentDeal.code}
          </button>
          <ChevronRight size={13} aria-hidden="true" />
          <span className="cbp-breadcrumb__current">{anchor.scopeLabel}</span>
          {isInline ? (
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              onClick={() => switchToParentDeal(activeTab)}
            >
              看子业务全部
            </button>
          ) : null}
        </>
      ) : (
        <>
          <ChevronRight size={13} aria-hidden="true" />
          <span className="cbp-breadcrumb__current">{anchor.scopeLabel}</span>
        </>
      )}
    </nav>
  ) : null

  const effectiveTab: DrawerTabKey = !isInline && activeTab === 'all' ? 'orders' : activeTab

  const renderOrdersSection = (showHeading: boolean) => (
    <section className="cbp-stage-subsec" data-testid="cbp-orders-section" aria-label="履约订单明细">
      {showHeading ? (
        <div className="cbp-stage-subsec__head">
          <h3 className="cbp-stage-subsec__title">
            <span>履约车次与订单明细</span>
            <span className="cbp-section-block__count">({ordersData?.summary.totalOrderCount ?? 0})</span>
          </h3>
        </div>
      ) : null}
      {ordersData ? (
        <div className="cbp-drawer-summary-strip">
          <div className="cbp-drawer-summary-items">
            <span className="cbp-drawer-summary-metric">
              订单笔数 <strong>{ordersData.summary.totalOrderCount}</strong>
            </span>
            <span className="cbp-drawer-summary-metric">
              约定总吨
              <strong>
                {ordersData.summary.totalOrderedTon !== null
                  ? formatQuantity(ordersData.summary.totalOrderedTon, {
                      scale: 3,
                      trimZeros: true,
                      unit: '吨',
                    })
                  : MISSING_VALUE}
              </strong>
            </span>
            <span className="cbp-drawer-summary-metric">
              实收总吨
              <strong>
                {ordersData.summary.totalReceivedTon !== null
                  ? formatQuantity(ordersData.summary.totalReceivedTon, {
                      scale: 3,
                      trimZeros: true,
                      unit: '吨',
                    })
                  : MISSING_VALUE}
              </strong>
            </span>
            {ordersData.summary.contractAmountsByCurrency.map((amt) => (
              <span key={amt.currency} className="cbp-drawer-summary-metric">
                订单合同额
                <strong>{formatMoney(amt.amount, { currency: amt.currency, scale: 2 })}</strong>
              </span>
            ))}
          </div>
          {ordersData.summary.missingAmountCount > 0 ? (
            <span className="cbp-muted">
              另有 {ordersData.summary.missingAmountCount} 笔缺条款单价
            </span>
          ) : null}
        </div>
      ) : null}

      <DataTable
        ariaLabel="履约订单明细表"
        columns={orderColumns}
        rows={ordersData?.orders ?? []}
        rowKey={(row) => row.id}
        stickyFirstColumn
        compact
        emptyTitle="暂无履约订单"
        emptyMessage="当前范围内尚未产生发运批次或历史执行记录。"
      />
    </section>
  )

  const renderCostsSection = (showHeading: boolean) => (
    <section className="cbp-stage-subsec" data-testid="cbp-costs-section" aria-label="关联费用分摊明细">
      {showHeading ? (
        <div className="cbp-stage-subsec__head">
          <h3 className="cbp-stage-subsec__title">
            <span>关联费用分摊明细</span>
            <span className="cbp-section-block__count">({costsData?.costs.length ?? 0})</span>
          </h3>
        </div>
      ) : null}
      {anchor &&
      anchor.scopeKind === 'contract' &&
      costsData &&
      costsData.dealBundleCostCount > 0 &&
      effectiveParentDeal ? (
        <div className="cbp-bundle-hint" data-testid="cbp-deal-bundle-hint">
          <span>
            本子业务另有 {costsData.dealBundleCostCount} 笔归组统包费用，点击上方子业务名查看全集。
          </span>
          <TextAction onClick={() => switchToParentDeal(effectiveTab === 'all' ? 'all' : 'costs')}>
            查看「{effectiveParentDeal.name || effectiveParentDeal.code}」全部费用
          </TextAction>
        </div>
      ) : null}

      <DataTable
        ariaLabel="关联费用明细表"
        columns={costColumns}
        rows={costsData?.costs ?? []}
        rowKey={(row) => row.id}
        stickyFirstColumn
        compact
        emptyTitle="暂无关联费用"
        emptyMessage="当前范围内未登记归组统包费、合同费或订单分摊费用。"
      />

      {costsData && costsData.summaryByBorneAndCurrency.length > 0 ? (
        <div className="cbp-cost-footer-summary" data-testid="cbp-cost-summary">
          <span>按承担方与币种汇总（仅计本范围分摊额，不双计）：</span>
          {costsData.summaryByBorneAndCurrency.map((item) => (
            <span key={`${item.borneBy}-${item.currency}`}>
              {BORNE_BY_LABELS[item.borneBy]}（{item.itemCount} 笔）
              <strong>
                {formatMoney(item.totalScopedAmount, { currency: item.currency, scale: 2 })}
              </strong>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  )

  const innerContent = anchor ? (
    <div
      className={['cbp-drawer-content', isInline ? 'cbp-drawer-content--inline' : '']
        .filter(Boolean)
        .join(' ')}
      data-testid="cbp-orders-costs-drawer"
    >
      {isInline ? (
        <header className="cbp-stage-head">
          <div className="cbp-stage-head__left">
            <span className="cbp-pane-badge" aria-hidden="true">03</span>
            {breadcrumbNav}
          </div>
          {actionButtons}
        </header>
      ) : (
        breadcrumbNav
      )}

      {/* Single-row tab bar + host action / collapse button */}
      <div className={['cbp-drawer-tabs-row', isInline ? 'cbp-drawer-tabs-row--inline' : ''].filter(Boolean).join(' ')}>
        <SegmentedControl<DrawerTabKey>
          ariaLabel="明细视图切换"
          value={effectiveTab}
          onChange={handleTabChange}
          options={
            isInline
              ? [
                  {
                    value: 'all',
                    label: '全部同屏',
                  },
                  {
                    value: 'orders',
                    label: `仅履约订单 (${ordersData?.summary.totalOrderCount ?? 0})`,
                  },
                  {
                    value: 'costs',
                    label: `仅关联费用 (${costsData?.costs.length ?? 0})`,
                  },
                ]
              : [
                  {
                    value: 'orders',
                    label: `履约订单 (${ordersData?.summary.totalOrderCount ?? 0})`,
                  },
                  {
                    value: 'costs',
                    label: `关联费用 (${costsData?.costs.length ?? 0})`,
                  },
                ]
          }
        />

        {isInline ? (
          <button
            type="button"
            className="cbp-pill-btn"
            data-testid="cbp-stage-collapse"
            onClick={onClose}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>展开合同表</span>
          </button>
        ) : (
          actionButtons
        )}
      </div>

      <div className={isInline ? 'cbp-stage-body' : 'cbp-drawer-body'}>
        {showLoading ? (
          <LoadingState message="正在加载订单与费用明细..." />
        ) : error ? (
          <ErrorState message={error} />
        ) : effectiveTab === 'all' ? (
          <>
            {renderOrdersSection(true)}
            {renderCostsSection(true)}
          </>
        ) : effectiveTab === 'orders' ? (
          renderOrdersSection(false)
        ) : (
          renderCostsSection(false)
        )}
      </div>
    </div>
  ) : null

  if (isInline) {
    if (!anchor) {
      return (
        <div
          className="cbp-drawer-content cbp-drawer-content--inline"
          data-testid="cbp-orders-costs-drawer"
        >
          <header className="cbp-stage-head">
            <div className="cbp-stage-head__left">
              <span className="cbp-pane-badge" aria-hidden="true">03</span>
              <span className="cbp-breadcrumb__current">履约订单与关联费用</span>
            </div>
            <button
              type="button"
              className="cbp-pill-btn"
              data-testid="cbp-stage-collapse"
              onClick={onClose}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>展开合同表</span>
            </button>
          </header>
          <div className="cbp-stage-body">
            {loadingOverride ? (
              <LoadingState message="正在加载订单与费用明细..." />
            ) : (
              <EmptyState
                title="暂无履约订单或关联费用"
                message="当前客户或子业务范围内尚未关联可展开的履约明细，可切换左侧客户或返回合同表新建业务。"
              />
            )}
          </div>
        </div>
      )
    }
    return innerContent
  }

  return (
    <Drawer
      open={Boolean(anchor)}
      onClose={onClose}
      side="right"
      mobilePlacement="bottom"
      width={940}
      className="cbp-drawer"
      title={drawerTitle}
    >
      {innerContent}
    </Drawer>
  )
}
