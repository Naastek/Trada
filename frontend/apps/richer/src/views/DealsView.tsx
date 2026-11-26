import { useDeferredValue, useEffect, useMemo, useState } from "react"
import { Archive, ArrowLeft, GitFork, List, Pencil, Plus, Trash2 } from "lucide-react"
import { Button, TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { EmptyState } from "@trada/ui/states"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { TableEmptyState, TableFilterHeader, TableFilterOptions, TableToolbar, type DataTableColumnSpec } from "@trada/ui/table"
import {
  richerApi,
  type Bootstrap,
  type TradeDeal,
} from "../api"
import { BusinessDealDocuments } from "../BusinessDealRecords"
import { Metric, Status, Table } from "../components/WorkspacePrimitives"
import { useDeleteResolution } from "../deleteContext"
import { notify } from "../toast"
import { type Selection } from "../workflowTypes"
import {
  OTHER_COST_TYPE_LABELS,
  dealProjectName,
  errorMessage,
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

type ProjectDetailTab = "overview" | "contracts" | "costs"

const DEAL_COSTS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "label", width: "wide-content" },
  { key: "source", width: "identity" },
  { key: "period", width: "wide-content" },
  { key: "estimated", width: "amount" },
  { key: "actual", width: "amount" },
  { key: "effective", width: "amount" },
  { key: "status", width: "actions" },
]

