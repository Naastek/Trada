import { useMemo, useState, type DragEvent } from 'react'
import { GitBranch, MoreHorizontal, ReceiptText, Truck } from 'lucide-react'
import { IconButton, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { MISSING_VALUE, formatMoney, formatPercent, formatQuantity } from '@trada/ui/format'
import type {
  CustomerBusinessHost,
  CustomerBusinessMetric,
  CustomerShareSummary,
  SubBusinessShareItem,
} from './types'

const MAX_DEFAULT_VISIBLE_SUBS = 8

function segmentColorVar(index: number, isVirtual: boolean): string {
  if (isVirtual) return 'var(--cbp-seg-virtual)'
  return `var(--cbp-seg-${index % 8})`
}

export interface ShareBandSectionProps {
  host: CustomerBusinessHost
  metric: CustomerBusinessMetric
  shareSummary: CustomerShareSummary
  subBusinesses: SubBusinessShareItem[]
  selectedSubBusinessId: string | null
  onToggleSubBusiness: (subBusinessId: string) => void
  onOpenOrders: (sub: SubBusinessShareItem) => void
  onOpenCosts: (sub: SubBusinessShareItem) => void
  onOpenLineage?: (sub: SubBusinessShareItem) => void
  onOpenSubMenu?: (sub: SubBusinessShareItem, anchorEl: HTMLButtonElement) => void
  canDragDropAssign?: boolean
  onDropContractToSubBusiness?: (contractId: string, targetSubBusinessId: string) => void
}

export function ShareBandSection({
  metric,
  shareSummary,
  subBusinesses,
  selectedSubBusinessId,
  onToggleSubBusiness,
  onOpenOrders,
  onOpenCosts,
  onOpenLineage,
  onOpenSubMenu,
  canDragDropAssign = false,
  onDropContractToSubBusiness,
}: ShareBandSectionProps) {
  const [subSearch, setSubSearch] = useState('')
  const [expandedAll, setExpandedAll] = useState(false)
  const [dragOverSubId, setDragOverSubId] = useState<string | null>(null)

  const colorBySubId = useMemo(() => {
    const map = new Map<string, string>()
    let colorIdx = 0
    for (const sub of subBusinesses) {
      if (sub.isVirtual) {
        map.set(sub.id, segmentColorVar(0, true))
      } else {
        map.set(sub.id, segmentColorVar(colorIdx, false))
        colorIdx += 1
      }
    }
    return map
  }, [subBusinesses])

  const filteredSubs = useMemo(() => {
    const q = subSearch.trim().toLowerCase()
    if (!q) return subBusinesses
    return subBusinesses.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.code && s.code.toLowerCase().includes(q)) ||
        (s.tradeType && s.tradeType.toLowerCase().includes(q)),
    )
  }, [subBusinesses, subSearch])

  const visibleSubs = useMemo(() => {
    if (expandedAll || subSearch.trim()) return filteredSubs
    return filteredSubs.slice(0, MAX_DEFAULT_VISIBLE_SUBS)
  }, [filteredSubs, expandedAll, subSearch])

  const hiddenCount = filteredSubs.length - visibleSubs.length

  const handleDragOver = (event: DragEvent<HTMLDivElement>, sub: SubBusinessShareItem) => {
    if (!canDragDropAssign || !sub.isWritableTarget || sub.status !== 'active') return
    if (!event.dataTransfer.types.includes('application/x-trada-contract-id')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dragOverSubId !== sub.id) setDragOverSubId(sub.id)
  }

  const handleDragLeave = (subId: string) => {
    if (dragOverSubId === subId) setDragOverSubId(null)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>, sub: SubBusinessShareItem) => {
    setDragOverSubId(null)
    if (!canDragDropAssign || !sub.isWritableTarget || sub.status !== 'active') return
    const contractId = event.dataTransfer.getData('application/x-trada-contract-id')
    if (!contractId) return
    event.preventDefault()
    onDropContractToSubBusiness?.(contractId, sub.id)
  }

  return (
    <section className="cbp-share-section" aria-label="子业务占比分布">
      {/* Stacked 100% Share Bar(s) — never changes denominator when a sub-business is selected */}
      <div className="cbp-share-bars">
        {metric === 'sale_tonnage' ? (
          <div className="cbp-share-bar-row" data-testid="cbp-share-bar-tonnage">
            <div className="cbp-share-bar-row__head">
              <div className="cbp-share-bar-row__label">
                <span>销售合同总吨数</span>
                <span className="cbp-share-bar-row__total">
                  {shareSummary.tonnage.totalTon !== null
                    ? formatQuantity(shareSummary.tonnage.totalTon, { scale: 3, trimZeros: true, unit: '吨' })
                    : MISSING_VALUE}
                </span>
                <span className="cbp-muted">（已覆盖 {shareSummary.tonnage.coveredCount} 份销售合同）</span>
              </div>
              {shareSummary.tonnage.missingCount > 0 ? (
                <span className="cbp-share-bar-row__note">
                  未覆盖 {shareSummary.tonnage.missingCount} 份（缺净重，仅对已知吨数部分计算占比）
                </span>
              ) : null}
            </div>
            <div className="cbp-share-track" role="group" aria-label="销售合同吨数占比色带">
              {shareSummary.tonnage.segments.length > 0 ? (
                shareSummary.tonnage.segments.map((seg) => {
                  const active = selectedSubBusinessId === seg.subBusinessId
                  const dimmed = selectedSubBusinessId !== null && !active
                  const bg = colorBySubId.get(seg.subBusinessId) ?? 'var(--cbp-seg-0)'
                  return (
                    <button
                      key={seg.subBusinessId}
                      type="button"
                      className={[
                        'cbp-share-segment',
                        active ? 'cbp-share-segment--active' : '',
                        dimmed ? 'cbp-share-segment--dimmed' : '',
                        seg.isVirtual ? 'cbp-share-segment--virtual' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{
                        width: `${Math.max(seg.sharePercent, 0.5)}%`,
                        backgroundColor: bg,
                      }}
                      title={`${seg.name}：${formatQuantity(seg.valueTon, { scale: 3, trimZeros: true, unit: '吨' })}（${formatPercent(seg.sharePercent, { scale: 1, input: 'percent' })}）`}
                      aria-label={`筛选子业务 ${seg.name}`}
                      aria-pressed={active}
                      onClick={() => onToggleSubBusiness(seg.subBusinessId)}
                    />
                  )
                })
              ) : null}
            </div>
          </div>
        ) : (
          <>
            {shareSummary.currencies.length > 0 ? (
              shareSummary.currencies.map((bar) => (
                <div
                  key={bar.currency}
                  className="cbp-share-bar-row"
                  data-testid={`cbp-share-bar-currency-${bar.currency}`}
                >
                  <div className="cbp-share-bar-row__head">
                    <div className="cbp-share-bar-row__label">
                      <span>{bar.currency} 销售合同额（含税）</span>
                      <span className="cbp-share-bar-row__total">
                        {formatMoney(bar.totalAmount, { currency: bar.currency, scale: 2 })}
                      </span>
                      <span className="cbp-muted">（{bar.coveredCount} 份）</span>
                    </div>
                  </div>
                  <div className="cbp-share-track" role="group" aria-label={`${bar.currency} 销售合同额占比色带`}>
                    {bar.segments.map((seg) => {
                      const active = selectedSubBusinessId === seg.subBusinessId
                      const dimmed = selectedSubBusinessId !== null && !active
                      const bg = colorBySubId.get(seg.subBusinessId) ?? 'var(--cbp-seg-0)'
                      return (
                        <button
                          key={seg.subBusinessId}
                          type="button"
                          className={[
                            'cbp-share-segment',
                            active ? 'cbp-share-segment--active' : '',
                            dimmed ? 'cbp-share-segment--dimmed' : '',
                            seg.isVirtual ? 'cbp-share-segment--virtual' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          style={{
                            width: `${Math.max(seg.sharePercent, 0.5)}%`,
                            backgroundColor: bg,
                          }}
                          title={`${seg.name}：${formatMoney(seg.amount, { currency: bar.currency, scale: 2 })}（${formatPercent(seg.sharePercent, { scale: 1, input: 'percent' })}）`}
                          aria-label={`筛选子业务 ${seg.name}`}
                          aria-pressed={active}
                          onClick={() => onToggleSubBusiness(seg.subBusinessId)}
                        />
                      )
                    })}
                  </div>
                </div>
              ))
            ) : (
              <div className="cbp-share-bar-row">
                <div className="cbp-share-bar-row__head">
                  <div className="cbp-share-bar-row__label">
                    <span>销售合同额（含税）</span>
                    <span className="cbp-share-bar-row__total">{MISSING_VALUE}</span>
                  </div>
                </div>
                <div className="cbp-share-track" />
              </div>
            )}
            {shareSummary.amountMissingCount > 0 ? (
              <div className="cbp-share-bar-row__note">
                未覆盖 {shareSummary.amountMissingCount} 份销售合同（缺单价、税基或币种，不静默折算或补零）
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Sub-business Legend Rows with Quick Drilldown Pills */}
      {subBusinesses.length > 0 ? (
        <>
          <div className="cbp-sub-toolbar">
            <div className="cbp-sub-toolbar__left">
              <span>子业务构成（{subBusinesses.length}）</span>
              {selectedSubBusinessId ? (
                <TextAction onClick={() => onToggleSubBusiness(selectedSubBusinessId)}>
                  显示全部子业务
                </TextAction>
              ) : null}
            </div>
            {subBusinesses.length > MAX_DEFAULT_VISIBLE_SUBS ? (
              <SearchField
                value={subSearch}
                onValueChange={setSubSearch}
                clearable
                size="compact"
                placeholder="筛选子业务..."
                ariaLabel="筛选子业务"
              />
            ) : null}
          </div>

          <div className="cbp-sub-list" role="list" aria-label="子业务列表">
            {visibleSubs.map((sub) => {
              const active = selectedSubBusinessId === sub.id
              const color = colorBySubId.get(sub.id) ?? 'var(--cbp-seg-0)'
              const isDropTarget = dragOverSubId === sub.id

              return (
                <div
                  key={sub.id}
                  role="listitem"
                  data-testid={`cbp-sub-row-${sub.id}`}
                  data-drop-target={isDropTarget ? 'true' : undefined}
                  className={[
                    'cbp-sub-row',
                    active ? 'cbp-sub-row--active' : '',
                    isDropTarget ? 'cbp-sub-row--drop-target' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onDragOver={(e) => handleDragOver(e, sub)}
                  onDragLeave={() => handleDragLeave(sub.id)}
                  onDrop={(e) => handleDrop(e, sub)}
                >
                  <button
                    type="button"
                    className="cbp-sub-row__main"
                    aria-pressed={active}
                    onClick={() => onToggleSubBusiness(sub.id)}
                  >
                    <span className="cbp-sub-dot" style={{ backgroundColor: color }} aria-hidden="true" />
                    <span className="cbp-sub-row__info">
                      <span className="cbp-sub-row__name-line">
                        <span className="cbp-sub-row__name">{sub.name}</span>
                        {sub.isVirtual ? <span className="cbp-micro-tag">未归组</span> : null}
                        {sub.status === 'closed' ? <span className="cbp-micro-tag">已归档</span> : null}
                        {sub.isSlicedAcrossCustomers ? (
                          <span className="cbp-micro-tag cbp-micro-tag--warning">本客户切片</span>
                        ) : null}
                      </span>
                      <span className="cbp-sub-row__meta">
                        {sub.code ? <span>{sub.code}</span> : null}
                        {sub.tradeType ? <span>{sub.tradeType}</span> : null}
                        {sub.ownerDisplayName ? <span>{sub.ownerDisplayName}</span> : null}
                        <span>
                          销 {sub.saleContractCount} · 采 {sub.purchaseContractCount}
                        </span>
                      </span>
                    </span>
                  </button>

                  <div className="cbp-sub-row__metrics">
                    {metric === 'sale_tonnage' ? (
                      <>
                        <span className="cbp-sub-row__value">
                          {sub.saleTon !== null
                            ? formatQuantity(sub.saleTon, { scale: 3, trimZeros: true, unit: '吨' })
                            : MISSING_VALUE}
                        </span>
                        <span className="cbp-sub-row__pct">
                          {sub.saleTonSharePercent !== null
                            ? formatPercent(sub.saleTonSharePercent, { scale: 1, input: 'percent' })
                            : MISSING_VALUE}
                        </span>
                      </>
                    ) : sub.saleAmountsByCurrency.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                        {sub.saleAmountsByCurrency.map((amt) => (
                          <div key={amt.currency} style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                            <span className="cbp-sub-row__value">
                              {formatMoney(amt.amount, { currency: amt.currency, scale: 2 })}
                            </span>
                            <span className="cbp-sub-row__pct">
                              {amt.sharePercent !== null
                                ? formatPercent(amt.sharePercent, { scale: 1, input: 'percent' })
                                : MISSING_VALUE}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <>
                        <span className="cbp-sub-row__value">{MISSING_VALUE}</span>
                        <span className="cbp-sub-row__pct">{MISSING_VALUE}</span>
                      </>
                    )}
                  </div>

                  <div className="cbp-sub-row__actions">
                    {!sub.isVirtual ? (
                      <>
                        <button
                          type="button"
                          className="cbp-pill-btn"
                          data-testid={`cbp-sub-orders-${sub.id}`}
                          onClick={() => onOpenOrders(sub)}
                          title="查看该子业务全部履约订单"
                        >
                          <Truck size={13} aria-hidden="true" />
                          <span>履约订单 {sub.orderCount}</span>
                        </button>
                        <button
                          type="button"
                          className={[
                            'cbp-pill-btn',
                            sub.dealOnlyCostCount > 0 ? 'cbp-pill-btn--has-bundle' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-testid={`cbp-sub-costs-${sub.id}`}
                          onClick={() => onOpenCosts(sub)}
                          title={
                            sub.dealOnlyCostCount > 0
                              ? `查看该子业务全部费用（含 ${sub.dealOnlyCostCount} 笔归组统包费）`
                              : '查看该子业务全部费用'
                          }
                        >
                          <ReceiptText size={13} aria-hidden="true" />
                          <span>全部费用 {sub.costCount}</span>
                        </button>
                        {onOpenLineage ? (
                          <button
                            type="button"
                            className="cbp-pill-btn"
                            data-testid={`cbp-sub-lineage-${sub.id}`}
                            onClick={() => onOpenLineage(sub)}
                            title="展开该子业务的上下游采销拆分与客户归属链路"
                          >
                            <GitBranch size={13} aria-hidden="true" />
                            <span>上下游链路</span>
                          </button>
                        ) : null}
                        {onOpenSubMenu ? (
                          <IconButton
                            icon={<MoreHorizontal size={15} />}
                            label={`管理子业务 ${sub.name}`}
                            onClick={(e) => onOpenSubMenu(sub, e.currentTarget)}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>

          {hiddenCount > 0 ? (
            <div>
              <TextAction onClick={() => setExpandedAll(true)}>
                展开其余 {hiddenCount} 个子业务
              </TextAction>
            </div>
          ) : expandedAll && filteredSubs.length > MAX_DEFAULT_VISIBLE_SUBS ? (
            <div>
              <TextAction onClick={() => setExpandedAll(false)}>
                收起列表
              </TextAction>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
