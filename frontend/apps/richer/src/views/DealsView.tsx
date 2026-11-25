import { useDeferredValue, useEffect, useMemo, useState } from "react"
import { Archive, ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react"
import { Button, TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { EmptyState } from "@trada/ui/states"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { TableEmptyState, TableFilterHeader, TableFilterOptions, TableToolbar } from "@trada/ui/table"
import {
  richerApi,
  type Bootstrap,
  type OtherCostItem,
  type TradeDeal,
} from "../api"
import { BusinessDealDocuments } from "../BusinessDealRecords"
import { Metric, Status, Table } from "../components/WorkspacePrimitives"
import { useDeleteResolution } from "../deleteContext"
import { notify } from "../toast"
import { type Selection } from "../workflowTypes"
import {
  dealProjectName,
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatPercent,
  labelOfOwner,
  readBusinessMapLocation,
  replaceBusinessMapLocation,
  type BusinessLedgerView,
  type BusinessMapTab,
  type ContractViewMode,
  type GlobalLedgerTab,
  type View,
} from "../workspaceModel"
import { ContractsView } from "./ContractsView"

type ProjectDetailTab = "overview" | "contracts" | "costs"

const COST_TYPE_LABELS: Record<OtherCostItem["costType"], string> = {
  freight: "运费",
  warehousing: "仓储费",
  handling: "装卸费",
  customs: "报关费",
  inspection: "检验费",
  insurance: "保险费",
  commission: "佣金",
  other: "其他费用",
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
  const [query, setQuery] = useState("")
  const [groupFilter, setGroupFilter] = useState<string>(initialLocation.customerGroupId && initialLocation.customerGroupId !== "__unclassified__" ? initialLocation.customerGroupId : "all")
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "closed">("active")
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  const selectedDeal = useMemo(
    () => boot.deals.find((item) => item.id === selectedDealId) ?? null,
    [boot.deals, selectedDealId],
  )

  useEffect(() => {
    onBusinessMapDealSelectedChange(Boolean(selectedDeal))
  }, [onBusinessMapDealSelectedChange, selectedDeal])

  const openProject = (deal: TradeDeal, tab: ProjectDetailTab = "overview") => {
    setSelectedDealId(deal.id)
    setDetailTab(tab)
    replaceBusinessMapLocation({
      customerGroupId: deal.customerGroupId ?? "",
      businessPortfolioId: "",
      dealId: deal.id,
      tab: tab === "costs" ? "documents" : tab,
    })
  }

  const backToList = () => {
    setSelectedDealId("")
    replaceBusinessMapLocation({ customerGroupId: "", businessPortfolioId: "", dealId: "", tab: "overview" })
  }

  const archiveProject = async (deal: TradeDeal) => {
    const confirmed = await confirm({
      title: "确认归档业务项目",
      message: `确定归档业务项目「${dealProjectName(deal)}」（${deal.code}）吗？`,
      impact: ["项目下的合同、费用、对账和文件会完整保留。", "归档后项目只读，不能再新增合同或费用。"],
      confirmLabel: "确认归档",
    })
    if (!confirmed) return
    try {
      await richerApi.archiveDeal(deal.id)
      notify("业务项目已归档", "success")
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

  const filteredDeals = useMemo(() => {
    return boot.deals.filter((deal) => {
      if (statusFilter === "active" && deal.status !== "active") return false
      if (statusFilter === "closed" && deal.status !== "closed") return false
      if (groupFilter !== "all" && deal.customerGroupId !== groupFilter) return false
      if (!deferredQuery) return true
      const haystack = [
        dealProjectName(deal),
        deal.code,
        deal.customerGroupName ?? deal.customerName ?? "",
        deal.productName ?? "",
        labelOfOwner(boot, deal.ownerAuthUserId),
      ].join(" ").toLowerCase()
      return haystack.includes(deferredQuery)
    })
  }, [boot, deferredQuery, groupFilter, statusFilter])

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
          titleHint={`项目编号 ${selectedDeal.code} · 负责人 ${labelOfOwner(boot, selectedDeal.ownerAuthUserId)}`}
          actions={
            <PageActions>
              <Button icon={<ArrowLeft size={15} />} onClick={backToList}>返回项目列表</Button>
              {isActive && boot.capabilities.manageContracts ? (
                <>
                  <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "legalContract", deal: selectedDeal, contractDirection: "purchase" })}>
                    登记采购合同
                  </Button>
                  <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "legalContract", deal: selectedDeal, contractDirection: "sale" })}>
                    登记销售合同
                  </Button>
                  <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "otherCost", deal: selectedDeal })}>
                    记一笔项目费用
                  </Button>
                </>
              ) : null}
              {isActive && boot.capabilities.createDeals ? (
                <Button icon={<Pencil size={15} />} onClick={() => onOpen({ kind: "dealEdit", deal: selectedDeal })}>编辑项目</Button>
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
            <Panel title="项目经营测算">
              <div className="richer-metrics">
                <Metric label="采购 / 销售合同" value={`${purchaseContracts.length} 采 / ${saleContracts.length} 销`} note={`共 ${dealContracts.length} 份真实合同`} />
                <Metric label="预计合同销售额" value={primaryAnalysis ? formatAmount(primaryAnalysis.revenueAmount, primaryAnalysis.currency) : "—"} note={primaryAnalysis ? primaryAnalysis.currency : "待补销售合同条款"} />
                <Metric label="预计采购成本" value={primaryAnalysis ? formatAmount(primaryAnalysis.purchaseCostAmount, primaryAnalysis.currency) : "—"} note={primaryAnalysis ? primaryAnalysis.currency : "待补采购合同条款"} />
                <Metric
                  label="预计合同毛利"
                  value={primaryAnalysis?.contributionMarginAmount != null ? formatAmount(primaryAnalysis.contributionMarginAmount, primaryAnalysis.currency) : "待配齐采销"}
                  tone={primaryAnalysis?.contributionMarginAmount?.startsWith("-") ? "critical" : "positive"}
                  note={primaryAnalysis?.marginRate ? `毛利率 ${formatPercent(primaryAnalysis.marginRate)}` : "补齐采销报价后自动测算"}
                />
                <Metric
                  label="预计最大资金占用"
                  value={primaryAnalysis?.peakCashOccupationAmount != null ? formatAmount(primaryAnalysis.peakCashOccupationAmount, primaryAnalysis.currency) : "待补日期/账期"}
                  note={primaryAnalysis?.peakDate ? `预计峰值日 ${formatBusinessDate(primaryAnalysis.peakDate)}` : "按采销日期与账期轧差"}
                />
                <Metric label="项目直接费用项" value={`${dealCosts.length} 项`} note="含运费、仓储、装卸等项目费用" />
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
              title={`项目费用（${dealCosts.length}）`}
              actions={
                isActive && boot.capabilities.manageContracts ? (
                  <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "otherCost", deal: selectedDeal })}>
                    记一笔项目费用
                  </Button>
                ) : undefined
              }
            >
              {dealCosts.length ? (
                <Table label="业务项目费用列表">
                  <thead>
                    <tr>
                      <th>费用项目</th>
                      <th>周期 / 预计付款日</th>
                      <th>预估</th>
                      <th>实际</th>
                      <th>当前经营口径</th>
                      <th>状态与操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dealCosts.map((cost) => (
                      <tr key={cost.id}>
                        <td>
                          <strong>{cost.label}</strong>
                          <div className="richer-cell-muted">{COST_TYPE_LABELS[cost.costType]}</div>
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
                              <TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, deal: selectedDeal })}>
                                登记实际并冲抵
                              </TextAction>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <EmptyState
                  title="当前项目暂无费用记录"
                  message="可点击右上角「记一笔项目费用」直接记录运费、仓储、装卸或检验等费用。"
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
  const groupCount = new Set(boot.deals.map((deal) => deal.customerGroupId).filter(Boolean)).size

  return (
    <Stack>
      <Panel title="业务项目总览">
        <div className="richer-metrics">
          <Metric label="进行中项目" value={`${activeCount} 个`} note={`已归档 ${closedCount} 个`} />
          <Metric label="覆盖往来集团" value={`${groupCount} 个`} />
          <Metric label="已登记合同" value={`${boot.legalContracts.length} 份`} />
          <Metric label="项目费用条目" value={`${boot.otherCosts.length} 笔`} />
        </div>
      </Panel>

      <Panel title={`业务项目列表（${filteredDeals.length}）`}>
        <TableToolbar
          label="筛选业务项目"
          summary={`${filteredDeals.length} 个项目`}
          onReset={query || groupFilter !== "all" || statusFilter !== "active" ? () => { setQuery(""); setGroupFilter("all"); setStatusFilter("active") } : undefined}
        >
          <SearchField ariaLabel="搜索业务项目" placeholder="搜索项目名称、编号、客户集团或负责人" value={query} onValueChange={setQuery} />
        </TableToolbar>

        <Table label="业务项目列表">
          <thead>
            <tr>
              <th>业务项目</th>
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
              <th>合同预计毛利</th>
              <th>预计最大资金占用</th>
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
                colSpan={8}
                title={query || groupFilter !== "all" ? "没有匹配的业务项目" : "暂无业务项目"}
                message={query || groupFilter !== "all" ? "调整筛选条件后再试。" : "点击右上角「新建业务项目」即可创建第一个合作项目。"}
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
                  <td>{deal.customerGroupName ?? deal.customerName ?? "未绑定集团"}</td>
                  <td>{labelOfOwner(boot, deal.ownerAuthUserId)}</td>
                  <td>
                    <TextAction onClick={() => openProject(deal, "contracts")}>
                      采 {purchaseCount} / 销 {saleCount}
                    </TextAction>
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
      </Panel>
      {confirmDialog}
    </Stack>
  )
}
