import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useMemo, useState, type KeyboardEvent } from "react"
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react"
import { BusinessDealDocuments } from "../BusinessDealRecords"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, IconButton, TextAction } from "@trada/ui/controls"
import { CheckboxField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { DataTable, type DataTableColumn } from "@trada/ui/table"
import { richerApi, type Bootstrap, type BusinessDocument, type BusinessPortfolio, type ContractClosureStatus, type CustomerGroup, type Execution, type LegalContract, type SettlementPeriod, type TradeDeal } from "../api"
import { VerifiedProfitReviewEntry } from "../VerifiedProfitReview"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { useDeleteResolution } from "../deleteContext"
import { dealSummaryItems, type RicherSummaryItem } from "../summaryItems"
import { hasCompleteCommercialTerms, formatBusinessDate, SETTLEMENT_STATUS_LABELS, businessHealthByDeal, labelOfOwner, formatAmount, formatPercent, type ContractViewMode, type View, type GlobalLedgerTab, readBusinessMapLocation, type BusinessMapLocation, replaceBusinessMapLocation, type BusinessMapTab, errorMessage, formatQuantity } from "../workspaceModel";
import { Status, BusinessCashOccupationCell, ContractClosureSummary } from "../components/WorkspacePrimitives";
import { ContractsView } from "./ContractsView"

function ContextAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <IconButton className="richer-map-add" icon={<Plus aria-hidden="true" size={15} />} label={label} onClick={onClick} />;
}

type BusinessActionLane = "contract" | "document" | "review" | "settlement";

type BusinessActionKind =
  | "restore_contract"
  | "missing_main_document"
  | "incomplete_contract"
  | "pending_contract_review"
  | "open_settlement"
  | "missing_settlement";

type BusinessAction = {
  key: string;
  kind: BusinessActionKind;
  lane: BusinessActionLane;
  deal: TradeDeal;
  contract?: LegalContract;
  period?: SettlementPeriod;
  direction?: "purchase" | "sale";
  periodStart?: string;
  periodEnd?: string;
  title: string;
  detail: string;
  actionLabel: string;
  updatedAt: string;
  tone: "neutral" | "warning" | "critical";
};

const BUSINESS_ACTION_LANE_LABELS: Record<BusinessActionLane, string> = {
  contract: "合同需处理",
  document: "资料需补齐",
  review: "合同待核对",
  settlement: "对账需处理",
};

function contractsWithCurrentMainDocument(boot: Bootstrap) {
  return new Set(
    boot.documents
      .filter((document) => document.linkedType === "legal_contract" && document.documentKind === "main_contract" && document.isCurrent)
      .map((document) => document.linkedId),
  );
}

function businessActionsForDeal(boot: Bootstrap, deal: TradeDeal): BusinessAction[] {
  if (deal.status !== "active") return [];
  const mainDocumentContracts = contractsWithCurrentMainDocument(boot);
  const contracts = boot.legalContracts.filter((contract) => contract.dealId === deal.id);
  const periods = boot.settlementPeriods.filter((period) => period.dealId === deal.id);
  const executions = boot.executions.filter((execution) => execution.dealId === deal.id);
  const actions: BusinessAction[] = [];

  for (const contract of contracts) {
    const canReceiveMainDocument = contract.status === "draft" || contract.status === "effective";
    const hasMainDocument = mainDocumentContracts.has(contract.id);
    if (boot.capabilities.uploadDocuments && canReceiveMainDocument && !hasMainDocument) {
      actions.push({
        key: `missing-main-document:${contract.id}`,
        kind: "missing_main_document",
        lane: "document",
        deal,
        contract,
        title: `补正式主件，${contract.contractNumber}`,
        detail: "合同缺少当前正式合同文件。",
        actionLabel: "上传主件",
        updatedAt: contract.updatedAt,
        tone: "warning",
      });
    }
    if (contract.status !== "draft" || contract.entryStatus !== "draft") continue;
    const commercialTermsComplete = contract.contractStructure === "framework" || hasCompleteCommercialTerms(contract);
    if (boot.capabilities.manageContracts && contract.contractStructure === "complete" && !commercialTermsComplete) {
      actions.push({
        key: `incomplete-contract:${contract.id}`,
        kind: "incomplete_contract",
        lane: "document",
        deal,
        contract,
        title: `补全商业条款，${contract.contractNumber}`,
        detail: "价格、数量、税率、账期或履行信息尚未完整。",
        actionLabel: "补全合同",
        updatedAt: contract.updatedAt,
        tone: "warning",
      });
    }
    if (boot.capabilities.settle && commercialTermsComplete && hasMainDocument) {
      actions.push({
        key: `pending-contract-review:${contract.id}`,
        kind: "pending_contract_review",
        lane: "review",
        deal,
        contract,
        title: `完成合同录入，${contract.contractNumber}`,
        detail: contract.contractStructure === "framework" ? "正式主件已齐全，等待核对完成。" : "正式主件和商业条款已齐全，等待核对完成。",
        actionLabel: "完成录入",
        updatedAt: contract.updatedAt,
        tone: "neutral",
      });
    }
  }

  if (boot.capabilities.settle) {
    type SettlementGap = { direction: "purchase" | "sale"; contract?: LegalContract; count: number; start: string; end: string; updatedAt: string };
    const uncovered = new Map<string, SettlementGap>();
    const restoreRequired = new Map<string, SettlementGap>();
    const addToGap = (target: Map<string, SettlementGap>, key: string, gap: Omit<SettlementGap, "count">) => {
      const current = target.get(key);
      target.set(key, current ? {
        ...current,
        count: current.count + 1,
        start: gap.start < current.start ? gap.start : current.start,
        end: gap.end > current.end ? gap.end : current.end,
        updatedAt: gap.updatedAt > current.updatedAt ? gap.updatedAt : current.updatedAt,
      } : { ...gap, count: 1 });
    };
    for (const execution of executions) {
      const executionDate = formatBusinessDate(execution.executionDate);
      for (const direction of ["purchase", "sale"] as const) {
        const settlementDirection = direction === "purchase" ? "payable" : "receivable";
        const contractId = direction === "purchase" ? execution.purchaseContractId : execution.saleContractId;
        const contract = contractId ? contracts.find((item) => item.id === contractId) : undefined;
        const blockingPeriods = periods.filter((period) => period.direction === settlementDirection && (contractId ? !period.contractId || period.contractId === contractId : true));
        const covered = blockingPeriods.some((period) => executionDate >= period.periodStart && executionDate <= period.periodEnd);
        if (covered) continue;
        if (contractId) {
          if (contract?.status === "archived" && mainDocumentContracts.has(contract.id)) {
            addToGap(restoreRequired, contract.id, { direction, contract, start: executionDate, end: executionDate, updatedAt: execution.createdAt || deal.updatedAt });
            continue;
          }
          if (contract?.status !== "effective" || !mainDocumentContracts.has(contract.id)) continue;
        } else if (!contracts.some((item) => item.direction === direction && item.status === "effective" && mainDocumentContracts.has(item.id) && (!item.effectiveDate || item.effectiveDate <= executionDate) && (!item.expiryDate || item.expiryDate >= executionDate))) {
          continue;
        }
        const segment = blockingPeriods.filter((period) => period.periodEnd < executionDate).length;
        addToGap(uncovered, `${direction}:${contractId ?? "legacy"}:${segment}${contractId ? "" : `:${executionDate}`}`, { direction, contract, start: executionDate, end: executionDate, updatedAt: execution.createdAt || deal.updatedAt });
      }
    }
    for (const gap of restoreRequired.values()) {
      const contract = gap.contract;
      if (!contract) continue;
      actions.push({
        key: `restore-contract:${contract.id}`,
        kind: "restore_contract",
        lane: "contract",
        deal,
        contract,
        direction: gap.direction,
        title: `恢复${gap.direction === "purchase" ? "采购" : "销售"}合同以继续对账，${contract.contractNumber}`,
        detail: `${gap.count} 笔历史订单尚未完成对账，${gap.start} 至 ${gap.end}`,
        actionLabel: "恢复合同",
        updatedAt: gap.updatedAt,
        tone: "critical",
      });
    }
    for (const [gapKey, gap] of uncovered) {
      const settlementDirection = gap.direction === "purchase" ? "payable" : "receivable";
      const directionLabel = settlementDirection === "payable" ? "应付" : "应收";
      actions.push({
        key: `missing-settlement:${deal.id}:${gapKey}`,
        kind: "missing_settlement",
        lane: "settlement",
        deal,
        contract: gap.contract,
        direction: gap.direction,
        periodStart: gap.start,
        periodEnd: gap.end,
        title: `建立${directionLabel}对账周期${gap.contract ? `，${gap.contract.contractNumber}` : ""}`,
        detail: `${gap.count} 笔订单尚未被${directionLabel}对账周期覆盖，${gap.start} 至 ${gap.end}`,
        actionLabel: `建立${directionLabel}对账`,
        updatedAt: gap.updatedAt,
        tone: "warning",
      });
    }
    for (const period of periods) {
      if (period.status === "confirmed") continue;
      actions.push({
        key: `open-settlement:${period.id}`,
        kind: "open_settlement",
        lane: "settlement",
        deal,
        period,
        title: `处理${period.direction === "receivable" ? "应收" : "应付"}对账`,
        detail: `${formatBusinessDate(period.periodStart)} 至 ${formatBusinessDate(period.periodEnd)}，${SETTLEMENT_STATUS_LABELS[period.status]}`,
        actionLabel: "打开对账台账",
        updatedAt: period.updatedAt,
        tone: "warning",
      });
    }
  }

  const priority = { critical: 0, warning: 1, neutral: 2 } as const;
  return actions.sort((left, right) => priority[left.tone] - priority[right.tone] || right.updatedAt.localeCompare(left.updatedAt));
}