const DEAL_LIST_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "deal", width: "wide-content" },
  { key: "tradeType", width: "status", minWidth: "7.5rem" },
  { key: "customerGroup", width: "content", minWidth: "10rem" },
  { key: "owner", width: "status", minWidth: "6.5rem" },
  { key: "contracts", width: "wide-content" },
  { key: "margin", width: "amount", minWidth: "10rem" },
  { key: "cash", width: "amount", minWidth: "10rem" },
  { key: "status", width: "status" },
  { key: "actions", width: "wide-actions" },
]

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
}) {
  const openDelete = useDeleteResolution()
  const { confirm, confirmDialog } = useConfirmDialog()
  const initialLocation = useMemo(() => readBusinessMapLocation(), [])
  const [selectedDealId, setSelectedDealId] = useState<string>(initialLocation.dealId)
  const [detailTab, setDetailTab] = useState<ProjectDetailTab>(() => toDetailTab(initialLocation.tab))
  const [layout, setLayout] = useState<"list" | "tree">(initialLocation.layout ?? "list")
  const [highlightDealId, setHighlightDealId] = useState<string>(initialLocation.highlightDealId ?? "")
  const [highlightContractId, setHighlightContractId] = useState<string>(initialLocation.highlightContractId ?? "")
  const [fromView, setFromView] = useState<string>(initialLocation.fromView ?? "")
  const [query, setQuery] = useState("")
  const [groupFilter, setGroupFilter] = useState<string>(initialLocation.customerGroupId && initialLocation.customerGroupId !== "__unclassified__" ? initialLocation.customerGroupId : "all")
  const [tradeTypeFilter, setTradeTypeFilter] = useState<string>("all")
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "closed">("active")
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  const selectedDeal = useMemo(
    () => boot.deals.find((item) => item.id === selectedDealId) ?? null,
    [boot.deals, selectedDealId],
  )
  const highlightedDeal = useMemo(
    () => (highlightDealId ? boot.deals.find((item) => item.id === highlightDealId) ?? null : null),
    [boot.deals, highlightDealId],
  )

  useEffect(() => {
    onBusinessMapDealSelectedChange(Boolean(selectedDeal))
  }, [onBusinessMapDealSelectedChange, selectedDeal])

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
    setSelectedDealId(deal.id)
    setDetailTab(tab)
    replaceBusinessMapLocation({
      customerGroupId: deal.customerGroupId ?? "",
      businessPortfolioId: "",
      dealId: deal.id,
      tab: tab === "costs" ? "documents" : tab,
      layout,
      highlightDealId: "",
      highlightContractId: "",
      fromView,
    })
  }

  const backToList = () => {
    setSelectedDealId("")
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

  const archiveProject = async (deal: TradeDeal) => {
    const confirmed = await confirm({
      title: "确认归档合同归组",
      message: `确定归档合同归组「${dealProjectName(deal)}」（${deal.code}）吗？`,
      impact: ["归组下的合同、费用、对账和文件会完整保留。", "归档后合同归组只读，不能再新增合同或费用。"],
      confirmLabel: "确认归档",
    })
    if (!confirmed) return
    try {
      await richerApi.archiveDeal(deal.id)
      notify("合同归组已归档", "success")
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    }
  }

  const deleteProject = (deal: TradeDeal) => {
    openDelete({ kind: "deals", id: deal.id, name: `${dealProjectName(deal)}（${deal.code}）` })
  }

  const contractAnalysisByDeal = useMemo(() => {
    const map = new Map<string, NonNullable<Bootstrap["reporting"]["contractAnalysis"]>["byDeal"]>()
    for (const row of boot.reporting.contractAnalysis?.byDeal ?? []) {
      map.set(row.dealId, [...(map.get(row.dealId) ?? []), row])
    }
    return map
  }, [boot.reporting.contractAnalysis?.byDeal])

  const customerGroupOptions = useMemo(() => [
    { value: "all", label: "全部客户集团" },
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

  if (selectedDeal) {
    const dealContracts = boot.legalContracts.filter((contract) => contract.dealId === selectedDeal.id)
    const purchaseContracts = dealContracts.filter((contract) => contract.direction === "purchase")
    const saleContracts = dealContracts.filter((contract) => contract.direction === "sale")
    const dealCosts = boot.otherCosts.filter((cost) => cost.dealId === selectedDeal.id)
    const analyses = contractAnalysisByDeal.get(selectedDeal.id) ?? []
    const primaryAnalysis = analyses[0] ?? null
    const isActive = selectedDeal.status === "active"

    return (
      <Stack>
        <Panel
          title={`${selectedDeal.customerGroupName ?? "未归类集团"} · ${dealProjectName(selectedDeal)}`}
          titleHint={`归组编号 ${selectedDeal.code}${selectedDeal.tradeType ? ` · 贸易类型 ${selectedDeal.tradeType}` : ""} · 负责人 ${labelOfOwner(boot, selectedDeal.ownerAuthUserId)}`}
          actions={
            <PageActions>
              <Button icon={<ArrowLeft size={15} />} onClick={backToList}>返回合同归组</Button>
              {fromView === "globalLedger" ? (
                <Button onClick={() => onNavigateToGlobalLedger("contracts")}>返回合同管理</Button>
              ) : null}
              {isActive && boot.capabilities.manageContracts ? (
                <>
                  <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "legalContract", deal: selectedDeal, contractDirection: "purchase" })}>
                    录入采购合同
                  </Button>
                  <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "legalContract", deal: selectedDeal, contractDirection: "sale" })}>
                    录入销售合同
                  </Button>
                  <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "otherCost", deal: selectedDeal })}>
                    记一笔归组费用
                  </Button>
                </>
              ) : null}
              {isActive && boot.capabilities.createDeals ? (
                <Button icon={<Pencil size={15} />} onClick={() => onOpen({ kind: "dealEdit", deal: selectedDeal })}>编辑归组</Button>
              ) : null}
              {isActive && boot.capabilities.createDeals ? (
                <Button icon={<Archive size={15} />} onClick={() => void archiveProject(selectedDeal)}>归档</Button>
              ) : null}
            </PageActions>
          }
        >
          <div className="richer-dimension-tabs" role="tablist" aria-label="业务项目详情标签">
            {([
              ["overview", "概览与测算"],
              ["contracts", `采销合同（${dealContracts.length}）`],
              ["costs", `费用与附件（${dealCosts.length}）`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={detailTab === key}
                className={detailTab === key ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => {
                  setDetailTab(key)
                  replaceBusinessMapLocation({
                    customerGroupId: selectedDeal.customerGroupId ?? "",
                    businessPortfolioId: "",
                    dealId: selectedDeal.id,
                    tab: key === "costs" ? "documents" : key,
                  })
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </Panel>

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
                <Metric label="挂接其他费用" value={`${dealCosts.length} 项`} note="含挂接到具体合同及归组级的费用" />
              </div>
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
            deal={selectedDeal}
            viewMode={contractViewMode}
            onViewModeChange={onContractViewModeChange}
            onNavigate={onNavigate}
            onNavigateToBusinessDeal={(deal, tab) => openProject(deal, toDetailTab(tab))}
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
                isActive && boot.capabilities.manageContracts ? (
                  <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "otherCost", deal: selectedDeal })}>
                    记一笔归组费用
                  </Button>
                ) : undefined
              }
            >
              {dealCosts.length ? (
                <Table columns={DEAL_COSTS_COLUMNS} label="合同归组费用列表">
                  <thead>
                    <tr>
                      <th>费用项目</th>
                      <th>挂接来源</th>
                      <th>周期 / 预计付款日</th>
                      <th>预估</th>
                      <th>实际</th>
                      <th>当前经营口径</th>
                      <th>状态与操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dealCosts.map((cost) => {
                      const attachedContract = cost.contractId ? boot.legalContracts.find((c) => c.id === cost.contractId) : undefined
                      return (
                      <tr key={cost.id}>
                        <td>
                          <strong>{cost.label}</strong>
                          <div className="richer-cell-muted">{OTHER_COST_TYPE_LABELS[cost.costType]}</div>
                        </td>
                        <td>
                          {attachedContract ? (
                            <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: attachedContract })}>
                              合同 {attachedContract.contractNumber}
                            </TextAction>
                          ) : <span className="richer-cell-muted">归组级费用</span>}
                        </td>
                        <td>
                          <div>{cost.periodStart || "—"} 至 {cost.periodEnd || "—"}</div>
                          <div className="richer-cell-muted">预计付款 {cost.expectedPaymentDate || "—"}</div>
                        </td>
                        <td>{formatAmount(cost.estimatedAmount, cost.currency)}</td>
                        <td>{cost.status === "estimated" ? "—" : formatAmount(cost.actualAmount, cost.currency)}</td>
                        <td><strong>{formatAmount(cost.effectiveAmount, cost.currency)}</strong></td>
                        <td>
                          <Status tone={cost.status === "reconciled" ? "positive" : "warning"}>
                            {cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}
                          </Status>
                          {cost.status === "estimated" && isActive && boot.capabilities.manageContracts ? (
                            <div>
                              <TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, deal: selectedDeal, contract: attachedContract })}>
                                登记实际并冲抵
                              </TextAction>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                </Table>
              ) : (
                <EmptyState
                  title="当前归组暂无其他费用记录"
                  message="可在单份合同详情中挂接运费、仓储费、样品费等，或点击右上角「记一笔归组费用」。"
                />
              )}
            </Panel>
            <BusinessDealDocuments boot={boot} deal={selectedDeal} onOpen={onOpen} onReload={onReload} />
          </Stack>
        ) : null}

        {confirmDialog}
      </Stack>
    )
  }

  const activeCount = boot.deals.filter((deal) => deal.status === "active").length
  const closedCount = boot.deals.filter((deal) => deal.status === "closed").length
  const ungroupedContractCount = boot.legalContracts.filter((c) => !c.dealId && c.status !== "archived" && c.status !== "terminated").length

  return (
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
          <SearchField ariaLabel="搜索合同归组" placeholder="搜索归组名称、编号、合同号、合同名称、客户集团或负责人" value={query} onValueChange={setQuery} />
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
        <Table columns={DEAL_LIST_COLUMNS} label="合同归组列表">
          <thead>
            <tr>
              <th>合同归组</th>
              <th>
                <TableFilterHeader
                  active={tradeTypeFilter !== "all"}
                  filter={
                    <TableFilterOptions
                      allLabel="全部贸易类型"
                      label="贸易类型"
                      options={tradeTypeOptions}
                      sortOptions={false}
                      value={tradeTypeFilter === "all" ? "" : tradeTypeFilter}
                      onChange={(value) => setTradeTypeFilter(value || "all")}
                    />
                  }
                  label="贸易类型"
                />
              </th>
              <th>
                <TableFilterHeader
                  active={groupFilter !== "all"}
                  filter={
                    <TableFilterOptions
                      allLabel="全部客户集团"
                      label="客户集团"
                      options={customerGroupOptions.filter((option) => option.value !== "all")}
                      sortOptions={false}
                      value={groupFilter === "all" ? "" : groupFilter}
                      onChange={(value) => setGroupFilter(value || "all")}
                    />
                  }
                  label="客户集团"
                />
              </th>
              <th>负责人</th>
              <th>采 / 销合同</th>
              <th>整体预计毛利</th>
              <th>所需资金（峰值）</th>
              <th>
                <TableFilterHeader
                  active={statusFilter !== "active"}
                  filter={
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
                  }
                  label="状态"
                />
              </th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredDeals.length === 0 ? (
              <TableEmptyState
                colSpan={9}
                title={query || groupFilter !== "all" || tradeTypeFilter !== "all" ? "没有匹配的合同归组" : "暂无合同归组"}
                message={query || groupFilter !== "all" || tradeTypeFilter !== "all" ? "调整筛选条件后再试。" : "点击右上角「新建合同归组」，勾选相关采销合同即可完成归组。"}
              />
            ) : filteredDeals.map((deal) => {
              const contracts = boot.legalContracts.filter((c) => c.dealId === deal.id)
              const costs = boot.otherCosts.filter((c) => c.dealId === deal.id)
              const purchaseCount = contracts.filter((c) => c.direction === "purchase").length
              const saleCount = contracts.filter((c) => c.direction === "sale").length
              const analysis = (contractAnalysisByDeal.get(deal.id) ?? [])[0] ?? null
              const isActive = deal.status === "active"
              return (
                <tr key={deal.id}>
                  <td>
                    <TextAction onClick={() => openProject(deal, "overview")}>
                      <strong>{dealProjectName(deal)}</strong>
                    </TextAction>
                    <div className="richer-cell-muted">{deal.code}</div>
                  </td>
                  <td>
                    {deal.tradeType ? <Status tone="neutral">{deal.tradeType}</Status> : <span className="richer-cell-muted">未分类</span>}
                  </td>
                  <td>{deal.customerGroupName ?? deal.customerName ?? "未绑定集团"}</td>
                  <td>{labelOfOwner(boot, deal.ownerAuthUserId)}</td>
                  <td>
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
                  </td>
                  <td>
                    {analysis?.contributionMarginAmount != null ? (
                      <>
                        <strong>{formatAmount(analysis.contributionMarginAmount, analysis.currency)}</strong>
                        <div className="richer-cell-muted">{analysis.marginRate ? `毛利率 ${formatPercent(analysis.marginRate)}` : ""}</div>
                      </>
                    ) : <span className="richer-cell-muted">—</span>}
                  </td>
                  <td>
                    {analysis?.peakCashOccupationAmount != null ? (
                      <>
                        <strong>{formatAmount(analysis.peakCashOccupationAmount, analysis.currency)}</strong>
                        <div className="richer-cell-muted">{analysis.peakDate ? formatBusinessDate(analysis.peakDate) : ""}</div>
                      </>
                    ) : <span className="richer-cell-muted">—</span>}
                  </td>
                  <td>
                    <Status tone={isActive ? "positive" : "neutral"}>{isActive ? "进行中" : "已归档"}</Status>
                  </td>
                  <td>
                    <div className="richer-row-actions">
                      <TextAction onClick={() => openProject(deal, "overview")}>进入</TextAction>
                      {isActive && boot.capabilities.manageContracts ? (
                        <TextAction onClick={() => onOpen({ kind: "legalContract", deal })}>+合同</TextAction>
                      ) : null}
                      {isActive && boot.capabilities.createDeals ? (
                        <TextAction onClick={() => onOpen({ kind: "dealEdit", deal })}>编辑</TextAction>
                      ) : null}
                      {isActive && boot.capabilities.createDeals ? (
                        <TextAction onClick={() => void archiveProject(deal)}>归档</TextAction>
                      ) : null}
                      {isActive && boot.capabilities.createDeals && contracts.length === 0 && costs.length === 0 ? (
                        <TextAction danger icon={<Trash2 size={14} />} onClick={() => deleteProject(deal)}>删除</TextAction>
                      ) : null}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
        )}
      </Panel>
      {confirmDialog}
    </Stack>
  )
}
