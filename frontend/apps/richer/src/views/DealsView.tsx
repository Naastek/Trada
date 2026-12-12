import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowLeft, ExternalLink } from "lucide-react"
import { TRADA_API_BASE_PATHS } from "@trada/shared/runtimeTopology"
import { Button, SegmentedControl, TextAction } from "@trada/ui/controls"
import { PageActions, Stack } from "@trada/ui/layout"
import { EmptyState } from "@trada/ui/states"
import { Page, Panel } from "@trada/ui/surfaces"
import { DataTable, type DataTableColumn } from "@trada/ui/table"
import { DocumentTabsBar, type WorkspaceTab } from "@trada/ui/workspaceTabs"
import {
  CustomerBusinessWorkbench,
  createCustomerBusinessApi,
  type CustomerBusinessHostActions,
} from "../../../../integrations/customerBusiness"
import {
  RICHER_SESSION_EXPIRED_EVENT,
  type Bootstrap,
  type TradeDeal,
} from "../api"
import { BusinessDealDocuments } from "../BusinessDealRecords"
import { Metric, Status } from "../components/WorkspacePrimitives"
import { pactaCustomerBusinessUrl, pactaGroupUrl, pactaOtherCostsUrl } from "../pactaLinks"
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
  const panoramaApi = useMemo(
    () =>
      createCustomerBusinessApi({
        apiBasePath: TRADA_API_BASE_PATHS.richer,
        sessionExpiredEventName: RICHER_SESSION_EXPIRED_EVENT,
      }),
    [],
  )
  const [openTabs, setOpenTabs] = useState<OpenDealTab[]>(() =>
    initialLocation.dealId
      ? [{ dealId: initialLocation.dealId, detailTab: toDetailTab(initialLocation.tab) }]
      : [],
  )
  const [activeTab, setActiveTab] = useState<string>(() => initialLocation.dealId || "list")
  const [highlightDealId, setHighlightDealId] = useState<string>(initialLocation.highlightDealId ?? "")
  const [fromView, setFromView] = useState<string>(initialLocation.fromView ?? "")
  const initialCustomerKey = useMemo(() => {
    const params = new URLSearchParams(window.location.search)
    const explicitKey = params.get("customerKey")?.trim()
    if (explicitKey) return explicitKey
    if (initialLocation.customerGroupId && initialLocation.customerGroupId !== "__unclassified__") {
      return `group:${initialLocation.customerGroupId}`
    }
    return null
  }, [initialLocation.customerGroupId])

  const dealsById = useMemo(() => {
    const map = new Map<string, TradeDeal>()
    for (const deal of boot.deals) map.set(deal.id, deal)
    return map
  }, [boot.deals])

  const legalContractsByFolioId = useMemo(() => {
    const map = new Map<string, Bootstrap["legalContracts"][number]>()
    for (const c of boot.legalContracts) {
      if (c.folioContractId) map.set(c.folioContractId, c)
      map.set(c.id, c)
    }
    return map
  }, [boot.legalContracts])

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

  const clearHighlight = () => {
    setHighlightDealId("")
    setFromView("")
    replaceBusinessMapLocation({ highlightDealId: "", highlightContractId: "", fromView: "" })
  }

  const openProject = useCallback((deal: TradeDeal, tab: ProjectDetailTab = "overview") => {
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
      highlightDealId: "",
      highlightContractId: "",
      fromView,
    })
  }, [fromView])

  const selectTab = (nextTabId: string) => {
    setActiveTab(nextTabId)
    if (nextTabId === "list") {
      replaceBusinessMapLocation({
        customerGroupId: "",
        businessPortfolioId: "",
        dealId: "",
        tab: "overview",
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
          })
        }
      } else {
        setActiveTab("list")
        replaceBusinessMapLocation({
          customerGroupId: "",
          businessPortfolioId: "",
          dealId: "",
          tab: "overview",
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

  const richerHostActions = useMemo<CustomerBusinessHostActions>(
    () => ({
      onOpenSubBusinessFinance: (sub) => {
        const deal = dealsById.get(sub.id)
        if (deal) openProject(deal, "overview")
      },
      onOpenContractDetail: (contract) => {
        const lc =
          legalContractsByFolioId.get(contract.folioContractId) ??
          (contract.legalContractId ? legalContractsByFolioId.get(contract.legalContractId) : undefined)
        if (lc) {
          onOpen({ kind: "contractDetails", contract: lc })
          return
        }
        onOpenFolioContract?.({ recordId: contract.folioContractId, code: contract.code })
      },
      onOpenLineage: (anchor) => {
        if (anchor.scopeKind === "deal") {
          const deal = dealsById.get(anchor.scopeId)
          if (deal) openProject(deal, "lineage")
          return
        }
        const lc = legalContractsByFolioId.get(anchor.scopeId)
        if (lc?.dealId) {
          const deal = dealsById.get(lc.dealId)
          if (deal) {
            openProject(deal, "lineage")
            return
          }
        }
        if (lc) {
          onOpen({ kind: "contractDetails", contract: lc })
        }
      },
      onOpenInPacta: (params) => {
        const href = pactaCustomerBusinessUrl(params)
        window.open(href, "_blank", "noopener,noreferrer")
      },
    }),
    [dealsById, legalContractsByFolioId, openProject, onOpen, onOpenFolioContract],
  )

  const tabOptions: WorkspaceTab<string>[] = [
    { value: "list", label: "客户业务", pinned: true },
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
        <Button icon={<ArrowLeft size={15} />} onClick={backToList}>返回客户业务</Button>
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
        label="客户业务标签"
        options={tabOptions}
        value={effectiveActiveTab}
        onChange={selectTab}
        onCloseTab={closeDealTab}
        actions={topBarActions}
      />

      <Page title="客户业务">
        <Stack>
          {notices}

          <div hidden={effectiveActiveTab !== "list"} style={effectiveActiveTab === "list" ? undefined : { display: "none" }}>
            <Stack>
              {highlightedDeal ? (
                <div className="richer-locate-banner" role="status">
                  <div className="richer-locate-banner__text">
                    <strong>{fromView === "globalLedger" ? "来自「合同管理」" : "已定位子业务"}</strong>
                    <span>当前定位：「{dealProjectName(highlightedDeal)}」（{highlightedDeal.code}）</span>
                  </div>
                  <div className="richer-locate-banner__actions">
                    <Button variant="primary" onClick={() => openProject(highlightedDeal, "overview")}>进入归组财务详情</Button>
                    {fromView === "globalLedger" ? (
                      <Button icon={<ArrowLeft size={14} />} onClick={() => onNavigateToGlobalLedger("contracts")}>返回合同管理</Button>
                    ) : null}
                    <TextAction onClick={clearHighlight}>清除定位</TextAction>
                  </div>
                </div>
              ) : null}

              <CustomerBusinessWorkbench
                host="richer"
                api={panoramaApi}
                initialCustomerKey={initialCustomerKey}
                initialSubBusinessId={highlightDealId || null}
                hostActions={richerHostActions}
              />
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