function hasClosureGap(deal: TradeDeal) {
  return deal.status === "active" && Boolean(deal.contractClosureStatus?.reasonCodes.length);
}

function contractClosureCue(status?: ContractClosureStatus): { label: string; tone: "positive" | "warning" | "neutral" } {
  if (!status) return { label: "闭环待确认", tone: "neutral" };
  if (status.directions.purchase.status === "missing") return { label: "缺采购合同", tone: "warning" };
  if (status.directions.sale.status === "missing") return { label: "缺销售合同", tone: "warning" };
  if (status.directions.purchase.status === "recorded_not_currently_usable") return { label: "采购暂不可执行", tone: "warning" };
  if (status.directions.sale.status === "recorded_not_currently_usable") return { label: "销售暂不可执行", tone: "warning" };
  if (status.relationship === "unlinked") return { label: "待建立关系", tone: "warning" };
  if (status.relationship === "linked_not_ready") return { label: "关系暂不可执行", tone: "warning" };
  return { label: "合同闭环可执行", tone: "positive" };
}

function PrimaryClosureNextAction({ deal, boot, onOpen, onContracts, nextAction, onRun }: { deal: TradeDeal; boot: Bootstrap; onOpen: (selection: Selection) => void; onContracts: () => void; nextAction?: BusinessAction; onRun: (action: BusinessAction) => void }) {
  const status = deal.contractClosureStatus;
  if (!status) return <EmptyState title="下一步待确认" message="合同闭环状态确认后，将显示当前优先动作。" />;
  const canManageContracts = boot.capabilities.manageContracts && deal.status === "active";
  const purchaseMissing = status.directions.purchase.status === "missing";
  const saleMissing = status.directions.sale.status === "missing";
  const action = purchaseMissing && canManageContracts
    ? { label: "新增采购合同", onClick: () => onOpen({ kind: "legalContract", deal, contractDirection: "purchase" }) }
    : saleMissing && canManageContracts
      ? { label: "新增销售合同", onClick: () => onOpen({ kind: "legalContract", deal, contractDirection: "sale" }) }
      : status.directions.purchase.status === "recorded_not_currently_usable"
        ? { label: "查看采购合同", onClick: onContracts }
        : status.directions.sale.status === "recorded_not_currently_usable"
          ? { label: "查看销售合同", onClick: onContracts }
          : status.relationship === "unlinked" && canManageContracts
            ? { label: "建立背靠背关系", onClick: () => { const purchase = boot.legalContracts.find((contract) => contract.dealId === deal.id && contract.direction === "purchase" && contract.executionStatus === "executable"); if (purchase) onOpen({ kind: "contractLink", contract: purchase, requireExecutableCounterpart: true }); } }
            : status.relationship === "linked_not_ready"
              ? { label: "查看关系所涉合同", onClick: onContracts }
              : null;
  if (!action && nextAction) return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><h3 id="richer-business-next-title">{nextAction.title}</h3><p>{nextAction.detail}</p></div><Button variant="primary" onClick={() => onRun(nextAction)}>{nextAction.actionLabel}</Button></section>;
  if (!action && status.reasonCodes.length) return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><h3 id="richer-business-next-title">{contractClosureCue(status).label}</h3><p>当前账号无此操作权限，请由有权限的业务人员补齐。</p></div></section>;
  return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><h3 id="richer-business-next-title">{action ? "完成当前闭环动作" : "当前没有待处理的闭环动作"}</h3></div>{action ? <Button variant="primary" onClick={action.onClick}>{action.label}</Button> : null}</section>;
}

