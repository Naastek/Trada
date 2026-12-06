import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowLeft, ExternalLink, GitFork, List } from "lucide-react"
import { Button, SegmentedControl, TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { PageActions, RowActions, Stack } from "@trada/ui/layout"
import { EmptyState } from "@trada/ui/states"
import { Page, Panel } from "@trada/ui/surfaces"
import { DataTable, TableFilterOptions, TableToolbar, type DataTableColumn } from "@trada/ui/table"
import { DocumentTabsBar, type WorkspaceTab } from "@trada/ui/workspaceTabs"
import {
  type Bootstrap,
  type TradeDeal,
} from "../api"
import { BusinessDealDocuments } from "../BusinessDealRecords"
import { Metric, Status } from "../components/WorkspacePrimitives"
import { pactaGroupUrl, pactaOtherCostsUrl } from "../pactaLinks"
import { type Selection } from "../workflowTypes"
import {
  OTHER_COST_TYPE_LABELS,
  dealProjectName,
  formatAmount,
  formatBusinessDate,
  formatPercent,
  labelOfOwner,
  labelOfParty,
  readBusinessMapLocation,
  replaceBusinessMapLocation,
  type BusinessLedgerView,
  type BusinessMapTab,
  type ContractViewMode,
  type GlobalLedgerTab,
  type View,
} from "../workspaceModel"
import { ContractsView } from "./ContractsView"
import { DealTreeWorkspace } from "./DealTreeWorkspace"
import { TradeLineageCanvas } from "../components/lineage/TradeLineageCanvas"

type ProjectDetailTab = "overview" | "contracts" | "costs" | "lineage"

interface OpenDealTab {
  dealId: string
  detailTab: ProjectDetailTab
}

function toDetailTab(tab: BusinessMapTab): ProjectDetailTab {
  if (tab === "contracts") return "contracts"
  if (tab === "documents" || tab === "orders") return "costs"
  return "overview"
}

export function DealsView({
  boot,
  contractViewMode,
  onContractViewModeChange,
  onNavigate,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpenFolioContract,
  onOpen,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap
  ledgerView: BusinessLedgerView
  contractViewMode: ContractViewMode
  onLedgerViewChange: (view: BusinessLedgerView) => void
  onContractViewModeChange: (view: ContractViewMode) => void
  onNavigate: (view: View) => void
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void
  onBusinessMapDealSelectedChange: (selected: boolean) => void
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  const initialLocation = useMemo(() => readBusinessMapLocation(), [])
  const [openTabs, setOpenTabs] = useState<OpenDealTab[]>(() =>
    initialLocation.dealId
      ? [{ dealId: initialLocation.dealId, detailTab: toDetailTab(initialLocation.tab) }]
      : [],
  )
  const [activeTab, setActiveTab] = useState<string>(() => initialLocation.dealId || "list")
  const [layout, setLayout] = useState<"list" | "tree">(initialLocation.layout ?? "list")
  const [highlightDealId, setHighlightDealId] = useState<string>(initialLocation.highlightDealId ?? "")
  const [highlightContractId, setHighlightContractId] = useState<string>(initialLocation.highlightContractId ?? "")
  const [fromView, setFromView] = useState<string>(initialLocation.fromView ?? "")
  const [query, setQuery] = useState("")
  const [groupFilter, setGroupFilter] = useState<string>(initialLocation.customerGroupId && initialLocation.customerGroupId !== "__unclassified__" ? initialLocation.customerGroupId : "all")
  const [tradeTypeFilter, setTradeTypeFilter] = useState<string>("all")
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "closed">("active")
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  const dealsById = useMemo(() => {
    const map = new Map<string, TradeDeal>()
    for (const deal of boot.deals) map.set(deal.id, deal)
    return map
  }, [boot.deals])

  const validOpenTabs = useMemo(
    () => openTabs.filter((tab) => dealsById.has(tab.dealId)),
    [openTabs, dealsById],
  )

  const effectiveActiveTab = useMemo(() => {
    if (activeTab === "list") return "list"
    return validOpenTabs.some((tab) => tab.dealId === activeTab) ? activeTab : "list"
  }, [activeTab, validOpenTabs])

  const highlightedDeal = useMemo(
    () => (highlightDealId ? dealsById.get(highlightDealId) ?? null : null),
    [dealsById, highlightDealId],
  )

  // Always keep outer Page shell consistent so DocumentTabsBar never jumps between overview and detail tabs.
  useEffect(() => {
    onBusinessMapDealSelectedChange(false)
  }, [onBusinessMapDealSelectedChange])

  const switchLayout = (nextLayout: "list" | "tree") => {
    setLayout(nextLayout)
    replaceBusinessMapLocation({
      dealId: "",
      layout: nextLayout,
      highlightDealId,
      highlightContractId,
      fromView,
    })
  }

  const clearHighlight = () => {
    setHighlightDealId("")
    setHighlightContractId("")
    setFromView("")
    replaceBusinessMapLocation({ highlightDealId: "", highlightContractId: "", fromView: "" })
  }

  const openProject = (deal: TradeDeal, tab: ProjectDetailTab = "overview") => {
    setOpenTabs((prev) => {
      const existing = prev.find((item) => item.dealId === deal.id)
      if (existing) {
        return existing.detailTab === tab
          ? prev
          : prev.map((item) => (item.dealId === deal.id ? { ...item, detailTab: tab } : item))
      }
      return [...prev, { dealId: deal.id, detailTab: tab }]
    })
    setActiveTab(deal.id)
    replaceBusinessMapLocation({
      customerGroupId: deal.customerGroupId ?? "",
      businessPortfolioId: "",
      dealId: deal.id,
      tab: tab === "costs" ? "documents" : tab === "lineage" ? "overview" : tab,
      layout,
      highlightDealId: "",
      highlightContractId: "",
      fromView,
    })
  }

  const selectTab = (nextTabId: string) => {
    setActiveTab(nextTabId)
    if (nextTabId === "list") {
      replaceBusinessMapLocation({
        customerGroupId: "",
        businessPortfolioId: "",
        dealId: "",
        tab: "overview",
        layout,
      })
      return
    }
    const deal = dealsById.get(nextTabId)
    const tabEntry = validOpenTabs.find((item) => item.dealId === nextTabId)
    if (deal) {
      const subTab = tabEntry?.detailTab ?? "overview"
      replaceBusinessMapLocation({
        customerGroupId: deal.customerGroupId ?? "",
        businessPortfolioId: "",
        dealId: deal.id,
        tab: subTab === "costs" ? "documents" : subTab === "lineage" ? "overview" : subTab,
        layout,
      })
    }
  }

  const closeDealTab = (dealId: string) => {
    const idx = validOpenTabs.findIndex((item) => item.dealId === dealId)
    const remaining = validOpenTabs.filter((item) => item.dealId !== dealId)
    setOpenTabs((prev) => prev.filter((item) => item.dealId !== dealId))
    if (effectiveActiveTab === dealId) {
      if (remaining.length > 0) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
        setActiveTab(fallback.dealId)
        const fallbackDeal = dealsById.get(fallback.dealId)
        if (fallbackDeal) {
          replaceBusinessMapLocation({
            customerGroupId: fallbackDeal.customerGroupId ?? "",
            businessPortfolioId: "",
            dealId: fallbackDeal.id,
            tab: fallback.detailTab === "costs" ? "documents" : fallback.detailTab === "lineage" ? "overview" : fallback.detailTab,
            layout,
          })
        }
      } else {
        setActiveTab("list")
        replaceBusinessMapLocation({
          customerGroupId: "",
          businessPortfolioId: "",
          dealId: "",
          tab: "overview",
          layout,
          highlightDealId: "",
          highlightContractId: "",
          fromView: "",
        })
      }
    }
  }

  const setDealDetailTab = (deal: TradeDeal, nextDetailTab: ProjectDetailTab) => {
    setOpenTabs((prev) =>
      prev.map((item) => (item.dealId === deal.id ? { ...item, detailTab: nextDetailTab } : item)),
    )
    replaceBusinessMapLocation({
      customerGroupId: deal.customerGroupId ?? "",
      businessPortfolioId: "",
      dealId: deal.id,
      tab: nextDetailTab === "costs" ? "documents" : nextDetailTab === "lineage" ? "overview" : nextDetailTab,
      layout,
    })
  }

  const backToList = () => {
    selectTab("list")
  }

  const portfolioByDeal = useMemo(() => {
    const map = new Map<string, Bootstrap["reporting"]["portfolio"]>()
    for (const row of boot.reporting.portfolio ?? []) {
      map.set(row.dealId, [...(map.get(row.dealId) ?? []), row])
    }
    return map
  }, [boot.reporting.portfolio])

  const contractAnalysisByDeal = useMemo(() => {
    const map = new Map<string, NonNullable<Bootstrap["reporting"]["contractAnalysis"]>["byDeal"]>()
    for (const row of boot.reporting.contractAnalysis?.byDeal ?? []) {
      map.set(row.dealId, [...(map.get(row.dealId) ?? []), row])
    }
    return map
  }, [boot.reporting.contractAnalysis?.byDeal])

  const customerGroupOptions = useMemo(() => [
    { value: "all", label: "全部往来集团" },
    ...boot.customerGroups.map((group) => ({ value: group.id, label: group.name })),
  ], [boot.customerGroups])

  const tradeTypeOptions = useMemo(() => {
    const types = [...new Set(boot.deals.map((deal) => deal.tradeType?.trim()).filter((value): value is string => Boolean(value)))]
      .sort((left, right) => left.localeCompare(right, "zh-CN"))
    return [
      ...types.map((value) => ({ value, label: value })),
      ...(boot.deals.some((deal) => !deal.tradeType?.trim()) ? [{ value: "__unclassified__", label: "未分类" }] : []),
    ]
  }, [boot.deals])

  const filteredDeals = useMemo(() => {
    return boot.deals.filter((deal) => {
      if (statusFilter === "active" && deal.status !== "active") return false
      if (statusFilter === "closed" && deal.status !== "closed") return false
      if (groupFilter !== "all" && deal.customerGroupId !== groupFilter) return false
      if (tradeTypeFilter !== "all") {
        if (tradeTypeFilter === "__unclassified__" ? Boolean(deal.tradeType?.trim()) : deal.tradeType?.trim() !== tradeTypeFilter) return false
      }
      if (!deferredQuery) return true
      const dealContracts = boot.legalContracts.filter((contract) => contract.dealId === deal.id)
      const haystack = [
        dealProjectName(deal),
        deal.code,
        deal.tradeType ?? "",
        deal.customerGroupName ?? deal.customerName ?? "",
        deal.productName ?? "",
        labelOfOwner(boot, deal.ownerAuthUserId),
        ...dealContracts.flatMap((contract) => [
          contract.title ?? "",
          contract.contractNumber,
          contract.folioCode ?? "",
          labelOfParty(boot.parties, contract.partyId),
        ]),
      ].join(" ").toLowerCase()
      return haystack.includes(deferredQuery)
    })
  }, [boot, deferredQuery, groupFilter, statusFilter, tradeTypeFilter])

  const activeCount = boot.deals.filter((deal) => deal.status === "active").length
  const closedCount = boot.deals.filter((deal) => deal.status === "closed").length
  const ungroupedContractCount = boot.legalContracts.filter((c) => !c.dealId && c.status !== "archived" && c.status !== "terminated").length

  const tabOptions: WorkspaceTab<string>[] = [
    { value: "list", label: "合同归组", pinned: true },
    ...validOpenTabs.map<WorkspaceTab<string>>((tab) => {
      const deal = dealsById.get(tab.dealId)!
      return {
        value: tab.dealId,
        label: dealProjectName(deal) || deal.code,
        closable: true,
      }
    }),
  ]

  const renderDealDetail = (deal: TradeDeal, detailTab: ProjectDetailTab) => {
    const dealContracts = boot.legalContracts.filter((contract) => contract.dealId === deal.id)
    const dealContractIds = new Set(dealContracts.map((contract) => contract.id))
    const dealExecutionIds = new Set(boot.executions.filter((e) => e.dealId === deal.id).map((e) => e.id))
    const purchaseContracts = dealContracts.filter((contract) => contract.direction === "purchase")
    const saleContracts = dealContracts.filter((contract) => contract.direction === "sale")
    const dealCosts = boot.otherCosts.filter((cost) =>
      cost.dealId === deal.id ||
      (cost.contractId ? dealContractIds.has(cost.contractId) : false) ||
      (cost.contractIds ?? []).some((cid) => dealContractIds.has(cid)) ||
      (cost.orderAllocations ?? []).some((a) => Boolean(a.legacyExecutionId && dealExecutionIds.has(a.legacyExecutionId))),
    )
    const missingPayDateCosts = dealCosts.filter((cost) => (!cost.borneBy || cost.borneBy === "company") && !cost.expectedPaymentDate)
    const portfolioRows = portfolioByDeal.get(deal.id) ?? []
    const foreignCostMap = new Map<string, { currency: import("../api").Currency; amount: string; count: number }>()
    for (const pr of portfolioRows) {
      for (const fc of pr.foreignCurrencyCosts ?? []) {
        if (!foreignCostMap.has(fc.currency)) foreignCostMap.set(fc.currency, fc)
      }
    }
    const analyses = contractAnalysisByDeal.get(deal.id) ?? []
    const primaryAnalysis = analyses[0] ?? null

    return (
      <Stack>
        <Panel
          title={`${deal.customerGroupName ?? "未归类集团"} · ${dealProjectName(deal)}`}
          titleHint={`归组编号 ${deal.code}${deal.tradeType ? ` · 贸易类型 ${deal.tradeType}` : ""} · 负责人 ${labelOfOwner(boot, deal.ownerAuthUserId)}`}
        >
          <SegmentedControl
            ariaLabel="业务项目详情标签"
            options={[
              { value: "overview", label: "概览与测算" },
              { value: "contracts", label: `采销合同（${dealContracts.length}）` },
              { value: "costs", label: `费用与附件（${dealCosts.length}）` },
              { value: "lineage", label: "业财链路" },
            ]}
            value={detailTab}
            onChange={(next) => setDealDetailTab(deal, next)}
          />
        </Panel>

        <div
          aria-label={
            detailTab === "overview"
              ? "概览与测算"
              : detailTab === "contracts"
                ? `采销合同（${dealContracts.length}）`
                : detailTab === "lineage"
                  ? "业财链路"
                  : `费用与附件（${dealCosts.length}）`
          }
          role="tabpanel"
        >
        {detailTab === "overview" ? (
          <Stack>
            <Panel title="归组经营测算">
              <div className="richer-metrics">
                <Metric label="采购 / 销售合同" value={`${purchaseContracts.length} 采 / ${saleContracts.length} 销`} note={`共 ${dealContracts.length} 份合同`} />
                <Metric label="预计合同销售额" value={primaryAnalysis ? formatAmount(primaryAnalysis.revenueAmount, primaryAnalysis.currency) : "—"} note={primaryAnalysis ? primaryAnalysis.currency : "待补销售合同条款"} />
                <Metric label="预计采购成本" value={primaryAnalysis ? formatAmount(primaryAnalysis.purchaseCostAmount, primaryAnalysis.currency) : "—"} note={primaryAnalysis?.otherCostAmount && primaryAnalysis.otherCostAmount !== "0.00" ? `其他费用 ${formatAmount(primaryAnalysis.otherCostAmount, primaryAnalysis.currency)}` : "含运费/仓储/样品等"} />
                <Metric
                  label="整体预计毛利"
                  value={primaryAnalysis?.contributionMarginAmount != null ? formatAmount(primaryAnalysis.contributionMarginAmount, primaryAnalysis.currency) : "待配齐采销"}
                  tone={primaryAnalysis?.contributionMarginAmount?.startsWith("-") ? "critical" : "positive"}
                  note={primaryAnalysis?.marginRate ? `整体毛利率 ${formatPercent(primaryAnalysis.marginRate)}` : "补齐采销报价后自动测算"}
                />
                <Metric
                  label="所需资金（最大占用）"
                  value={primaryAnalysis?.peakCashOccupationAmount != null ? formatAmount(primaryAnalysis.peakCashOccupationAmount, primaryAnalysis.currency) : "待补日期/账期"}
                  note={primaryAnalysis?.peakDate ? `预计峰值日 ${formatBusinessDate(primaryAnalysis.peakDate)}` : "按采销与费用日期轧差"}
                />
                <Metric label="挂接其他费用" value={`${dealCosts.length} 项`} note="含订单分摊及合同/归组直挂费用" />
              </div>
              {analyses.length > 1 ? (
                <div className="richer-coverage-note" role="status" style={{ marginTop: 12 }}>
                  <Status tone="neutral">多币种并列</Status>
                  <span>
                    {analyses.map((a) => `${a.currency} 预计毛利 ${a.contributionMarginAmount != null ? formatAmount(a.contributionMarginAmount, a.currency) : "待配齐"}`).join(" · ")}
                  </span>
                </div>
              ) : null}
              {foreignCostMap.size > 0 ? (
                <div className="richer-coverage-note" role="status" style={{ marginTop: 12 }}>
                  <Status tone="warning">异币种业务费用（不跨币种混减）</Status>
                  <span>
                    {[...foreignCostMap.values()].map((fc) => `${formatAmount(fc.amount, fc.currency)}（${fc.count} 笔）`).join(" · ")}
                  </span>
                </div>
              ) : null}
              {missingPayDateCosts.length > 0 ? (
                <div className="richer-coverage-note richer-coverage-note--warning" role="status" style={{ marginTop: 12 }}>
                  <Status tone="warning">资金缺口提示</Status>
                  <span>
                    {missingPayDateCosts.length} 笔我方承担业务费用缺少预计付款日（{missingPayDateCosts.slice(0, 3).map((c) => c.code ?? c.label).join("、")}），未纳入现金占用峰值测算。
                  </span>
                </div>
              ) : null}
              {primaryAnalysis?.warnings?.length ? (
                <div className="richer-coverage-note richer-coverage-note--warning" role="status" style={{ marginTop: 12 }}>
                  <Status tone="warning">待补齐提示</Status>
                  <span>{primaryAnalysis.warnings.join("；")}</span>
                </div>
              ) : null}
            </Panel>
          </Stack>
        ) : null}

        {detailTab === "contracts" ? (
          <ContractsView
            boot={boot}
            deal={deal}
            viewMode={contractViewMode}
            onViewModeChange={onContractViewModeChange}
            onNavigate={onNavigate}
            onNavigateToBusinessDeal={(targetDeal, tab) => openProject(targetDeal, toDetailTab(tab))}
            onNavigateToGlobalLedger={() => onNavigateToGlobalLedger("contracts")}
            onOpenFolioContract={onOpenFolioContract}
            onOpen={onOpen}
            onReload={onReload}
          />
        ) : null}

        {detailTab === "costs" ? (
          <Stack>
            <Panel
              title={`归组及合同挂接费用（${dealCosts.length}）`}
              actions={
                <a
                  className="button button--secondary"
                  href={pactaOtherCostsUrl({ dealId: deal.id })}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={14} aria-hidden="true" /> 去 Pacta 维护杂费
                </a>
              }
            >
              {dealCosts.length ? (
                <DataTable
                  ariaLabel="合同归组费用列表"
                  tableId="richer.deals.detail_costs"
                  viewMode="compact"
                  columns={[
                    {
                      key: "item",
                      title: "费用项目",
                      width: "wide-content",
                      getValue: (cost) => `${cost.code ?? ""} ${cost.label} ${OTHER_COST_TYPE_LABELS[cost.costType]}`,
                      render: (cost) => (
                        <>
                          <strong>{cost.code ? `${cost.code} · ` : ""}{cost.label}</strong>
                          <div className="richer-cell-muted">
                            {OTHER_COST_TYPE_LABELS[cost.costType]}
                            {cost.payeePartyId ? ` · ${labelOfParty(boot.parties, cost.payeePartyId)}` : (!cost.borneBy || cost.borneBy === "company") ? " · 待补收款服务商" : ""}
                            {cost.borneBy && cost.borneBy !== "company" ? ` · ${cost.borneBy === "supplier" ? "供应商承担（不计毛利）" : "客户承担（不计毛利）"}` : ""}
                          </div>
                        </>
                      ),
                    },
                    {
                      key: "source",
                      title: "挂接来源",
                      width: "content",
                      getValue: (cost) => cost.allocationScope === "order_allocated" ? "按订单分摊" : cost.contractId ? (boot.legalContracts.find((c) => c.id === cost.contractId)?.contractNumber ?? "合同") : "归组级费用",
                      render: (cost) => {
                        if (cost.allocationScope === "order_allocated") {
                          return (
                            <>
                              <Status tone="neutral">按订单分摊</Status>
                              <div className="richer-cell-muted">{cost.orderAllocations?.length ?? 0} 笔订单</div>
                            </>
                          )
                        }
                        const attachedContract = cost.contractId ? boot.legalContracts.find((c) => c.id === cost.contractId) : undefined
                        return attachedContract ? (
                          <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: attachedContract })}>
                            合同 {attachedContract.contractNumber}
                          </TextAction>
                        ) : <span className="richer-cell-muted">归组级费用</span>
                      },
                    },
                    {
                      key: "period",
                      title: "周期 / 预计付款日",
                      width: "date",
                      filterType: "date",
                      getValue: (cost) => cost.expectedPaymentDate ?? cost.periodStart,
                      render: (cost) => (
                        <>
                          <div>{formatBusinessDate(cost.periodStart)} 至 {formatBusinessDate(cost.periodEnd)}</div>
                          {cost.expectedPaymentDate ? (
                            <div className="richer-cell-muted">预计付款 {formatBusinessDate(cost.expectedPaymentDate)}</div>
                          ) : (!cost.borneBy || cost.borneBy === "company") ? (
                            <Status tone="warning">缺预计付款日</Status>
                          ) : (
                            <div className="richer-cell-muted">—</div>
                          )}
                        </>
                      ),
                    },
                    { key: "estimated", title: "预估", width: "amount", numeric: true, filterType: "number", getValue: (cost) => cost.estimatedAmount, render: (cost) => formatAmount(cost.estimatedAmount, cost.currency) },
                    { key: "actual", title: "实际", width: "amount", numeric: true, filterType: "number", getValue: (cost) => cost.status === "estimated" ? null : cost.actualAmount, render: (cost) => cost.status === "estimated" ? "—" : formatAmount(cost.actualAmount, cost.currency) },
                    { key: "effective", title: "当前经营口径", width: "amount", numeric: true, filterType: "number", getValue: (cost) => cost.effectiveAmount, render: (cost) => <strong>{formatAmount(cost.effectiveAmount, cost.currency)}</strong> },
                    {
                      key: "status",
                      title: "状态与操作",
                      width: "status",
                      getValue: (cost) => cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵",
                      render: (cost) => (
                        <Status tone={cost.status === "reconciled" ? "positive" : "warning"}>
                          {cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}
                        </Status>
                      ),
                    },
                  ] satisfies DataTableColumn<(typeof dealCosts)[number]>[]}
                  rowKey={(cost) => cost.id}
                  rows={dealCosts}
                  stickyFirstColumn
                  tableClassName="richer-table"
                  viewportClassName="richer-table-scroll"
                />
              ) : (
                <EmptyState
                  title="当前归组暂无其他费用记录"
                  message="可在单份合同详情中挂接运费、仓储费、样品费等，或点击右上角「记一笔归组费用」。"
                />
              )}
            </Panel>
            <BusinessDealDocuments boot={boot} deal={deal} onOpen={onOpen} onReload={onReload} />
          </Stack>
        ) : null}

        {detailTab === "lineage" ? (
          <Panel title="业财全链路透视">
            <TradeLineageCanvas
              anchorType="deal"
              anchorId={deal.id}
              initialTitle={dealProjectName(deal) || deal.code}
            />
          </Panel>
        ) : null}
        </div>
      </Stack>
    )
  }

  const activeDeal = effectiveActiveTab === "list" ? null : dealsById.get(effectiveActiveTab) ?? null
  const topBarActions = activeDeal ? (
    <>
      <PageActions>
        <Button icon={<ArrowLeft size={15} />} onClick={backToList}>返回合同归组</Button>
        {fromView === "globalLedger" ? (
          <Button onClick={() => onNavigateToGlobalLedger("contracts")}>返回合同管理</Button>
        ) : null}
        <a
          className="secondary-button"
          href={pactaGroupUrl(activeDeal.id)}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" /> 去 Pacta 维护归组
        </a>
      </PageActions>
      {actions}
    </>
  ) : actions

  return (
    <>
      <DocumentTabsBar
        label="合同归组标签"
        options={tabOptions}
        value={effectiveActiveTab}
        onChange={selectTab}
        onCloseTab={closeDealTab}
        actions={topBarActions}
      />

      <Page title="业务总览">
        <Stack>
          {notices}

          <div hidden={effectiveActiveTab !== "list"} style={effectiveActiveTab === "list" ? undefined : { display: "none" }}>
        <Stack>
          <Panel title="合同归组总览">
            <div className="richer-metrics">
              <Metric label="进行中合同组" value={`${activeCount} 个`} note={`已归档 ${closedCount} 个`} />
              <Metric label="已归组合同" value={`${boot.legalContracts.filter((c) => Boolean(c.dealId)).length} 份`} note={`共 ${boot.legalContracts.length} 份合同`} />
              <Metric label="待归组合同" value={`${ungroupedContractCount} 份`} tone={ungroupedContractCount > 0 ? "warning" : "positive"} note={ungroupedContractCount > 0 ? "新建归组时可直接勾选入组" : "所有有效合同均已归组"} />
              <Metric label="其他费用条目" value={`${boot.otherCosts.length} 笔`} note="含运费、仓储费、样品费等" />
            </div>
          </Panel>

          {highlightedDeal ? (
            <div className="richer-locate-banner" role="status">
              <div className="richer-locate-banner__text">
                <strong>{fromView === "globalLedger" ? "来自「合同管理」" : "已定位合同归组"}</strong>
            <span>当前定位：「{dealProjectName(highlightedDeal)}」（{highlightedDeal.code}）</span>
          </div>
          <div className="richer-locate-banner__actions">
            <Button variant="primary" onClick={() => openProject(highlightedDeal, "overview")}>进入归组详情</Button>
            {fromView === "globalLedger" ? (
              <Button icon={<ArrowLeft size={14} />} onClick={() => onNavigateToGlobalLedger("contracts")}>返回合同管理</Button>
            ) : null}
            <TextAction onClick={clearHighlight}>清除定位</TextAction>
          </div>
        </div>
      ) : null}

      <Panel
        title={layout === "tree" ? `合同归组树状视图（${filteredDeals.length}）` : `合同归组列表（${filteredDeals.length}）`}
        actions={
          <div className="richer-view-switch" role="group" aria-label="合同归组展示方式">
            <Button
              icon={<List size={15} />}
              variant={layout === "list" ? "primary" : "secondary"}
              aria-pressed={layout === "list"}
              onClick={() => switchLayout("list")}
            >
              列表视图
            </Button>
            <Button
              icon={<GitFork size={15} />}
              variant={layout === "tree" ? "primary" : "secondary"}
              aria-pressed={layout === "tree"}
              onClick={() => switchLayout("tree")}
            >
              树状视图
            </Button>
          </div>
        }
      >
        <TableToolbar
          label="筛选合同归组"
          summary={`${filteredDeals.length} 个合同组`}
          onReset={query || groupFilter !== "all" || tradeTypeFilter !== "all" || statusFilter !== "active" ? () => { setQuery(""); setGroupFilter("all"); setTradeTypeFilter("all"); setStatusFilter("active") } : undefined}
        >
          <SearchField ariaLabel="搜索合同归组" placeholder="搜索归组名称、编号、合同号、合同名称、往来集团或负责人" value={query} onValueChange={setQuery} />
        </TableToolbar>

        {layout === "tree" ? (
          <DealTreeWorkspace
            boot={boot}
            deals={filteredDeals}
            deferredQuery={deferredQuery}
            highlightDealId={highlightDealId}
            highlightContractId={highlightContractId}
            contractAnalysisByDeal={contractAnalysisByDeal}
            onOpenProject={openProject}
            onOpen={onOpen}
            onReload={onReload}
          />
        ) : (
        <DataTable
          ariaLabel="合同归组列表"
          tableId="richer.deals.ledger"
          viewMode="full"
          columns={[
            {
              key: "deal",
              title: "合同归组",
              width: "wide-content",
              pinned: true,
              getValue: (deal) => `${dealProjectName(deal)} ${deal.code}`,
              render: (deal) => (
                <>
                  <TextAction onClick={() => openProject(deal, "overview")}>
                    <strong>{dealProjectName(deal)}</strong>
                  </TextAction>
                  <div className="richer-cell-muted">{deal.code}</div>
                </>
              ),
            },
            {
              key: "tradeType",
              title: "贸易类型",
              width: "status",
              filterActive: tradeTypeFilter !== "all",
              filterControl: (
                <TableFilterOptions
                  allLabel="全部贸易类型"
                  label="贸易类型"
                  options={tradeTypeOptions}
                  sortOptions={false}
                  value={tradeTypeFilter === "all" ? "" : tradeTypeFilter}
                  onChange={(value) => setTradeTypeFilter(value || "all")}
                />
              ),
              render: (deal) => deal.tradeType ? <Status tone="neutral">{deal.tradeType}</Status> : <span className="richer-cell-muted">未分类</span>,
            },
            {
              key: "group",
              title: "往来集团",
              width: "content",
              getValue: (deal) => deal.customerGroupName ?? deal.customerName ?? "未绑定集团",
              filterActive: groupFilter !== "all",
              filterControl: (
                <TableFilterOptions
                  allLabel="全部往来集团"
                  label="往来集团"
                  options={customerGroupOptions.filter((option) => option.value !== "all")}
                  sortOptions={false}
                  value={groupFilter === "all" ? "" : groupFilter}
                  onChange={(value) => setGroupFilter(value || "all")}
                />
              ),
              render: (deal) => deal.customerGroupName ?? deal.customerName ?? "未绑定集团",
            },
            { key: "owner", title: "负责人", width: "identity", getValue: (deal) => labelOfOwner(boot, deal.ownerAuthUserId), render: (deal) => labelOfOwner(boot, deal.ownerAuthUserId) },
            {
              key: "contracts",
              title: "采 / 销合同",
              width: "wide-content",
              getValue: (deal) => boot.legalContracts.filter((c) => c.dealId === deal.id).map((c) => c.title?.trim() || c.contractNumber).join(" "),
              render: (deal) => {
                const contracts = boot.legalContracts.filter((c) => c.dealId === deal.id)
                const purchaseCount = contracts.filter((c) => c.direction === "purchase").length
                const saleCount = contracts.filter((c) => c.direction === "sale").length
                return (
                  <>
                    <TextAction onClick={() => openProject(deal, "contracts")}>
                      采 {purchaseCount} / 销 {saleCount}
                    </TextAction>
                    {contracts.length > 0 ? (
                      <div className="richer-deal-list-contracts">
                        {contracts.slice(0, 3).map((contract) => (
                          <button
                            key={contract.id}
                            type="button"
                            className="richer-deal-contract-chip"
                            onClick={() => onOpen({ kind: "contractDetails", contract })}
                          >
                            {contract.title?.trim() || contract.contractNumber}
                          </button>
                        ))}
                        {contracts.length > 3 ? <span className="richer-cell-muted">等 {contracts.length} 份</span> : null}
                      </div>
                    ) : null}
                  </>
                )
              },
            },
            {
              key: "margin",
              title: "整体预计毛利",
              width: "amount",
              filterType: "number",
              getValue: (deal) => ((contractAnalysisByDeal.get(deal.id) ?? [])[0] ?? null)?.contributionMarginAmount ?? null,
              render: (deal) => {
                const dealAnalyses = contractAnalysisByDeal.get(deal.id) ?? []
                const portfolioRows = portfolioByDeal.get(deal.id) ?? []
                const foreignCosts = portfolioRows.flatMap((pr) => pr.foreignCurrencyCosts ?? [])
                const primary = dealAnalyses[0] ?? null
                if (!dealAnalyses.length || dealAnalyses.every((a) => a.contributionMarginAmount == null)) {
                  return foreignCosts.length > 0 ? (
                    <div className="richer-cell-muted">
                      异币种费用 {foreignCosts.map((fc) => formatAmount(fc.amount, fc.currency)).join(" / ")}
                    </div>
                  ) : <span className="richer-cell-muted">—</span>
                }
                return (
                  <>
                    {dealAnalyses
                      .filter((a) => a.contributionMarginAmount != null)
                      .map((a) => (
                        <div key={a.currency}>
                          <strong>{formatAmount(a.contributionMarginAmount, a.currency)}</strong>
                        </div>
                      ))}
                    <div className="richer-cell-muted">
                      {primary?.marginRate ? `毛利率 ${formatPercent(primary.marginRate)}` : ""}
                      {foreignCosts.length > 0
                        ? ` · 异币种 ${foreignCosts.map((fc) => formatAmount(fc.amount, fc.currency)).join(" / ")}`
                        : ""}
                    </div>
                  </>
                )
              },
            },
            {
              key: "cash",
              title: "所需资金（峰值）",
              width: "amount",
              filterType: "number",
              getValue: (deal) => ((contractAnalysisByDeal.get(deal.id) ?? [])[0] ?? null)?.peakCashOccupationAmount ?? null,
              render: (deal) => {
                const analysis = (contractAnalysisByDeal.get(deal.id) ?? [])[0] ?? null
                return analysis?.peakCashOccupationAmount != null ? (
                  <>
                    <strong>{formatAmount(analysis.peakCashOccupationAmount, analysis.currency)}</strong>
                    <div className="richer-cell-muted">{analysis.peakDate ? formatBusinessDate(analysis.peakDate) : ""}</div>
                  </>
                ) : <span className="richer-cell-muted">—</span>
              },
            },
            {
              key: "status",
              title: "状态",
              width: "status",
              getValue: (deal) => deal.status === "active" ? "进行中" : "已归档",
              filterActive: statusFilter !== "active",
              filterControl: (
                <TableFilterOptions
                  allLabel="全部状态"
                  label="状态"
                  options={[
                    { value: "active", label: "进行中" },
                    { value: "closed", label: "已归档" },
                  ]}
                  sortOptions={false}
                  value={statusFilter === "all" ? "" : statusFilter}
                  onChange={(value) => setStatusFilter((value || "all") as "all" | "active" | "closed")}
                />
              ),
              render: (deal) => {
                const isActive = deal.status === "active"
                return <Status tone={isActive ? "positive" : "neutral"}>{isActive ? "进行中" : "已归档"}</Status>
              },
            },
            {
              key: "actions",
              title: "操作",
              width: "actions",
              resizable: false,
              render: (deal) => (
                <RowActions>
                  <TextAction onClick={() => openProject(deal, "overview")}>详情</TextAction>
                  <a
                    className="text-action"
                    href={pactaGroupUrl(deal.id)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    去 Pacta 维护
                  </a>
                </RowActions>
              ),
            },
          ] satisfies DataTableColumn<TradeDeal>[]}
          emptyMessage={query || groupFilter !== "all" || tradeTypeFilter !== "all" ? "调整筛选条件后再试。" : "点击右上角「新建合同归组」，勾选相关采销合同即可完成归组。"}
          emptyTitle={query || groupFilter !== "all" || tradeTypeFilter !== "all" ? "没有匹配的合同归组" : "暂无合同归组"}
          rowKey={(deal) => deal.id}
          rows={filteredDeals}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
        )}
      </Panel>
        </Stack>
      </div>

      {validOpenTabs.map((tab) => {
        const deal = dealsById.get(tab.dealId)!
        const isCurrent = effectiveActiveTab === tab.dealId
        return (
          <div key={tab.dealId} hidden={!isCurrent} style={isCurrent ? undefined : { display: "none" }}>
            {renderDealDetail(deal, tab.detailTab)}
          </div>
        )
      })}
        </Stack>
      </Page>
    </>
  )
}
