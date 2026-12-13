import { Fragment, useCallback, useDeferredValue, useEffect, useState } from "react"
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react"
import { Button, SegmentedControl } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { EmptyState, ErrorState, LoadingState, MicroStatus } from "@trada/ui/states"
import { Panel } from "@trada/ui/surfaces"
import { TableToolbar } from "@trada/ui/table"
import {
  richerApi,
  type Currency,
  type RicherAllocationMatrixChildRow,
  type RicherAllocationMatrixResult,
  type RicherAllocationMatrixRow,
} from "../api"
import { Metric } from "../components/WorkspacePrimitives"
import { errorMessage, formatAmount } from "../workspaceModel"

function fmtQty(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return "未设上限"
  return `${value.toLocaleString("zh-CN", { maximumFractionDigits: 3 })} ${unit}`
}

function fmtPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—"
  return `${(ratio * 100).toFixed(1)}%`
}

function fmtMoneyVal(amount: number | null, currency: Currency | null): string {
  if (amount === null || !Number.isFinite(amount)) return "—"
  return formatAmount(amount.toFixed(2), currency)
}

function renderMarginCell(item: Pick<
  RicherAllocationMatrixRow | RicherAllocationMatrixChildRow,
  "estimatedMarginAmount" | "estimatedMarginRate" | "currency" | "marginStatus" | "marginStatusNote"
>) {
  if (item.marginStatus === "ok" && item.estimatedMarginAmount !== null) {
    const tone = item.estimatedMarginAmount < 0 ? "danger" : item.estimatedMarginRate != null && item.estimatedMarginRate < 3 ? "warning" : "ok"
    return (
      <div style={{ display: "grid", gap: 2, justifyItems: "end", fontVariantNumeric: "tabular-nums" }}>
        <strong>{fmtMoneyVal(item.estimatedMarginAmount, item.currency)}</strong>
        <MicroStatus tone={tone} indicator="none">
          {item.estimatedMarginRate !== null ? `毛利率 ${item.estimatedMarginRate.toFixed(2)}%` : "—"}
        </MicroStatus>
      </div>
    )
  }
  const tone =
    item.marginStatus === "fx_rate_required" || item.marginStatus === "missing_mwac_evidence"
      ? "warning"
      : "neutral"
  return (
    <MicroStatus tone={tone} indicator="none">
      {item.marginStatusNote || (item.marginStatus === "pending_price_or_tax" ? "待补齐单价/税率" : "未配货")}
    </MicroStatus>
  )
}