function BusinessActionList({ actions, onRun }: { actions: BusinessAction[]; onRun: (action: BusinessAction) => void }) {
  if (!actions.length) return null;
  return <section className="richer-business-actions" aria-labelledby="richer-business-actions-title">
    <div className="richer-business-actions__heading">
      <strong id="richer-business-actions-title">当前业务需处理</strong>
      <span>{actions.length} 项明确动作</span>
    </div>
    <ul>{actions.map((action) => <li key={action.key}>
      <div>
        <Status tone={action.tone}>{BUSINESS_ACTION_LANE_LABELS[action.lane]}</Status>
        <strong>{action.title}</strong>
        <small>{action.detail}</small>
      </div>
      <Button variant="secondary" onClick={() => onRun(action)}>{action.actionLabel}</Button>
    </li>)}</ul>
  </section>;
}

function BusinessScopeOverview({ boot, deals, title, portfolio, customerGroup, onOpen, onSelect }: { boot: Bootstrap; deals: TradeDeal[]; title: string; portfolio?: BusinessPortfolio; customerGroup?: CustomerGroup; onOpen: (selection: Selection) => void; onSelect: (deal: TradeDeal) => void }) {
  const openDelete = useDeleteResolution();
  const ids = new Set(deals.map((deal) => deal.id));
  const contracts = boot.legalContracts.filter((contract) => Boolean(contract.dealId) && ids.has(contract.dealId!));
  const orders = boot.executions.filter((order) => Boolean(order.dealId) && ids.has(order.dealId!));
  const settlements = boot.settlementPeriods.filter((period) => ids.has(period.dealId));
  const currentRows = boot.reporting.portfolio.filter((row) => ids.has(row.dealId));
  const fullRows = boot.reporting.fullCyclePortfolio.filter((row) => ids.has(row.dealId));
  const gapDeals = deals.filter(hasClosureGap);
  const unanalysed = deals.filter((deal) => !currentRows.some((row) => row.dealId === deal.id) && !fullRows.some((row) => row.dealId === deal.id && row.contributionMarginAmount !== null));
  const currentHealth = businessHealthByDeal(currentRows);
  const loss = deals.filter((deal) => currentHealth.get(deal.id) === "loss").length;
  const scopeSummaryItems: RicherSummaryItem[] = [
    { id: "loss", label: "亏损业务", value: `${loss} 笔`, description: "已登记订单预计", severity: loss ? "critical" : "normal", active: loss > 0, priority: 0 },
    { id: "closure-gaps", label: "合同待就绪", value: `${gapDeals.length} 笔`, description: "合同或执行依据不完整", hint: "缺采购或销售合同、执行依据、当前有效价格或采销关系。", severity: gapDeals.length ? "warning" : "normal", active: gapDeals.length > 0, priority: 1 },
    { id: "unanalysed", label: "经营结果待核对", value: `${unanalysed.length} 笔`, description: "当前无可用经营结果", hint: "缺少可用经营结果时不能判断盈利，也不能将利润记为 0。", severity: unanalysed.length ? "attention" : "normal", active: unanalysed.length > 0, priority: 2 },
    { id: "contracts", label: "合同", value: `${contracts.length} 份`, description: "当前范围内采购与销售合同", severity: "info", priority: 3 },
    { id: "orders", label: "已登记订单", value: `${orders.length} 笔`, description: "当前范围内已冻结价格的履行记录", severity: "info", priority: 4 },
    { id: "settlements", label: "对账周期", value: `${settlements.length} 个`, description: "当前范围内应收与应付周期", severity: "normal", active: false, priority: 5 },
  ];
  return <section className="richer-deal-workspace richer-scope-workspace" aria-label="集团与业务组详情">
    <header className="richer-deal-workspace__header">
      <div className="richer-deal-workspace__identity"><div><span className="richer-context-label">{portfolio ? `${customerGroup?.name ?? boot.customerGroups.find((group) => group.id === portfolio.customerGroupId)?.name ?? "往来集团"} / 业务组` : customerGroup ? "往来集团" : "业务总览"}</span><h2>{title}</h2></div>
      <PageActions>{portfolio && boot.capabilities.manageBusinessPortfolios ? <Button onClick={() => onOpen({ kind: "businessPortfolioEdit", businessPortfolio: portfolio })}>编辑业务组</Button> : null}{portfolio?.status === "active" && boot.capabilities.createDeals ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })}>新建具体业务</Button> : !portfolio && customerGroup && boot.capabilities.createBusinessPortfolios ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup })}>新建业务组</Button> : null}</PageActions></div>
    </header>
    <div className="richer-deal-workspace__body">
      <DynamicSummary preferenceKey="business-scope" title="业务范围摘要" scopeLabel={`${title}，${deals.length} 笔业务`} items={scopeSummaryItems} defaultVisibleCount={5} />
      {deals.length ? <DataTable
        ariaLabel="范围内具体业务"
        columns={[
          {
            key: "deal",
            title: "业务 / 负责人",
            width: "wide-content",
            render: (deal) => (
              <>
                <TextAction onClick={() => onSelect(deal)}>{deal.code}</TextAction>
                <strong className="richer-scope-product">{deal.productName ?? deal.category}</strong>
                <span className="richer-cell-muted">{deal.businessPortfolioName ?? boot.businessPortfolios.find((item) => item.id === deal.businessPortfolioId)?.name ?? "未归业务组"}，{labelOfOwner(boot, deal.ownerAuthUserId)}，{deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}</span>
              </>
            ),
          },
          {
            key: "contracts",
            title: "合同与履行",
            width: "content",
            render: (deal) => {
              const cue = contractClosureCue(deal.contractClosureStatus);
              return <><Status tone={cue.tone}>{cue.label}</Status><p>{contracts.filter((contract) => contract.dealId === deal.id).length} 份合同，{orders.filter((order) => order.dealId === deal.id).length} 笔订单</p></>;
            },
          },
          {
            key: "current",
            title: "已登记订单预计",
            width: "wide-content",
            render: (deal) => {
              const current = currentRows.filter((row) => row.dealId === deal.id);
              return current.length ? current.map((row, index) => <div className="richer-scope-result" key={`${row.currency}-${row.quantityUnit}-${index}`}><span>{row.currency}，{row.quantityUnit}</span><strong>预计利润 {formatAmount(row.contributionMarginAmount, row.currency)}</strong><span>收入 {formatAmount(row.revenueAmount, row.currency)}，毛利率 {formatPercent(row.marginRate)}</span></div>) : <span className="richer-cell-muted">暂无订单结果，待登记或核对订单</span>;
            },
          },
          {
            key: "full",
            title: "合同全周期预计",
            width: "wide-content",
            render: (deal) => {
              const full = fullRows.filter((row) => row.dealId === deal.id);
              return full.length ? full.map((row, index) => <div className="richer-scope-result" key={`${row.currency}-${row.quantityUnit}-${index}`}><span>{row.currency}，{row.quantityUnit}，{row.coverage === "complete" ? "覆盖完整" : "覆盖不完整"}</span><strong>{row.contributionMarginAmount === null ? "利润待补齐证据" : `预计利润 ${formatAmount(row.contributionMarginAmount, row.currency)}`}</strong>{row.warnings.length || row.notes.length ? <details><summary>依据与缺口</summary><ul>{[...row.notes, ...row.warnings].map((note, i) => <li key={i}>{note}</li>)}</ul></details> : null}</div>) : <span className="richer-cell-muted">暂无合同测算，待补齐生效采销合同及执行依据</span>;
            },
          },
        ] satisfies DataTableColumn<TradeDeal>[]}
        rowKey={(deal) => deal.id}
        rows={deals}
        stickyFirstColumn
        tableClassName="richer-table richer-scope-table"
        viewportClassName="richer-table-scroll"
      /> : <EmptyState title="当前范围暂无具体业务" message="可选择其他集团或业务组；有权限时在业务组下新建具体业务。" />}
    </div>
    {portfolio && boot.capabilities.manageBusinessPortfolios ? <footer className="richer-scope-management" aria-label="范围管理操作"><PageActions><Button variant="danger-subtle" icon={<Trash2 size={15} />} onClick={() => openDelete({ kind: "portfolios", id: portfolio.id, name: portfolio.name })}>删除业务组</Button></PageActions></footer> : null}
  </section>;
}

export function BusinessMapView({ boot, contractViewMode, onContractViewModeChange, onOpen, onNavigateToGlobalLedger, onBusinessMapDealSelectedChange, onReload, onSwitchToLedger }: { boot: Bootstrap; contractViewMode: ContractViewMode; onContractViewModeChange: (view: ContractViewMode) => void; onOpen: (selection: Selection) => void; onNavigate: (view: View) => void; onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void; onBusinessMapDealSelectedChange: (selected: boolean) => void; onReload: () => void; onSwitchToLedger: () => void }) {
  const [location, setLocation] = useState(readBusinessMapLocation);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = readBusinessMapLocation();
    const selected = boot.deals.find((deal) => deal.id === initial.dealId);
    const portfolioId = selected?.businessPortfolioId ?? initial.businessPortfolioId;
    const groupId = selected?.customerGroupId ?? initial.customerGroupId;
    return new Set([...(groupId ? [`group:${groupId}`] : []), ...(portfolioId ? [`portfolio:${portfolioId}`] : [])]);
  });
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth <= 720);
  const { confirm, confirmDialog } = useConfirmDialog();
  const closureGapFilter = new URLSearchParams(window.location.search).get("filter") === "closure-gaps";
  const visibleDeals = closureGapFilter ? boot.deals.filter(hasClosureGap) : boot.deals;
  const maps = useMemo(() => {
    const executionsByDeal = new Map<string, Execution[]>(); const settlementsByDeal = new Map<string, SettlementPeriod[]>(); const documentsByDeal = new Map<string, BusinessDocument[]>();
    const contracts = new Map(boot.legalContracts.map((row) => [row.id, row])); const executions = new Map(boot.executions.map((row) => [row.id, row])); const settlements = new Map(boot.settlementPeriods.map((row) => [row.id, row]));
    for (const execution of boot.executions) if (execution.dealId) executionsByDeal.set(execution.dealId, [...(executionsByDeal.get(execution.dealId) ?? []), execution]);
    for (const settlement of boot.settlementPeriods) settlementsByDeal.set(settlement.dealId, [...(settlementsByDeal.get(settlement.dealId) ?? []), settlement]);
    for (const document of boot.documents) { const dealId = document.linkedType === "trade_deal" ? document.linkedId : document.linkedType === "legal_contract" ? contracts.get(document.linkedId)?.dealId : document.linkedType === "execution" ? executions.get(document.linkedId)?.dealId : document.linkedType === "settlement_period" ? settlements.get(document.linkedId)?.dealId : undefined; if (dealId) documentsByDeal.set(dealId, [...(documentsByDeal.get(dealId) ?? []), document]); }
    return { customerGroups: new Map(boot.customerGroups.map((row) => [row.id, row])), portfolios: new Map(boot.businessPortfolios.map((row) => [row.id, row])), deals: new Map(boot.deals.map((row) => [row.id, row])), executionsByDeal, settlementsByDeal, documentsByDeal, healthByDeal: businessHealthByDeal([...(boot.reporting.portfolio ?? []), ...(boot.reporting.fullCyclePortfolio ?? [])]) };
  }, [boot.businessPortfolios, boot.customerGroups, boot.deals, boot.documents, boot.executions, boot.legalContracts, boot.reporting.fullCyclePortfolio, boot.reporting.portfolio, boot.settlementPeriods]);
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth <= 720);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const validLocation = useMemo(() => {
    const deal = location.dealId ? maps.deals.get(location.dealId) : undefined;
    if (deal && (!closureGapFilter || hasClosureGap(deal))) {
      const currentPortfolio = deal.businessPortfolioId ? maps.portfolios.get(deal.businessPortfolioId) : undefined;
      const currentGroupId = currentPortfolio?.customerGroupId ?? deal.customerGroupId ?? "__unclassified__";
      return { customerGroupId: currentGroupId, businessPortfolioId: currentPortfolio?.id ?? "", dealId: deal.id, tab: location.tab };
    }
    const portfolio = location.businessPortfolioId ? maps.portfolios.get(location.businessPortfolioId) : undefined;
    const group = location.customerGroupId ? maps.customerGroups.get(location.customerGroupId) : portfolio ? maps.customerGroups.get(portfolio.customerGroupId) : undefined;
    const isUnclassifiedHistory = location.customerGroupId === "__unclassified__" && boot.deals.some((item) => !item.customerGroupId && !item.businessPortfolioId);
    if (portfolio && (!group || portfolio.customerGroupId !== group.id)) return { customerGroupId: "", businessPortfolioId: "", dealId: "", tab: "overview" as const };
    return { customerGroupId: group?.id ?? (isUnclassifiedHistory ? "__unclassified__" : ""), businessPortfolioId: portfolio?.id ?? "", dealId: "", tab: location.tab };
  }, [boot.deals, closureGapFilter, location, maps]);
  useEffect(() => {
    if (JSON.stringify(location) === JSON.stringify(validLocation)) return;
    setLocation(validLocation); replaceBusinessMapLocation(validLocation);
  }, [location, validLocation]);
  const navigate = (next: Partial<BusinessMapLocation>) => {
    const updated = { ...validLocation, ...next };
    setExpanded((current) => new Set([...current, ...(updated.customerGroupId ? [`group:${updated.customerGroupId}`] : []), ...(updated.businessPortfolioId ? [`portfolio:${updated.businessPortfolioId}`] : [])]));
    setLocation(updated); replaceBusinessMapLocation(updated);
  };
  const portfoliosByGroup = useMemo(() => {
    const result = new Map<string, BusinessPortfolio[]>();
    for (const portfolio of boot.businessPortfolios) result.set(portfolio.customerGroupId, [...(result.get(portfolio.customerGroupId) ?? []), portfolio]);
    return result;
  }, [boot.businessPortfolios]);
  const dealsByPortfolio = useMemo(() => {
    const result = new Map<string, TradeDeal[]>();
    for (const deal of visibleDeals) if (deal.businessPortfolioId) result.set(deal.businessPortfolioId, [...(result.get(deal.businessPortfolioId) ?? []), deal]);
    return result;
  }, [visibleDeals]);
  const unassignedDealsByGroup = useMemo(() => {
    const result = new Map<string, TradeDeal[]>();
    for (const deal of visibleDeals) if (!deal.businessPortfolioId) result.set(deal.customerGroupId ?? "__unclassified__", [...(result.get(deal.customerGroupId ?? "__unclassified__") ?? []), deal]);
    return result;
  }, [visibleDeals]);
  const toggle = (key: string) => setExpanded((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const setClosureGapFilter = (enabled: boolean) => {
    const params = new URLSearchParams(window.location.search);
    if (enabled) params.set("filter", "closure-gaps"); else params.delete("filter");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`);
    setLocation((current) => ({ ...current }));
  };
  const groupRows = [
    ...boot.customerGroups,
    ...(unassignedDealsByGroup.has("__unclassified__") ? [{ id: "__unclassified__", name: "未归类历史业务" }] : []),
  ];
  const selectedDeal = validLocation.dealId ? maps.deals.get(validLocation.dealId) : undefined;
  const selectedPortfolio = validLocation.businessPortfolioId ? maps.portfolios.get(validLocation.businessPortfolioId) : undefined;
  useEffect(() => {
    onBusinessMapDealSelectedChange(Boolean(selectedDeal));
  }, [onBusinessMapDealSelectedChange, selectedDeal]);
  const selectedActions = useMemo(() => selectedDeal ? businessActionsForDeal(boot, selectedDeal) : [], [boot, selectedDeal]);
  const selectedSummaryItems = selectedDeal ? dealSummaryItems(
    boot,
    selectedDeal,
    selectedActions.length,
    selectedActions.some((action) => action.tone === "critical"),
  ).map((item) => ({
    ...item,
    onClick: () => selectDetailTab(item.id === "contracts" ? "contracts" : item.id === "orders" ? "orders" : item.id === "settlements" ? "settlements" : item.id === "documents" ? "documents" : "outcome"),
  })) : [];
  const selectDetailTab = (tab: BusinessMapTab) => navigate({ tab });
  const runBusinessAction = async (action: BusinessAction) => {
    if (action.kind === "restore_contract" && action.contract) {
      const approved = await confirm({
        title: "确认恢复归档合同",
        message: `确定恢复合同“${action.contract.contractNumber}”以继续处理历史订单对账吗？`,
        impact: ["合同将重新进入有效台账。", "恢复不会改写既有修订、附件或订单证据。"],
        confirmLabel: "确认恢复",
      });
      if (!approved) return;
      try {
        await richerApi.activateLegalContract(action.contract.id);
        notify("合同已恢复，可继续建立对账周期", "success");
        onReload();
      } catch (cause) {
        notify(errorMessage(cause), "error");
      }
      return;
    }
    if (action.kind === "missing_main_document" && action.contract) {
      onOpen({ kind: "contractFile", contract: action.contract });
      return;
    }
    if (action.kind === "incomplete_contract" && action.contract) {
      onOpen({ kind: "contractRevision", contract: action.contract });
      return;
    }
    if (action.kind === "pending_contract_review" && action.contract) {
      const approved = await confirm({
        title: "确认完成合同录入",
        message: `确定合同“${action.contract.contractNumber}”已经核对完成吗？`,
        impact: ["完成后合同进入正式台账，系统会生成首个执行依据。", "主件和商业条款不完整时不会完成。"],
        confirmLabel: "确认完成录入",
      });
      if (!approved) return;
      try {
        await richerApi.activateLegalContract(action.contract.id);
        notify("合同录入已完成", "success");
        onReload();
      } catch (cause) {
        notify(errorMessage(cause), "error");
      }
      return;
    }
    if (action.kind === "missing_settlement") {
      onOpen({
        kind: "settlement",
        deal: action.deal,
        contract: action.contract,
        settlementDirection: action.direction === "purchase" ? "payable" : "receivable",
        settlementStartDate: action.periodStart,
        settlementEndDate: action.periodEnd,
      });
      return;
    }
    selectDetailTab("settlements");
  };
  const onDetailTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tab: BusinessMapTab) => {
    const tabs = ["outcome", "contracts", "documents"] as const;
    const normalized = tab === "contracts" || tab === "documents" ? tab : "outcome";
    const current = tabs.indexOf(normalized);
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (current + 1) % tabs.length : event.key === "ArrowLeft" ? (current - 1 + tabs.length) % tabs.length : -1;
    if (target < 0) return;
    event.preventDefault(); const next = tabs[target]!; selectDetailTab(next); document.getElementById(`richer-business-detail-tab-${next}`)?.focus();
  };
  const selectedGroupName = selectedDeal ? maps.customerGroups.get(selectedDeal.customerGroupId ?? "")?.name ?? selectedDeal.customerGroupName ?? "未归组" : "";
  const selectedPortfolioName = selectedDeal ? maps.portfolios.get(selectedDeal.businessPortfolioId ?? "")?.name ?? selectedDeal.businessPortfolioName ?? "未归业务组" : "";
  const detailTab = validLocation.tab === "contracts" || validLocation.tab === "documents" ? validLocation.tab : "outcome";
  const selectedDealHasOrders = selectedDeal ? (maps.executionsByDeal.get(selectedDeal.id)?.length ?? 0) > 0 : false;
  const detail = selectedDeal ? (
    <section className="richer-deal-workspace" aria-labelledby="richer-deal-workspace-title">
      <header className="richer-deal-workspace__header">
        <div className="richer-deal-workspace__breadcrumb">
          {isNarrow ? <TextAction onClick={() => navigate({ dealId: "", tab: "overview" })}>{selectedPortfolio ? "返回业务组" : "返回往来集团"}</TextAction> : null}
          <span>{selectedGroupName}</span><ChevronRight aria-hidden="true" size={14} /><span>{selectedPortfolioName}</span>
        </div>
        <div className="richer-deal-workspace__identity">
          <div><h2 id="richer-deal-workspace-title">{selectedDeal.code}</h2><p>{selectedDeal.productName ?? selectedDeal.category}</p></div>
          <div className="richer-deal-workspace__meta"><Status tone={selectedDeal.status === "active" ? "positive" : "neutral"}>{selectedDeal.status === "active" ? "进行中" : selectedDeal.status === "draft" ? "草稿" : "已关闭"}</Status><span>负责人：{labelOfOwner(boot, selectedDeal.ownerAuthUserId)}</span></div>
        </div>
      </header>
      <DynamicSummary preferenceKey="business-detail" title="当前业务摘要" scopeLabel={selectedDeal.code} items={selectedSummaryItems.filter(item => item.id !== "orders" && item.id !== "settlements")} defaultVisibleCount={4} />
      <ScrollArea className="richer-map-tabs-scroll-area" viewportClassName="richer-map-tabs"  viewportProps={{ "role": "tablist", "aria-label": "业务详情" }}>
        {(["outcome", "contracts", "documents"] as const).map((tab) => <button id={`richer-business-detail-tab-${tab}`} key={tab} role="tab" type="button" aria-controls={`richer-business-detail-panel-${tab}`} aria-selected={detailTab === tab} tabIndex={detailTab === tab ? 0 : -1} onClick={() => selectDetailTab(tab)} onKeyDown={(event) => onDetailTabKeyDown(event, tab)}>{({ outcome: "经营结果", contracts: "合同与价格", documents: "附件" })[tab]}</button>)}
      </ScrollArea>
      {detailTab === "outcome" ? <div className="richer-deal-workspace__results">{selectedDealHasOrders ? <VerifiedProfitReviewEntry key={selectedDeal.id} boot={boot} deal={selectedDeal} onSaved={() => { notify("费用核实已保存，实际业务利润已更新。", "success"); onReload(); }} /> : null}<PrimaryClosureNextAction deal={selectedDeal} boot={boot} onOpen={onOpen} onContracts={() => selectDetailTab("contracts")} nextAction={selectedActions[0]} onRun={(action) => void runBusinessAction(action)} />{selectedActions.length ? <details className="richer-analysis-detail-toggle"><summary>全部待核对事项，{selectedActions.length} 项</summary><BusinessActionList actions={selectedActions} onRun={(action) => void runBusinessAction(action)} /></details> : null}</div> : null}
      <div className="richer-deal-workspace__body" id={`richer-business-detail-panel-${detailTab}`} role="tabpanel" aria-labelledby={`richer-business-detail-tab-${detailTab}`}><>
      {detailTab === "outcome" ? (() => {
        const contractRows = (boot.reporting.contractAnalysis?.byDeal ?? []).filter((row) => row.dealId === selectedDeal.id);
        const orderRows = boot.reporting.portfolio.filter((row) => row.dealId === selectedDeal.id);
        const fullRows = contractRows.length ? [] : boot.reporting.fullCyclePortfolio.filter((row) => row.dealId === selectedDeal.id);
        const rows = [...orderRows, ...fullRows];
        return contractRows.length || rows.length ? <div className="richer-business-outcomes">
          {contractRows.map((row) => (
            <section key={`contract-${row.currency}`}>
              <div><span>合同口径预计，{row.currency}</span><Status tone={row.health === "healthy" ? "positive" : row.health === "thin" ? "warning" : row.health === "loss" ? "critical" : "neutral"}>{row.health === "healthy" ? "健康" : row.health === "thin" ? "薄利" : row.health === "loss" ? "亏损" : "待补条款"}</Status></div>
              <dl><div><dt>预计销售额</dt><dd>{formatAmount(row.revenueAmount, row.currency)}</dd></div><div><dt>预计毛利</dt><dd>{row.contributionMarginAmount === null ? "待补采销条款" : formatAmount(row.contributionMarginAmount, row.currency)}</dd></div><div><dt>毛利率</dt><dd>{row.marginRate ? formatPercent(row.marginRate) : "—"}</dd></div></dl>
              <dl><div><dt>预计采购成本</dt><dd>{formatAmount(row.purchaseCostAmount, row.currency)}</dd></div><div><dt>其他费用</dt><dd>{formatAmount(row.directCostAmount, row.currency)}</dd></div><div><dt>预计最大资金占用</dt><dd>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "缺日期/账期"}{row.peakDate ? `（峰值 ${formatBusinessDate(row.peakDate)}）` : ""}</dd></div></dl>
              {row.warnings.length || row.notes.length ? <div className="richer-ledger-description"><strong>{row.coverage === "complete" ? "合同条款完整" : "存在条款或日期缺口"}</strong><ul>{[...row.notes, ...row.warnings].map((note, index) => <li key={index}>{note}</li>)}</ul></div> : null}
            </section>
          ))}
          {rows.map((row) => <section key={`${"coverage" in row ? "full" : "current"}-${row.currency}-${row.quantityUnit}`}><div><span>{"coverage" in row ? "全周期预计" : "已登记订单预计"}，{row.currency}</span><Status tone={row.health === "healthy" ? "positive" : row.health === "thin" ? "warning" : row.health === "loss" ? "critical" : "neutral"}>{row.health === "healthy" ? "健康" : row.health === "thin" ? "薄利" : row.health === "loss" ? "亏损" : "待补数据"}</Status></div><dl><div><dt>销售额</dt><dd>{formatAmount(row.revenueAmount, row.currency)}</dd></div><div><dt>预计业务利润</dt><dd>{row.contributionMarginAmount === null ? "待补齐证据" : formatAmount(row.contributionMarginAmount, row.currency)}</dd></div><div><dt>毛利率</dt><dd>{row.marginRate ? formatPercent(row.marginRate) : "—"}</dd></div></dl><dl><div><dt>采购成本</dt><dd>{formatAmount(row.purchaseCostAmount, row.currency)}</dd></div><div><dt>其他成本</dt><dd>{formatAmount(row.directCostAmount, row.currency)}</dd></div><div><dt>{"quantity" in row ? "已执行数量" : "采销数量"}</dt><dd>{"quantity" in row ? `${formatQuantity(row.quantity)} ${row.quantityUnit}` : `${formatQuantity(row.purchaseQuantity)} / ${formatQuantity(row.saleQuantity)} ${row.quantityUnit}`}</dd></div>{"freightCostAmount" in row ? <div><dt>订单运费</dt><dd>{formatAmount(row.freightCostAmount, row.currency)}</dd></div> : null}</dl><p className="richer-ledger-description">{row.health === "loss" ? "当前口径为亏损：优先核对采销价格、采购成本和费用。" : row.health === "thin" ? "当前口径为薄利：关注费用增加及价格变动对利润的影响。" : row.health === "healthy" ? "当前口径毛利率达到健康阈值；仍需核对实际费用与收付凭证。" : "证据不全，暂不能判断盈利情况。"}</p>{"coverage" in row ? <div className="richer-ledger-description"><strong>{row.coverage === "complete" ? "全周期覆盖完整" : "全周期覆盖不完整"}</strong><ul>{[...row.notes, ...row.warnings].map((note, index) => <li key={index}>{note}</li>)}</ul></div> : null}<BusinessCashOccupationCell cash={row.cashOccupation} scopeLabel="预计现金占用" />{row.cashOccupation.warnings.length ? <details><summary>现金测算依据与缺口</summary><ul>{row.cashOccupation.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details> : null}</section>)}
        </div> : <EmptyState title="暂无经营结果" message="在「合同与价格」或左侧「业务录入」登记采购与销售合同后，即可查看预计利润与资金占用。" />;
      })() : null}
      {detailTab === "contracts" ? <ContractsView boot={boot} deal={selectedDeal} viewMode={contractViewMode} onViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={(deal, tab) => navigate({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab })} onNavigateToGlobalLedger={() => onNavigateToGlobalLedger("contracts")} onOpen={onOpen} onReload={onReload} /> : null}
      {detailTab === "documents" ? <BusinessDealDocuments key={selectedDeal.id} boot={boot} deal={selectedDeal} onOpen={onOpen} onReload={onReload} /> : null}</></div>
    </section>
  ) : <BusinessScopeOverview boot={boot} deals={visibleDeals.filter((deal) => selectedPortfolio ? deal.businessPortfolioId === selectedPortfolio.id : validLocation.customerGroupId ? (deal.customerGroupId ?? "__unclassified__") === validLocation.customerGroupId : true)} title={selectedPortfolio?.name ?? groupRows.find((group) => group.id === validLocation.customerGroupId)?.name ?? "全部业务概览"} portfolio={selectedPortfolio} customerGroup={maps.customerGroups.get(validLocation.customerGroupId)} onOpen={onOpen} onSelect={(deal) => navigate({ customerGroupId: deal.customerGroupId ?? "__unclassified__", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" })} />;
  const mapHint = "选择集团、业务组或具体业务，查看明细、经营分析与待核对事项。";
  const mapActions = <div className="richer-map-toolbar"><TextAction onClick={onSwitchToLedger}>跨业务经营汇总</TextAction><CheckboxField label="只看合同未就绪" checked={closureGapFilter} onCheckedChange={setClosureGapFilter} /></div>;
  const mobileDealRows = (deals: TradeDeal[], customerGroupId: string, businessPortfolioId: string) => deals.length ? <div className="richer-map-node__children" aria-label="业务列表">{deals.map((deal) => <div className="richer-map-node__row" key={deal.id}><TextAction onClick={() => navigate({ customerGroupId, businessPortfolioId, dealId: deal.id, tab: "overview" })}>{deal.code}，{deal.productName ?? deal.category}</TextAction><ContractClosureSummary status={deal.contractClosureStatus} compact /><Status tone={maps.healthByDeal.get(deal.id) === "loss" ? "critical" : maps.healthByDeal.get(deal.id) === "thin" ? "warning" : maps.healthByDeal.get(deal.id) === "healthy" ? "positive" : "neutral"}>{maps.healthByDeal.get(deal.id) === "loss" ? "亏损" : maps.healthByDeal.get(deal.id) === "thin" ? "薄利" : maps.healthByDeal.get(deal.id) === "healthy" ? "健康" : "待分析"}</Status></div>)}</div> : <EmptyState title={closureGapFilter ? "没有需要补合同的业务" : "暂无具体业务"} message={closureGapFilter ? "当前范围内没有缺采购、缺销售或采销关系尚不可执行的业务。" : "新建具体业务后显示在这里。"} />;
  const desktopTree = <ScrollArea as="aside" className="richer-business-tree-scroll-area" viewportClassName="richer-business-tree" aria-label="业务地图树导航">
    <header className="richer-business-tree__header"><div><h2>业务地图</h2><span>往来集团 → 业务组 → 具体业务</span></div></header>
    <div className="richer-business-tree__tools"><TextAction onClick={() => navigate({ customerGroupId: "", businessPortfolioId: "", dealId: "", tab: "overview" })}>全部业务概览</TextAction><TextAction onClick={onSwitchToLedger}>经营汇总</TextAction><TextAction onClick={onReload}>刷新</TextAction></div>
    <CheckboxField label="只看合同未就绪" checked={closureGapFilter} onCheckedChange={setClosureGapFilter} />
    {closureGapFilter ? <p className="richer-guidance">筛选缺采销合同、执行依据、有效价格或采销关系的进行中业务。</p> : null}
    <div className="richer-business-map">
      {groupRows.map((group) => {
        const portfolios = portfoliosByGroup.get(group.id) ?? [];
        const unassigned = unassignedDealsByGroup.get(group.id) ?? [];
        const isGroupOpen = expanded.has(`group:${group.id}`);
        const renderDeal = (deal: TradeDeal) => {
          const cue = contractClosureCue(deal.contractClosureStatus);
          return <div className="richer-map-node__row" data-current={deal.id === selectedDeal?.id ? true : undefined} key={deal.id}><span className="richer-map-leaf" aria-hidden="true" /><TextAction aria-current={deal.id === selectedDeal?.id ? "page" : undefined} onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" })}>{deal.code}，{deal.productName ?? deal.category}</TextAction><Status tone={cue.tone}>{cue.label}</Status></div>;
        };
        return <section className="richer-map-node" key={group.id}>
          <div className="richer-map-node__row" data-current={validLocation.customerGroupId === group.id && !selectedPortfolio && !selectedDeal ? true : undefined}>
            <button aria-expanded={isGroupOpen} aria-label={`${group.name} ${isGroupOpen ? "收起" : "展开"}`} className="richer-map-expander" onClick={() => toggle(`group:${group.id}`)} type="button">{isGroupOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
            <TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: "", dealId: "" })}>{group.name}</TextAction><span>{portfolios.reduce((total, portfolio) => total + (dealsByPortfolio.get(portfolio.id)?.length ?? 0), 0) + unassigned.length} 笔</span>
            {boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}
          </div>
          {isGroupOpen ? <div className="richer-map-node__children">{portfolios.map((portfolio) => {
            const deals = dealsByPortfolio.get(portfolio.id) ?? [];
            const isOpen = expanded.has(`portfolio:${portfolio.id}`);
            return <section className="richer-map-node" key={portfolio.id}><div className="richer-map-node__row" data-current={selectedPortfolio?.id === portfolio.id && !selectedDeal ? true : undefined}>
              <button aria-expanded={isOpen} aria-label={`${portfolio.name} ${isOpen ? "收起" : "展开"}`} className="richer-map-expander" onClick={() => toggle(`portfolio:${portfolio.id}`)} type="button">{isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
              <TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: portfolio.id, dealId: "" })}>{portfolio.name}</TextAction><span>{deals.length} 笔</span>
              {boot.capabilities.createDeals && portfolio.status === "active" ? <ContextAddButton label={`在“${portfolio.name}”下新建具体业务`} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })} /> : null}
            </div>{isOpen ? <div className="richer-map-node__children">{deals.map(renderDeal)}</div> : null}</section>;
          })}{unassigned.length ? <section className="richer-map-node"><strong>未归业务组</strong><div className="richer-map-node__children">{unassigned.map(renderDeal)}</div></section> : null}</div> : null}
        </section>;
      })}
      {!groupRows.length ? <EmptyState title="暂无业务地图" message="在 Folio 资料新增往来集团后，在集团下建立业务组。" /> : null}
    </div>
  </ScrollArea>;
  if (isNarrow) {
    if (selectedDeal) return <Stack>{detail}{confirmDialog}</Stack>;
    if (selectedPortfolio) {
      return <Stack><div className="richer-map-breadcrumb"><TextAction onClick={() => navigate({ businessPortfolioId: "", dealId: "" })}>返回业务组列表</TextAction></div>{detail}{confirmDialog}</Stack>;
    }
    if (validLocation.customerGroupId) {
      const group = groupRows.find((item) => item.id === validLocation.customerGroupId);
      const portfolios = portfoliosByGroup.get(validLocation.customerGroupId) ?? [];
      const unassigned = unassignedDealsByGroup.get(validLocation.customerGroupId) ?? [];
      return <Stack><Panel title="业务地图" titleHint={mapHint} actions={mapActions}><div className="richer-map-breadcrumb"><TextAction onClick={() => navigate({ customerGroupId: "", businessPortfolioId: "", dealId: "" })}>返回往来集团列表</TextAction><span> / {group?.name ?? "未归类历史业务"}</span>{group && boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}</div><div className="richer-business-map" aria-label="业务组列表">{portfolios.map((portfolio) => <section className="richer-map-node" key={portfolio.id}><div className="richer-map-node__row"><TextAction onClick={() => navigate({ customerGroupId: validLocation.customerGroupId, businessPortfolioId: portfolio.id, dealId: "" })}>{portfolio.name}</TextAction><span>{(dealsByPortfolio.get(portfolio.id) ?? []).length} 笔，{portfolio.status === "active" ? "进行中" : "已归档"}</span>{boot.capabilities.manageBusinessPortfolios ? <TextAction onClick={() => onOpen({ kind: "businessPortfolioEdit", businessPortfolio: portfolio })}>编辑业务组</TextAction> : null}{boot.capabilities.createDeals && portfolio.status === "active" ? <ContextAddButton label={`在“${portfolio.name}”下新建具体业务`} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })} /> : null}</div></section>)}{unassigned.length ? <section className="richer-map-node"><div className="richer-map-node__row"><strong>未归业务组</strong><span>{unassigned.length} 笔历史业务</span></div>{mobileDealRows(unassigned, validLocation.customerGroupId, "")}</section> : null}</div></Panel>{detail}{confirmDialog}</Stack>;
    }
    return <Stack><Panel title="业务地图" titleHint={mapHint} actions={mapActions}><div className="richer-business-map" aria-label="往来集团列表">{groupRows.map((group) => { const portfolios = portfoliosByGroup.get(group.id) ?? []; const unassigned = unassignedDealsByGroup.get(group.id) ?? []; return <section className="richer-map-node" key={group.id}><div className="richer-map-node__row"><TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: "", dealId: "" })}>{group.name}</TextAction><span>{portfolios.reduce((total, portfolio) => total + (dealsByPortfolio.get(portfolio.id)?.length ?? 0), 0) + unassigned.length} 笔可见业务</span>{boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}</div></section>; })}</div></Panel>{detail}{confirmDialog}</Stack>;
  }
  return <div className="richer-business-map-workspace">{desktopTree}<div className="richer-business-map-workspace__detail">{detail}</div>{confirmDialog}</div>;
}