export function AllocationMatrixView() {
  const [perspective, setPerspective] = useState<"purchase" | "sales">("purchase")
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query.trim())
  const [data, setData] = useState<RicherAllocationMatrixResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())

  const loadMatrix = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const result = await richerApi.getAllocationMatrix({
        perspective,
        query: deferredQuery || undefined,
      })
      setData(result)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [perspective, deferredQuery])

  useEffect(() => {
    void loadMatrix()
  }, [loadMatrix])

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const summary = data?.summary ?? null
  const rows = data?.rows ?? []

  return (
    <Stack>
      <Panel title="多对多配货与预计毛利总览">
        <div className="richer-metrics">
          {summary && summary.byCurrency.length > 0 ? (
            summary.byCurrency.map((cur) => (
              <Metric
                key={cur.currency}
                label={`预计毛利（${cur.currency}）`}
                value={formatAmount(cur.estimatedMarginAmount.toFixed(2), cur.currency)}
                tone={cur.estimatedMarginAmount < 0 ? "critical" : "positive"}
                note={`收入 ${formatAmount(cur.estimatedRevenueAmount.toFixed(2), cur.currency)} · 毛利率 ${cur.estimatedMarginRate != null ? `${cur.estimatedMarginRate.toFixed(2)}%` : "—"}`}
              />
            ))
          ) : (
            <Metric
              label="预计毛利（仅计已匹配量）"
              value="—"
              note={
                summary
                  ? `待补价 ${summary.pendingMarginRowCount} 项 · 跨币种待锁汇 ${summary.fxBlockedRowCount} 项`
                  : "加载中…"
              }
            />
          )}
          <Metric
            label="采购已用 / 销售已分配"
            value={summary ? `${summary.totalPurchaseUsedQty.toLocaleString("zh-CN")} / ${summary.totalSalesAllocatedQty.toLocaleString("zh-CN")}` : "—"}
            note={summary ? `覆盖 ${summary.contractProductRowCount} 条合同产品线` : undefined}
          />
          <Metric
            label="未分配余额汇总"
            value={summary ? summary.totalUnallocatedBalanceQty.toLocaleString("zh-CN") : "—"}
            tone={summary && summary.overAllocatedRowCount > 0 ? "critical" : undefined}
            note={
              summary
                ? summary.overAllocatedRowCount > 0
                  ? `存在 ${summary.overAllocatedRowCount} 项超额分配预警`
                  : `另有 ${summary.openEndedRowCount} 项开放式不限量`
                : undefined
            }
          />
          <Metric
            label="港口大仓实时可用库存（去重）"
            value={
              summary?.deduplicatedAvailableStockTon != null
                ? `${summary.deduplicatedAvailableStockTon.toLocaleString("zh-CN")} 吨`
                : "库存待确认"
            }
            tone={summary && (summary.stockMissingBaselinePairs > 0 || summary.stockStaleBaselinePairs > 0) ? "warning" : undefined}
            note={
              summary
                ? `按仓×品去重 ${summary.deduplicatedWarehouseProductPairs} 组${
                    summary.stockMissingBaselinePairs + summary.stockStaleBaselinePairs > 0
                      ? `（${summary.stockMissingBaselinePairs + summary.stockStaleBaselinePairs} 组缺基线或过期）`
                      : ""
                  }`
                : undefined
            }
          />
        </div>
      </Panel>

      <Panel
        title="采销多对多分配明细"
        actions={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <SegmentedControl
              ariaLabel="分配看板视角"
              value={perspective}
              onChange={(val) => {
                setExpandedKeys(new Set())
                setPerspective(val as "purchase" | "sales")
              }}
              options={[
                { value: "purchase", label: "采购视角（1 采对多销）" },
                { value: "sales", label: "销售视角（1 销对多采/备库）" },
              ]}
            />
            <Button icon={<RefreshCw size={14} />} onClick={() => void loadMatrix()}>
              刷新
            </Button>
          </div>
        }
      >
        <TableToolbar
          label="筛选配货明细"
          summary={`共 ${rows.length} 条合同产品记录`}
          onReset={query ? () => setQuery("") : undefined}
        >
          <SearchField
            ariaLabel="搜索合同或产品"
            placeholder="搜索合同编号、名称、往来主体或产品"
            value={query}
            onValueChange={setQuery}
          />
        </TableToolbar>

        {error ? <ErrorState message={error} action={<Button onClick={() => void loadMatrix()}>重试</Button>} /> : null}
        {loading ? (
          <LoadingState message="正在聚合采销配货、Stoka 实盘与三层预计毛利…" />
        ) : rows.length === 0 ? (
          <EmptyState
            title="暂无符合条件的合同分配记录"
            message="请先在 Folio 维护生效合同，或在 Pacta 建立采销预占与提货履约记录。"
          />
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--color-divider)", textAlign: "left", color: "var(--color-text-secondary)" }}>
                  <th style={{ padding: "8px 6px", width: 28 }} />
                  <th style={{ padding: "8px 8px" }}>合同与主体</th>
                  <th style={{ padding: "8px 8px" }}>产品与规格</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>采购已用</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>销售已分配</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>未分配余额</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>可用库存（Stoka）</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>匹配覆盖率</th>
                  <th style={{ padding: "8px 8px", textAlign: "right" }}>预计毛利（仅已匹配量）</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const expanded = expandedKeys.has(row.rowKey)
                  return (
                    <Fragment key={row.rowKey}>
                      <tr
                        style={{
                          borderBottom: "1px solid var(--color-divider)",
                          cursor: row.children.length > 0 ? "pointer" : "default",
                        }}
                        onClick={() => {
                          if (row.children.length > 0) toggleExpand(row.rowKey)
                        }}
                      >
                        <td style={{ padding: "10px 6px" }}>
                          {row.children.length > 0 ? (
                            expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />
                          ) : null}
                        </td>
                        <td style={{ padding: "10px 8px" }}>
                          <div style={{ display: "grid", gap: 2 }}>
                            <strong>{row.contractCode} · {row.contractTitle || "未命名"}</strong>
                            <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
                              {row.counterpartyName} · 约定 {fmtQty(row.agreedQty, row.unit)}
                              {row.hasUnallocatedAmountItems ? " · 含未分摊特殊单" : ""}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: "10px 8px" }}>
                          <div style={{ display: "grid", gap: 2 }}>
                            <span>{row.productName}</span>
                            {row.productSpec ? (
                              <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>{row.productSpec}</span>
                            ) : null}
                          </div>
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <div>{fmtQty(row.purchaseUsedQty, row.unit)}</div>
                          <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
                            已提 {row.purchasePickedUpQty} / 待提 {row.purchasePendingPickupQty}
                          </div>
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <div>{fmtQty(row.salesAllocatedQty, row.unit)}</div>
                          <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
                            已发 {row.salesDeliveredQty} / 预占 {row.salesReservedPendingQty}
                          </div>
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {row.isOverAllocated ? (
                            <MicroStatus tone="danger" indicator="none">
                              超额 {fmtQty(Math.abs(row.unallocatedBalanceQty ?? 0), row.unit)}
                            </MicroStatus>
                          ) : (
                            fmtQty(row.unallocatedBalanceQty, row.unit)
                          )}
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {row.stockMode === "direct_ship" ? (
                            <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>直发不经大仓</span>
                          ) : row.availableStockQtyTon !== null ? (
                            <div>
                              <strong>{row.availableStockQtyTon} 吨</strong>
                              <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
                                {row.warehouseName || "港口仓"} · {row.stockBalanceDate}
                              </div>
                            </div>
                          ) : (
                            <MicroStatus tone="warning" indicator="none">
                              {row.stockBaselineNote || "库存待确认"}
                            </MicroStatus>
                          )}
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {fmtPct(row.matchedCoverageRatio)}
                        </td>
                        <td style={{ padding: "10px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {renderMarginCell(row)}
                        </td>
                      </tr>

                      {expanded && row.children.length > 0 ? (
                        <tr style={{ background: "var(--color-surface-subtle)" }}>
                          <td colSpan={9} style={{ padding: "8px 16px 12px 36px" }}>
                            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                              <thead>
                                <tr style={{ borderBottom: "1px solid var(--color-divider)", color: "var(--color-text-secondary)", textAlign: "left" }}>
                                  <th style={{ padding: "6px 6px" }}>{perspective === "purchase" ? "对应销售去向 / 敞口" : "对应采购来源 / 备库池 / 缺口"}</th>
                                  <th style={{ padding: "6px 6px" }}>成本来源</th>
                                  <th style={{ padding: "6px 6px", textAlign: "right" }}>已交付 / 待发预占</th>
                                  <th style={{ padding: "6px 6px", textAlign: "right" }}>占比</th>
                                  <th style={{ padding: "6px 6px", textAlign: "right" }}>预计收入</th>
                                  <th style={{ padding: "6px 6px", textAlign: "right" }}>预计采购成本</th>
                                  <th style={{ padding: "6px 6px", textAlign: "right" }}>预计毛利</th>
                                </tr>
                              </thead>
                              <tbody>
                                {row.children.map((child) => (
                                  <tr key={child.rowKey} style={{ borderBottom: "1px solid var(--color-divider)" }}>
                                    <td style={{ padding: "6px 6px" }}>
                                      <strong>
                                        {child.counterpartContractCode
                                          ? `${child.counterpartContractCode} · ${child.counterpartContractTitle || ""}`
                                          : child.counterpartContractTitle || "—"}
                                      </strong>
                                      {child.counterpartTierLabel ? `（${child.counterpartTierLabel}）` : ""}
                                      {child.counterpartPartyName ? (
                                        <span style={{ marginLeft: 6, color: "var(--color-text-secondary)" }}>
                                          {child.counterpartPartyName}
                                        </span>
                                      ) : null}
                                    </td>
                                    <td style={{ padding: "6px 6px" }}>
                                      <MicroStatus
                                        tone={
                                          child.rowType === "unmatched_gap"
                                            ? "warning"
                                            : child.costSourceMode === "warehouse_pool_mwac"
                                              ? "info"
                                              : "neutral"
                                        }
                                        indicator="none"
                                      >
                                        {child.costSourceLabel}
                                      </MicroStatus>
                                    </td>
                                    <td style={{ padding: "6px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                                      {child.deliveredQty} / {child.reservedPendingQty} {child.unit}
                                    </td>
                                    <td style={{ padding: "6px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                                      {child.sharePercent !== null ? `${child.sharePercent}%` : "—"}
                                    </td>
                                    <td style={{ padding: "6px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                                      {fmtMoneyVal(child.estimatedRevenueAmount, child.saleCurrency)}
                                    </td>
                                    <td style={{ padding: "6px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                                      {fmtMoneyVal(child.estimatedPurchaseCostAmount, child.purchaseCurrency)}
                                    </td>
                                    <td style={{ padding: "6px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                                      {renderMarginCell(child)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </Stack>
  )
}
