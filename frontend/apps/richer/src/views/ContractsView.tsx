import { ScrollArea } from '@trada/ui/scrollArea'
import { TableEmptyState, TableFilterHeader, TableFilterOptions, TableToolbar } from '@trada/ui/table'
import { BusinessContractPairs } from "../BusinessContractPairs"
import { folioReferenceLabel } from '../folioReferenceLabel'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react"
import { ArrowRight, Archive, CalendarRange, ChevronDown, ChevronRight, Plus, RefreshCw, List, Paperclip, Trash2 } from "lucide-react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, CopyButton, SegmentedControl, TextAction } from "@trada/ui/controls"
import { FloatingPopover } from "@trada/ui/floating"
import { SearchField, SelectField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { HelpTip, Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type LegalContract, type Product, type OtherCostItem, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { useDeleteResolution } from "../deleteContext"
import { OTHER_COST_TYPE_LABELS, labelOfParty, labelOfProduct, formatAmount, downloadDocument, type ContractViewMode, type BusinessMapTab, type View, labelOfDeal, labelOfOwnEntity, errorMessage, dealProjectFilterOptions, hasCompleteCommercialTerms, formatBusinessDate, dealBusinessPath, formatQuantity } from "../workspaceModel";
import { Status, Table, ContractClosureSummary } from "../components/WorkspacePrimitives";

type ContractGroupBy = "none" | "customer" | "product" | "ownEntity" | "relationship";

type ContractLedgerGroup = { key: string; label: string; rows: LegalContract[] };

type ContractLedgerEntry =
  | { kind: "group"; group: ContractLedgerGroup }
  | { kind: "contract"; key: string; contract: LegalContract };

const CONTRACT_GROUP_OPTIONS = [
  { value: "none", label: "不分组" },
  { value: "customer", label: "按客户分组" },
  { value: "product", label: "按产品分组" },
  { value: "ownEntity", label: "按我方主体分组" },
  { value: "relationship", label: "按背靠背关系分组" },
];

const CONTRACT_ENTRY_STATUS_LABELS: Record<LegalContract["entryStatus"], string> = { draft: "录入草稿", completed: "录入完成" };

const CONTRACT_DATE_STATUS_LABELS: Record<LegalContract["dateStatus"], string> = { pending: "待生效", active: "有效期内", expired: "已到期", terminated: "已终止", rescinded: "已解约" };

const CONTRACT_EXECUTION_STATUS_LABELS: Record<LegalContract["executionStatus"], string> = { no_basis: "无执行依据", no_current_price: "当前无价格", executable: "可执行", quantity_exhausted: "数量已用尽", stopped: "已停止" };
function frozenContractName(contract: LegalContract, table: 'parties' | 'own_entities' | 'products', id: string | null) { return folioReferenceLabel(contract.revisions.find(item => item.revisionNumber === contract.currentRevision)?.folioReferences, table, id); }
function contractPartyName(boot: Bootstrap, contract: LegalContract) { return frozenContractName(contract, 'parties', contract.partyId) ?? labelOfParty(boot.parties, contract.partyId); }
function contractOwnEntityName(boot: Bootstrap, contract: LegalContract) { return frozenContractName(contract, 'own_entities', contract.ownEntityId) ?? labelOfOwnEntity(boot.ownEntities, contract.ownEntityId); }

function labelOfContractProducts(products: Product[], contract: LegalContract, deals: TradeDeal[]) {
  const fallbackProductId = deals.find((deal) => deal.id === contract.dealId)?.productId;
  const productIds = contract.productIds?.length ? contract.productIds : fallbackProductId ? [fallbackProductId] : [];
  return productIds.map((productId) => frozenContractName(contract, 'products', productId) ?? labelOfProduct(products, productId) ?? "产品已不可见").join("、") || "未关联产品";
}

function ContractPriceCalendar({ boot, selectedLinkId, onSelectLink, onOpen }: { boot: Bootstrap; selectedLinkId: string; onSelectLink: (id: string) => void; onOpen: (selection: Selection) => void }) {
  const link = boot.contractLinks.find((item) => item.id === selectedLinkId) ?? boot.contractLinks[0];
  const purchase = boot.legalContracts.find((contract) => contract.id === link?.purchaseContractId);
  const sale = boot.legalContracts.find((contract) => contract.id === link?.saleContractId);
  const deal = boot.deals.find((item) => item.id === link?.dealId);
  const rows = [purchase, sale].filter((contract): contract is LegalContract => Boolean(contract)).map((contract) => ({
    contract,
    intervals: (contract.executionBases ?? []).flatMap((basis) => basis.priceIntervals.filter((interval) => interval.entryStatus === "completed").map((interval) => ({ ...interval, basisNumber: basis.basisNumber, sourceType: basis.sourceType }))),
  }));
  const allIntervals = rows.flatMap((row) => row.intervals);
  const [selectedIntervalId, setSelectedIntervalId] = useState("");
  const selectedInterval = allIntervals.find((interval) => interval.id === selectedIntervalId) ?? allIntervals[0];
  const selectedContract = rows.find((row) => row.intervals.some((interval) => interval.id === selectedInterval?.id))?.contract;
  const selectedDocument = selectedInterval ? boot.documents.find((document) => document.id === selectedInterval.sourceDocumentId) : undefined;
  const dateCandidates = rows.flatMap(({ contract, intervals }) => [contract.executionStartDate, contract.executionEndDate, ...intervals.flatMap((interval) => [interval.startDate, interval.endDate])]).filter((date): date is string => Boolean(date));
  const today = new Date().toISOString().slice(0, 10);
  const start = dateCandidates.sort()[0] ?? today;
  const end = [...dateCandidates].sort().at(-1) ?? start;
  const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const span = Math.max(1, utc(end) - utc(start));
  const position = (date: string | null, fallback: string) => Math.max(0, Math.min(100, ((utc(date ?? fallback) - utc(start)) / span) * 100));
  const width = (from: string | null, to: string | null) => Math.max(2, position(to, end) - position(from, start));
  const monthLabels: Array<{ date: string; label: string; left: number }> = [];
  const monthCursor = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  while (monthCursor <= endDate && monthLabels.length < 36) {
    const date = monthCursor.toISOString().slice(0, 10);
    monthLabels.push({ date, label: `${monthCursor.getUTCFullYear()}年${monthCursor.getUTCMonth() + 1}月`, left: position(date, start) });
    monthCursor.setUTCMonth(monthCursor.getUTCMonth() + 1);
  }
  const costs = boot.otherCosts.filter((item) => item.contractLinkId === link?.id);
  const canManageCosts = boot.capabilities.manageContracts && deal?.status === "active";
  const costTypeLabels: Record<OtherCostItem["costType"], string> = OTHER_COST_TYPE_LABELS;
  if (!link || !purchase || !sale) return <EmptyState title="暂无价格时间轴" message="请先将一份采购合同与一份销售合同建立背靠背关系，再补齐执行价格区间。" />;
  return <div className="richer-price-calendar">
    <div className="richer-price-calendar__heading">
      <div><HelpTip label="价格时间轴说明" triggerText="价格时间轴" content="横轴为日期，色块表示价格生效区间，不表示订单进度或排期。" /><h2>{deal?.productName ?? deal?.category ?? "合同价格"}，{purchase.contractNumber} ↔ {sale.contractNumber}</h2><p>{contractPartyName(boot, purchase)} <ArrowRight aria-hidden="true" size={14} /> {contractPartyName(boot, sale)}</p></div>
      <SelectField label="背靠背关系" options={boot.contractLinks.map((item) => { const left = boot.legalContracts.find((contract) => contract.id === item.purchaseContractId); const right = boot.legalContracts.find((contract) => contract.id === item.saleContractId); return { value: item.id, label: `${left?.contractNumber ?? "采购合同"} ↔ ${right?.contractNumber ?? "销售合同"}` }; })} value={link.id} onChange={onSelectLink} sortOptions={false} />
    </div>
    <div className="richer-price-calendar__workspace">
      <ScrollArea as="section" className="richer-price-timeline-scroll-area" viewportClassName="richer-price-timeline" aria-label="合同执行价格时间轴">
        <div className="richer-price-timeline__months" aria-hidden="true">{monthLabels.map((month) => <span key={month.date} style={{ left: `${month.left}%` }}>{month.label}</span>)}</div>
        {today >= start && today <= end ? <div className="richer-price-timeline__plot-overlay" aria-hidden="true"><div className="richer-price-timeline__today" style={{ left: `${position(today, start)}%` }}><span>今天</span></div></div> : null}
        {rows.map(({ contract, intervals }) => <div className="richer-price-track" key={contract.id}>
          <div className="richer-price-track__label"><span>{contract.direction === "purchase" ? "采购" : "销售"}</span><strong>{contract.contractNumber}</strong><small>{contract.quantityUnit ? `单位：${contract.quantityUnit}` : "未填写单位"}</small></div>
          <div className="richer-price-track__rail">
            {intervals.length ? intervals.map((interval) => <button aria-pressed={selectedInterval?.id === interval.id} className={`richer-price-bar is-${contract.direction}`} key={interval.id} onClick={() => setSelectedIntervalId(interval.id)} style={{ left: `${position(interval.startDate, start)}%`, width: `${width(interval.startDate, interval.endDate)}%` }} type="button"><strong>{interval.pricingMode === "total_amount" ? formatAmount(interval.totalAmount, interval.currency ?? "CNY") : `${formatAmount(interval.unitPrice, interval.currency ?? "CNY")} / ${contract.quantityUnit ?? "单位"}`}</strong><span>{interval.startDate ?? start} — {interval.endDate ?? end}</span></button>) : <div className="richer-price-track__empty">尚无完成的报价或补充协议</div>}
          </div>
        </div>)}
      </ScrollArea>
      <aside className="richer-price-inspector" aria-label="所选价格区间详情">
        {selectedInterval && selectedContract ? <><div className="richer-price-inspector__head"><Status tone={selectedContract.direction === "purchase" ? "warning" : "positive"}>{selectedContract.direction === "purchase" ? "采购价格" : "销售价格"}</Status><span>{selectedInterval.startDate ?? start} — {selectedInterval.endDate ?? end}</span></div><strong className="richer-price-inspector__amount">{selectedInterval.pricingMode === "total_amount" ? formatAmount(selectedInterval.totalAmount, selectedInterval.currency ?? "CNY") : `${formatAmount(selectedInterval.unitPrice, selectedInterval.currency ?? "CNY")} / ${selectedContract.quantityUnit ?? "单位"}`}</strong><dl><div><dt>执行依据</dt><dd>{selectedInterval.basisNumber}</dd></div><div><dt>计价口径</dt><dd>{selectedInterval.priceBasis === "delivered" ? "到货价" : selectedInterval.priceBasis === "ex_works" ? "出厂价" : "—"}</dd></div><div><dt>税率 / 账期</dt><dd>{selectedInterval.taxRate ?? "—"}%，{selectedInterval.paymentDays ?? "—"} 天</dd></div><div><dt>变更原因</dt><dd>{selectedInterval.changeReason || "初始执行价格"}</dd></div></dl>{selectedDocument ? <Button icon={<Paperclip size={15} />} variant="secondary" onClick={() => void downloadDocument(selectedDocument)}>查看 {selectedDocument.fileName}</Button> : <p className="richer-cell-muted">关联资料当前不可见</p>}</> : <EmptyState title="暂无完成的价格区间" message="完成合同录入，或补充已完成的报价与价格变更后显示；草稿不参与经营分析。" />}
      </aside>
    </div>
    <section className="richer-other-cost-ledger" aria-labelledby="richer-other-cost-heading">
      <div className="richer-other-cost-ledger__header"><div><h3 id="richer-other-cost-heading">其他成本 <HelpTip label="其他成本说明" content="费用归属当前背靠背关系；预估、实际和冲抵流水独立于合同条款。" /></h3></div>{canManageCosts ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "otherCost", contractLink: link })}>追加其他成本</Button> : null}</div>
      {costs.length ? <Table label="背靠背关系其他成本"><thead><tr><th>费用项目</th><th>周期</th><th>预估</th><th>实际</th><th>当前经营口径</th><th>差异</th><th>状态 / 操作</th></tr></thead><tbody>{costs.map((cost) => <tr key={cost.id}><td><strong>{cost.label}</strong><br/><span className="richer-cell-muted">{costTypeLabels[cost.costType]}</span></td><td>{cost.periodStart || "—"} 至 {cost.periodEnd || "—"}<br/><span className="richer-cell-muted">预计付款 {cost.expectedPaymentDate || "—"}</span></td><td>{formatAmount(cost.estimatedAmount, cost.currency)}</td><td>{cost.status === "estimated" ? "—" : formatAmount(cost.actualAmount, cost.currency)}</td><td><strong>{formatAmount(cost.effectiveAmount, cost.currency)}</strong></td><td>{cost.varianceAmount === null ? "—" : formatAmount(cost.varianceAmount, cost.currency)}</td><td><Status tone={cost.status === "reconciled" ? "positive" : "warning"}>{cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}</Status>{cost.status === "estimated" && canManageCosts ? <><br/><TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, contractLink: link })}>登记实际并冲抵</TextAction></> : null}</td></tr>)}</tbody></Table> : <EmptyState title="暂无其他成本" message="可追加预估运费、仓储费等，收到对账单后登记实际金额并冲抵。" />}
    </section>
  </div>;
}

export function ContractsView({
  boot,
  deal,
  initialQuery = "",
  viewMode,
  onViewModeChange,
  onNavigate,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onOpenFolioContract,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  deal?: TradeDeal;
  initialQuery?: string;
  viewMode: ContractViewMode;
  onViewModeChange: (view: ContractViewMode) => void;
  onNavigate?: (view: View) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onNavigateToGlobalLedger?: () => void;
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const openDelete = useDeleteResolution();
  const dealId = deal?.id;
  const scopedContracts = useMemo(() => dealId ? boot.legalContracts.filter((contract) => contract.dealId === dealId) : boot.legalContracts, [boot.legalContracts, dealId]);
  const scopedContractIds = useMemo(() => new Set(scopedContracts.map((contract) => contract.id)), [scopedContracts]);
  const scopedLinks = useMemo(() => dealId ? boot.contractLinks.filter((link) => scopedContractIds.has(link.purchaseContractId) && scopedContractIds.has(link.saleContractId)) : boot.contractLinks, [boot.contractLinks, dealId, scopedContractIds]);
  const scopedBoot = useMemo(() => dealId ? { ...boot, legalContracts: scopedContracts, contractLinks: scopedLinks } : boot, [boot, dealId, scopedContracts, scopedLinks]);
  const [selectedLinkId, setSelectedLinkId] = useState(scopedLinks[0]?.id ?? "");
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState("all");
  const [quickFilter, setQuickFilter] = useState<"all" | "ungrouped" | "draft" | "gaps" | "framework_unquoted" | "effective" | "archived">("all");
  const [direction, setDirection] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [groupBy, setGroupBy] = useState<ContractGroupBy>("none");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [actionMenu, setActionMenu] = useState<{ contract: LegalContract; point: { x: number; y: number }; initialFocus: boolean } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const mainDocContractIds = useMemo(() => new Set(
    boot.documents
      .filter((doc) => doc.linkedType === "legal_contract" && doc.documentKind === "main_contract" && doc.isCurrent)
      .map((doc) => doc.linkedId),
  ), [boot.documents]);
  const hasContractGaps = useCallback((row: LegalContract) => {
    if (row.status === "archived" || row.status === "terminated") return false;
    const hasMain = mainDocContractIds.has(row.id);
    if (!hasMain) return true;
    const hasPricedLines = Boolean(row.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null));
    if (row.contractStructure === "framework") {
      return !hasPricedLines && !(row.executionBases ?? []).some((b) => b.entryStatus === "completed");
    }
    return !hasCompleteCommercialTerms(row) && !hasPricedLines;
  }, [mainDocContractIds]);
  const isFrameworkUnquoted = useCallback((row: LegalContract) => {
    if (row.contractStructure !== "framework" || row.status === "archived" || row.status === "terminated") return false;
    const hasPricedLines = Boolean(row.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null));
    return !hasPricedLines && !(row.executionBases ?? []).some((b) => b.entryStatus === "completed");
  }, []);
  useEffect(() => {
    if (scopedLinks.some((link) => link.id === selectedLinkId)) return;
    setSelectedLinkId(scopedLinks[0]?.id ?? "");
  }, [scopedLinks, selectedLinkId]);
  const rows = useMemo(() => scopedContracts.filter((row) => {
    const matchesQuick =
      quickFilter === "all" ? true
      : quickFilter === "ungrouped" ? !row.dealId && row.status !== "archived" && row.status !== "terminated"
      : quickFilter === "draft" ? row.status === "draft"
      : quickFilter === "gaps" ? hasContractGaps(row)
      : quickFilter === "framework_unquoted" ? isFrameworkUnquoted(row)
      : quickFilter === "effective" ? row.status === "effective"
      : row.status === "archived";
    return matchesQuick
      && (!deferred || `${row.contractNumber} ${row.title ?? ""} ${row.folioCode ?? ""} ${row.dealId ? labelOfDeal(boot.deals, row.dealId) : ""} ${labelOfContractProducts(boot.products, row, boot.deals)} ${contractPartyName(boot, row)} ${contractOwnEntityName(boot, row)}`.toLowerCase().includes(deferred))
      && (status === "all" || row.status === status)
      && (direction === "all" || row.direction === direction)
      && (projectFilter === "all" || row.dealId === projectFilter);
  }), [boot, deferred, direction, hasContractGaps, isFrameworkUnquoted, projectFilter, quickFilter, scopedContracts, status]);
  const groups = useMemo<ContractLedgerGroup[]>(() => {
    if (groupBy === "none") return [];
    const dealsById = new Map(boot.deals.map((deal) => [deal.id, deal]));
    const contractsById = new Map(scopedContracts.map((contract) => [contract.id, contract]));
    const visibleIds = new Set(rows.map((contract) => contract.id));
    if (groupBy === "relationship") {
      const linkedIds = new Set<string>();
      const relationshipGroups = scopedLinks.flatMap((link) => {
        const purchase = contractsById.get(link.purchaseContractId);
        const sale = contractsById.get(link.saleContractId);
        if (!purchase || !sale) return [];
        linkedIds.add(purchase.id);
        linkedIds.add(sale.id);
        const groupRows = [purchase, sale].filter((contract) => visibleIds.has(contract.id));
        return groupRows.length ? [{ key: `relationship:${link.id}`, label: `${purchase.contractNumber} ↔ ${sale.contractNumber}`, rows: groupRows }] : [];
      });
      const unboundRows = rows.filter((contract) => !linkedIds.has(contract.id));
      if (unboundRows.length) relationshipGroups.push({ key: "relationship:unbound", label: "尚未建立背靠背关系", rows: unboundRows });
      return relationshipGroups;
    }
    const partiesById = new Map(boot.parties.map((party) => [party.id, party]));
    const grouped = new Map<string, ContractLedgerGroup>();
    for (const contract of rows) {
      const deal = contract.dealId ? dealsById.get(contract.dealId) : undefined;
      if (groupBy === "product") {
        const productIds = contract.productIds?.length ? contract.productIds : deal?.productId ? [deal.productId] : [];
        const identities = productIds.length
          ? productIds.map((productId) => ({ key: productId, label: labelOfProduct(boot.products, productId) ?? "产品已不可见" }))
          : [{ key: "unbound", label: "未绑定产品" }];
        for (const identity of identities) {
          const key = `product:${identity.key}`;
          const current = grouped.get(key);
          if (current) current.rows.push(contract);
          else grouped.set(key, { key, label: identity.label, rows: [contract] });
        }
        continue;
      }
      const party = partiesById.get(contract.partyId);
      const identity = groupBy === "customer" && contract.direction === "sale"
        ? party?.customerGroupId
          ? { key: party.customerGroupId, label: party.customerGroupName ?? "集团资料不可见" }
          : { key: "sale-without-group", label: "主体未关联集团" }
        : groupBy === "customer"
        ? { key: deal?.customerGroupId ?? deal?.customerPartyId ?? "unbound", label: deal?.customerGroupName ?? deal?.customerName ?? "未绑定客户" }
        : { key: contract.ownEntityId, label: labelOfOwnEntity(boot.ownEntities, contract.ownEntityId) };
      const key = `${groupBy}:${identity.key}`;
      const current = grouped.get(key);
      if (current) current.rows.push(contract);
      else grouped.set(key, { key, label: identity.label, rows: [contract] });
    }
    return [...grouped.values()].sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
  }, [boot.deals, boot.ownEntities, boot.parties, boot.products, groupBy, rows, scopedContracts, scopedLinks]);
  const ledgerEntries = useMemo<ContractLedgerEntry[]>(() => groupBy === "none"
    ? rows.map((contract) => ({ kind: "contract" as const, key: contract.id, contract }))
    : groups.flatMap((group) => [
      { kind: "group" as const, group },
      ...(collapsedGroups.has(group.key) ? [] : group.rows.map((contract) => ({ kind: "contract" as const, key: `${group.key}:${contract.id}`, contract }))),
    ]), [collapsedGroups, groupBy, groups, rows]);
  const quickFilterCounts = useMemo(() => ({
    all: scopedContracts.length,
    ungrouped: scopedContracts.filter((row) => !row.dealId && row.status !== "archived" && row.status !== "terminated").length,
    draft: scopedContracts.filter((row) => row.status === "draft").length,
    gaps: scopedContracts.filter((row) => hasContractGaps(row)).length,
    framework_unquoted: scopedContracts.filter((row) => isFrameworkUnquoted(row)).length,
    effective: scopedContracts.filter((row) => row.status === "effective").length,
    archived: scopedContracts.filter((row) => row.status === "archived").length,
  }), [hasContractGaps, isFrameworkUnquoted, scopedContracts]);
  const toggleGroup = (key: string) => setCollapsedGroups((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const statusLabel: Record<LegalContract["status"], string> = { draft: "草稿", effective: "生效", terminated: "已终止", expired: "已到期", archived: "已归档" };
  const canOpenActions = boot.capabilities.manageContracts || boot.capabilities.uploadDocuments || boot.capabilities.settle;
  const closeActionMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) actionMenuAnchorRef.current = null;
    setActionMenu(null);
  }, []);
  const openActionMenu = (contract: LegalContract, anchor: HTMLElement, event?: ReactMouseEvent<HTMLElement>, initialFocus = false) => {
    if (!canOpenActions) return;
    if (actionMenu?.contract.id === contract.id) { closeActionMenu(); return; }
    const rect = anchor.getBoundingClientRect();
    const pointerX = event && event.clientX > 0 ? event.clientX : rect.left;
    const pointerY = event && event.clientY > 0 ? event.clientY : rect.bottom;
    actionMenuAnchorRef.current = anchor;
    setActionMenu({ contract, point: { x: pointerX, y: pointerY }, initialFocus });
  };
  const activateContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({
      title: "确认完成合同录入",
      message: `确定合同“${contract.contractNumber}”已经核对完成吗？`,
      impact: ["完成后合同进入正式台账，系统会生成首个执行依据。", "主件和商业条款不完整时不会完成。"],
      confirmLabel: "确认完成录入",
    });
    if (!confirmed) return;
    try { await richerApi.activateLegalContract(contract.id); notify("合同录入已完成", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const deleteContract = (contract: LegalContract) => { closeActionMenu(false); openDelete({ kind: "contracts", id: contract.id, name: contract.contractNumber }); };
  const archiveContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({ title: "确认归档合同", message: `确定归档合同“${contract.contractNumber}”吗？`, impact: ["合同、修订、订单和对账历史会完整保留。", "归档后不能新增订单或执行依据，需要时可恢复归档。"], confirmLabel: "确认归档" });
    if (!confirmed) return;
    try { await richerApi.deactivateLegalContract(contract.id); notify("合同已归档", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const restoreContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({ title: "确认恢复归档合同", message: `确定恢复合同“${contract.contractNumber}”吗？`, impact: ["合同将重新进入有效台账。", "恢复不会改写既有修订、附件或执行证据。"], confirmLabel: "确认恢复" });
    if (!confirmed) return;
    try { await richerApi.activateLegalContract(contract.id); notify("合同已恢复", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const actionMenuContract = actionMenu?.contract ?? null;
  const actionMenuEntryStatus = actionMenuContract?.entryStatus ?? (actionMenuContract?.status === "draft" ? "draft" : "completed");
  const actionMenuDeal = actionMenuContract ? boot.deals.find((deal) => deal.id === actionMenuContract.dealId) : undefined;
  const lifecycleLocked = Boolean(actionMenuDeal && actionMenuDeal.status !== "active");
  const actionMenuCanDelete = actionMenuContract ? ["draft", "effective", "archived"].includes(actionMenuContract.status) : false;
  const actionMenuMainDocument = actionMenuContract ? boot.documents.find((item) => item.linkedType === "legal_contract" && item.linkedId === actionMenuContract.id && item.documentKind === "main_contract" && item.isCurrent) : undefined;
  const actionMenuLinks = actionMenuContract ? scopedLinks.filter((link) => link.purchaseContractId === actionMenuContract.id || link.saleContractId === actionMenuContract.id) : [];
  const menu = <FloatingPopover
      anchorPoint={actionMenu?.point ?? { x: 0, y: 0 }}
      className="richer-contract-row-menu"
      contentRef={actionMenuRef}
      exclusiveGroup="richer-row-actions"
      id="richer-contract-row-menu"
      initialFocus={Boolean(actionMenu?.initialFocus)}
      label={actionMenuContract ? `合同 ${actionMenuContract.contractNumber} 操作` : "合同操作"}
      open={Boolean(actionMenuContract)}
      returnFocusRef={actionMenuAnchorRef}
      role="menu"
      width={400}
      onClose={closeActionMenu}
    >
      {actionMenuContract ? <>
      <div className="richer-contract-row-menu__header">
        <strong>合同操作</strong>
        <span>{actionMenuContract.direction === "purchase" ? "采购合同" : "销售合同"}，{statusLabel[actionMenuContract.status]}</span>
      </div>
      <div className="richer-contract-row-menu__actions">
        <Button role="menuitem" variant="secondary" onClick={() => { closeActionMenu(false); onOpen({ kind: "contractDetails", contract: actionMenuContract }); }}>查看合同详情</Button>
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractGroupAssign", contract }); }}>归组 / 调整合同组</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "otherCost", contract }); }}>记一笔合同费用</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractLines", contract }); }}>录报价 / 调价</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractLink", contract }); }}>建立背靠背关系</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractRevision", contract }); }}>{actionMenuEntryStatus === "draft" ? "编辑合同草稿" : "编辑正式合同"}</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status === "effective" && actionMenuEntryStatus === "completed" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "executionBasis", contract }); }}>新增独立执行依据</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status === "effective" && actionMenuEntryStatus === "completed" && (actionMenuContract.executionBases ?? []).some((basis) => basis.entryStatus === "completed") ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; const executionBasis = (actionMenuContract.executionBases ?? []).find((basis) => basis.entryStatus === "completed"); closeActionMenu(false); onOpen({ kind: "executionBasis", contract, executionBasis }); }}>从指定日期调整价格</Button> : null}
        {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "completed" && (actionMenuContract.legalEvents ?? []).length === 0 ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "legalEvent", contract }); }}>登记终止 / 解约</Button> : null}
        {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "completed" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractAmount", contract }); }}>登记合同额外金额</Button> : null}
        {!lifecycleLocked && boot.capabilities.uploadDocuments && (!actionMenuMainDocument || boot.capabilities.manageContracts) && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; const document = actionMenuMainDocument; closeActionMenu(false); onOpen(document ? { kind: "contractRevision", contract, document } : { kind: "contractFile", contract }); }}>{actionMenuMainDocument ? "更新正式合同文件" : "上传正式合同文件"}</Button> : null}
        {!lifecycleLocked && boot.capabilities.uploadDocuments ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "document", contract }); }}>上传订单、对账单及其他附件</Button> : null}
      </div>
      {actionMenuLinks.length ? <div className="richer-contract-row-menu__links">
        <strong>背靠背关系</strong>
        {actionMenuLinks.map((link) => {
          const counterpartId = actionMenuContract.direction === "purchase" ? link.saleContractId : link.purchaseContractId;
          const counterpart = boot.legalContracts.find((contract) => contract.id === counterpartId);
          return <div key={link.id}><span>{counterpart?.contractNumber ?? "对向合同"}</span>{!lifecycleLocked && boot.capabilities.manageContracts ? <Button role="menuitem" variant="danger" onClick={async () => {
            closeActionMenu(false);
            openDelete({ kind: "contractLinks", id: link.id, name: `${actionMenuContract.contractNumber} / ${counterpart?.contractNumber ?? "对向合同"}` });
          }}>解除关系</Button> : null}</div>;
        })}
      </div> : null}
      <div className="richer-contract-row-menu__lifecycle">
        <strong>合同状态</strong>
        {lifecycleLocked ? <p>所属业务已归档，合同只读。</p> : actionMenuContract.status === "terminated" ? <p>终止或解约合同属于法律历史，不能删除。</p> : actionMenuEntryStatus === "draft" ? <p>草稿可直接编辑；没有财务证据时可以删除。</p> : <p>正式合同可归档并保留历史；没有财务证据时也可永久删除。</p>}
        {!lifecycleLocked && !boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <p>完成合同录入由财务或管理员操作。</p> : null}
        <div>
          {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <Button role="menuitem" variant="primary" onClick={() => void activateContract(actionMenuContract)}>完成合同录入</Button> : null}
          {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "effective" ? <Button icon={<Archive size={15} />} role="menuitem" variant="secondary" onClick={() => void archiveContract(actionMenuContract)}>归档合同</Button> : null}
          {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "archived" ? <Button icon={<RefreshCw size={15} />} role="menuitem" variant="secondary" onClick={() => void restoreContract(actionMenuContract)}>恢复归档合同</Button> : null}
          {!lifecycleLocked && actionMenuCanDelete && boot.capabilities.manageContracts ? <Button icon={<Trash2 size={15} />} role="menuitem" variant="danger" onClick={() => void deleteContract(actionMenuContract)}>删除合同</Button> : null}
        </div>
      </div>
      </> : null}
    </FloatingPopover>;
  const canCreateContract = Boolean(deal && deal.status === "active" && boot.capabilities.manageContracts);
  const viewSwitch = deal ? (
    <SegmentedControl
      ariaLabel={deal ? "当前业务合同视图" : "合同台账视图"}
      mode="group"
      options={[
        { value: "calendar", label: <><CalendarRange aria-hidden="true" size={15} /><span>价格时间轴</span></> },
        { value: "ledger", label: <><List aria-hidden="true" size={15} /><span>{deal ? "合同清单" : "明细台账"}</span></> },
      ]}
      value={viewMode}
      onChange={(next) => onViewModeChange(next as ContractViewMode)}
    />
  ) : null;
  if (deal) {
    const closure = deal.contractClosureStatus;
    const executablePurchase = scopedContracts.find((contract) => contract.direction === "purchase" && contract.executionStatus === "executable");
    const directionNextAction = (direction: "purchase" | "sale") => {
      const directionLabel = direction === "purchase" ? "采购" : "销售";
      const contracts = scopedContracts.filter((contract) => contract.direction === direction && contract.status !== "archived" && contract.status !== "terminated" && contract.status !== "expired");
      const completed = contracts.filter((contract) => contract.entryStatus === "completed" && contract.status === "effective");
      const withoutMainDocument = completed.find((contract) => !boot.documents.some((document) => document.linkedType === "legal_contract" && document.linkedId === contract.id && document.documentKind === "main_contract" && document.isCurrent));
      if (withoutMainDocument) return { label: `上传${directionLabel}正式合同`, run: () => onOpen({ kind: "contractFile" as const, contract: withoutMainDocument }) };
      const withoutBasis = completed.find((contract) => contract.executionStatus === "no_basis");
      if (withoutBasis) return { label: `新增${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutBasis }) };
      const withoutCurrentPrice = completed.find((contract) => contract.executionStatus === "no_current_price");
      if (withoutCurrentPrice) {
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        const currentBasis = (withoutCurrentPrice.executionBases ?? []).find((basis) => basis.entryStatus === "completed" && (!basis.validFrom || basis.validFrom <= today) && (!basis.validTo || basis.validTo >= today) && (basis.remainingQuantity === null || Number(basis.remainingQuantity) > 0));
        if (currentBasis) return { label: `补充${directionLabel}当前价格`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutCurrentPrice, executionBasis: currentBasis }) };
        return { label: `新增${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutCurrentPrice }) };
      }
      const exhausted = completed.find((contract) => contract.executionStatus === "quantity_exhausted");
      if (exhausted) return { label: `补充${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: exhausted }) };
      const draft = contracts.find((contract) => contract.entryStatus === "draft" || contract.status === "draft");
      if (draft) return { label: `完善${directionLabel}合同`, run: () => onOpen({ kind: "contractRevision" as const, contract: draft }) };
      return null;
    };
    const primaryAction = canCreateContract ? (() => {
      if (closure?.directions.purchase.status === "missing") return { label: "新增采购合同", run: () => onOpen({ kind: "legalContract" as const, deal, contractDirection: "purchase" as const }) };
      if (closure?.directions.sale.status === "missing") return { label: "新增销售合同", run: () => onOpen({ kind: "legalContract" as const, deal, contractDirection: "sale" as const }) };
      if (closure?.directions.purchase.status === "recorded_not_currently_usable") {
        const action = directionNextAction("purchase");
        if (action) return action;
      }
      if (closure?.directions.sale.status === "recorded_not_currently_usable") {
        const action = directionNextAction("sale");
        if (action) return action;
      }
      if (closure?.directions.purchase.status === "currently_usable" && closure.directions.sale.status === "currently_usable" && closure.relationship === "unlinked" && executablePurchase) return { label: "建立背靠背关系", run: () => onOpen({ kind: "contractLink" as const, contract: executablePurchase, requireExecutableCounterpart: true }) };
      return { label: "新增合同", run: () => onOpen({ kind: "legalContract" as const, deal }) };
    })() : null;
    return <Stack>
      <section className="richer-scoped-contracts" aria-labelledby="richer-scoped-contracts-title">
        <header className="richer-scoped-contracts__header"><div><h2 id="richer-scoped-contracts-title">当前业务合同</h2></div>{primaryAction ? <Button icon={primaryAction.label.startsWith("新增") ? <Plus size={15} /> : <ArrowRight size={15} />} variant="primary" onClick={primaryAction.run}>{primaryAction.label}</Button> : null}</header>
        <div className="richer-scoped-contracts__toolbar">{viewSwitch}{onNavigateToGlobalLedger ? <TextAction onClick={onNavigateToGlobalLedger}>跨业务查询全部合同</TextAction> : null}</div>
        <ContractClosureSummary status={deal.contractClosureStatus} />
        {viewMode === "calendar" ? <ContractPriceCalendar boot={scopedBoot} selectedLinkId={selectedLinkId} onSelectLink={setSelectedLinkId} onOpen={onOpen} /> : <>
          <div className="richer-scoped-contracts__filters"><ChoiceSelectControl label="状态" options={[{ value: "all", label: "全部状态" }, { value: "draft", label: "草稿" }, { value: "effective", label: "生效" }, { value: "terminated", label: "已终止" }, { value: "expired", label: "已到期" }, { value: "archived", label: "已归档" }]} selectedValues={[status]} onSelectedValuesChange={(values) => setStatus(values[0] ?? "all")} sortOptions={false} /><ChoiceSelectControl label="方向" options={[{ value: "all", label: "全部方向" }, { value: "purchase", label: "采购合同" }, { value: "sale", label: "销售合同" }]} selectedValues={[direction]} onSelectedValuesChange={(values) => setDirection(values[0] ?? "all")} sortOptions={false} /></div>
          {rows.length ? <BusinessContractPairs boot={scopedBoot} onOpen={onOpen} contracts={rows} canOpenActions={canOpenActions} activeContractId={actionMenu?.contract.id} onOpenActions={openActionMenu} /> : <EmptyState title={scopedContracts.length ? "没有匹配的合同" : "当前业务暂无合同"} message={scopedContracts.length ? "调整筛选条件。" : "新增采购或销售合同后，可建立背靠背关系。"} />}
          {menu}
        </>}
      </section>
      {confirmDialog}
    </Stack>;
  }
  const viewActions = <div className="richer-header-tools">{viewSwitch}</div>;
  return (
    <Stack>
      <Panel title={deal ? "当前项目合同" : "合同列表"} actions={viewActions}>
        {viewMode === "calendar" ? <ContractPriceCalendar boot={scopedBoot} selectedLinkId={selectedLinkId} onSelectLink={setSelectedLinkId} onOpen={onOpen} /> : <>
        {!deal ? (
          <div className="richer-dimension-tabs" role="tablist" aria-label="合同快捷筛选" style={{ marginBottom: 12 }}>
            {([
              ["all", `全部（${quickFilterCounts.all}）`],
              ["ungrouped", `未归组（${quickFilterCounts.ungrouped}）`],
              ["draft", `待核对（${quickFilterCounts.draft}）`],
              ["gaps", `有缺口（${quickFilterCounts.gaps}）`],
              ["framework_unquoted", `框架待补报价（${quickFilterCounts.framework_unquoted}）`],
              ["effective", `已生效（${quickFilterCounts.effective}）`],
              ["archived", `已归档（${quickFilterCounts.archived}）`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={quickFilter === key}
                className={quickFilter === key ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setQuickFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <TableToolbar label="筛选合同" summary={`${rows.length} 份合同`} onReset={query || status !== "all" || quickFilter !== "all" || direction !== "all" || projectFilter !== "all" ? () => { setQuery(""); setStatus("all"); setQuickFilter("all"); setDirection("all"); setProjectFilter("all") } : undefined}>
          {!deal ? <SearchField ariaLabel="搜索合同" placeholder="搜索合同号、Folio 编号、项目或相对方" value={query} onValueChange={setQuery} /> : null}
          {!deal ? <ChoiceSelectControl label="分组方式" options={CONTRACT_GROUP_OPTIONS} selectedValues={[groupBy]} onSelectedValuesChange={(values) => setGroupBy((values[0] as ContractGroupBy) ?? "none")} sortOptions={false} /> : null}
        </TableToolbar>
        <Table className="richer-contract-table" label={deal ? "当前项目合同" : "合同管理"}>
          <thead><tr>
            <th>合同编号 / Folio</th>
            {!deal ? (
              <th>
                <TableFilterHeader
                  active={projectFilter !== "all"}
                  filter={
                    <TableFilterOptions
                      allLabel="全部业务项目"
                      label="业务项目"
                      options={dealProjectFilterOptions(boot)}
                      sortOptions={false}
                      value={projectFilter === "all" ? "" : projectFilter}
                      onChange={(value) => setProjectFilter(value || "all")}
                    />
                  }
                  label="所属业务项目"
                />
              </th>
            ) : null}
            <th>我方抬头 / 相对方</th>
            <th>
              <TableFilterHeader
                active={direction !== "all"}
                filter={
                  <TableFilterOptions
                    allLabel="全部方向"
                    label="方向"
                    options={[{ value: "purchase", label: "采购合同" }, { value: "sale", label: "销售合同" }]}
                    sortOptions={false}
                    value={direction === "all" ? "" : direction}
                    onChange={(value) => setDirection(value || "all")}
                  />
                }
                label="方向"
              />
            </th>
            <th>采销关系</th>
            <th>合同条款 / 报价行</th>
            <th>履行区间</th>
            <th>
              <TableFilterHeader
                active={status !== "all"}
                filter={
                  <TableFilterOptions
                    allLabel="全部状态"
                    label="状态"
                    options={[
                      { value: "draft", label: "草稿" },
                      { value: "effective", label: "生效" },
                      { value: "terminated", label: "已终止" },
                      { value: "expired", label: "已到期" },
                      { value: "archived", label: "已归档" },
                    ]}
                    sortOptions={false}
                    value={status === "all" ? "" : status}
                    onChange={(value) => setStatus(value || "all")}
                  />
                }
                filterAriaLabel={status !== "all" ? "状态筛选，已筛选" : "状态筛选"}
                label="录入 / 法律 / 执行"
              />
            </th>
            <th>资料与修订</th>
          </tr></thead>
          <tbody>{rows.length === 0 ? <TableEmptyState colSpan={deal ? 8 : 9} title={scopedContracts.length ? "没有匹配的合同" : deal ? "当前业务暂无合同" : "暂无合同"} message={scopedContracts.length ? "调整筛选条件。" : "新增采购或销售合同后，可建立背靠背关系。"} /> : ledgerEntries.map((entry) => {
            if (entry.kind === "group") {
              const collapsed = collapsedGroups.has(entry.group.key);
              return <tr className="richer-contract-group-row" key={entry.group.key}><td colSpan={deal ? 8 : 9}><button aria-expanded={!collapsed} aria-label={`${collapsed ? "展开" : "收起"}${entry.group.label}分组`} type="button" onClick={() => toggleGroup(entry.group.key)}>{collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}<strong>{entry.group.label}</strong><span>{entry.group.rows.length} 份合同</span></button></td></tr>;
            }
            const row = entry.contract;
            const documents = boot.documents.filter((item) => item.linkedType === "legal_contract" && item.linkedId === row.id);
            const currentMain = documents.find((item) => item.documentKind === "main_contract" && item.isCurrent);
            const completeCommercialTerms = hasCompleteCommercialTerms(row);
            const contractStructure = row.contractStructure === "framework" ? "框架合同" : "完整合同";
            const entryStatus = row.entryStatus ?? (row.status === "draft" ? "draft" : "completed");
            const dateStatus = row.dateStatus ?? (row.status === "effective" ? "active" : row.status === "expired" ? "expired" : row.status === "terminated" ? "terminated" : "active");
            const executionStatus = row.executionStatus ?? (row.status === "effective" ? "executable" : "stopped");
            const readiness = entryStatus !== "draft"
              ? { label: CONTRACT_EXECUTION_STATUS_LABELS[executionStatus], tone: executionStatus === "executable" ? "positive" as const : executionStatus === "stopped" ? "neutral" as const : "warning" as const }
              : !currentMain
                ? { label: "缺正式合同文件", tone: "critical" as const }
                : !completeCommercialTerms
                  ? { label: "待补商业条款", tone: "warning" as const }
                  : { label: "待财务启用", tone: "warning" as const };
            const unboundDocuments = documents.filter((document) => !document.contractRevisionId);
            const links = boot.contractLinks.filter((link) => link.purchaseContractId === row.id || link.saleContractId === row.id);
            return <tr
              aria-controls={actionMenu?.contract.id === row.id ? "richer-contract-row-menu" : undefined}
              aria-expanded={canOpenActions ? actionMenu?.contract.id === row.id : undefined}
              aria-haspopup={canOpenActions ? "menu" : undefined}
              aria-label={canOpenActions ? `打开合同 ${row.contractNumber} 操作` : undefined}
              className="richer-contract-ledger-row"
              data-actionable={canOpenActions ? true : undefined}
              data-menu-open={actionMenu?.contract.id === row.id ? true : undefined}
              key={entry.key}
              onClick={canOpenActions ? (event) => {
                if ((event.target as HTMLElement).closest("button, a, input, summary, details")) return;
                if (window.getSelection()?.toString().trim()) return;
                openActionMenu(row, event.currentTarget, event);
              } : undefined}
              onKeyDown={canOpenActions ? (event) => {
                if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                openActionMenu(row, event.currentTarget, undefined, true);
              } : undefined}
              tabIndex={canOpenActions ? 0 : undefined}
            >
              <td>
                <span className="richer-contract-number-cell">
                  <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: row })}>
                    <strong>{row.contractNumber}</strong>
                  </TextAction>
                  {row.contractNumber ? <CopyButton label={`复制合同号 ${row.contractNumber}`} value={row.contractNumber} /> : null}
                </span>
                {row.folioCode ? (
                  <div>
                    {onOpenFolioContract ? (
                      <TextAction onClick={() => onOpenFolioContract({ recordId: row.folioContractId, code: row.folioCode })}>
                        {row.folioCode}
                      </TextAction>
                    ) : onNavigate ? (
                      <TextAction onClick={() => onNavigate("folioContracts")}>
                        {row.folioCode}
                      </TextAction>
                    ) : (
                      <span className="richer-cell-muted">{row.folioCode}</span>
                    )}
                  </div>
                ) : null}
                <span className="richer-cell-muted">更新于 {formatBusinessDate(row.updatedAt)}</span>
              </td>
              {!deal ? <td>{(() => { const rowDeal = row.dealId ? boot.deals.find((item) => item.id === row.dealId) : undefined; return rowDeal ? <>{dealBusinessPath(boot, rowDeal)}<br /><TextAction onClick={() => onNavigateToBusinessDeal(rowDeal, "contracts")}>进入项目</TextAction><br /><span className="richer-cell-muted">产品：{labelOfContractProducts(boot.products, row, boot.deals)}</span></> : row.dealId ? labelOfDeal(boot.deals, row.dealId) : <span className="richer-cell-muted">未关联业务项目</span>; })()}</td> : null}
              <td>{contractOwnEntityName(boot, row)}<br /><span className="richer-cell-muted">{contractPartyName(boot, row)}</span></td>
              <td>{row.direction === "purchase" ? "采购合同" : "销售合同"}</td>
              <td>{links.length ? <ul className="richer-evidence-list">{links.map((link) => {
                const counterpartId = row.direction === "purchase" ? link.saleContractId : link.purchaseContractId;
                const counterpart = boot.legalContracts.find((contract) => contract.id === counterpartId);
                return <li key={link.id}><strong>{counterpart?.contractNumber ?? "合同已不可见"}</strong></li>;
              })}</ul> : <span className="richer-cell-muted">尚未关联</span>}</td>
              <td>
                <Status tone={row.contractStructure === "framework" ? "warning" : "neutral"}>{contractStructure}</Status>
                <br />
                {row.lines?.length ? (
                  <>
                    <span>{row.lines.length} 条产品报价行</span>
                    <br />
                    <span className="richer-cell-muted">
                      {row.lines.slice(0, 2).map((line) => `${labelOfProduct(boot.products, line.productId) ?? "产品"} ${line.unitPrice ? formatAmount(line.unitPrice, row.currency ?? "CNY") : line.totalAmount ? formatAmount(line.totalAmount, row.currency ?? "CNY") : "待报价"}`).join("；")}
                      {row.lines.length > 2 ? ` 等 ${row.lines.length} 项` : ""}
                    </span>
                  </>
                ) : row.quantity ? (
                  <>
                    {row.pricingMode === "total_amount" ? `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""}，总价 ${formatAmount(row.totalAmount, row.currency ?? "CNY")}` : `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""} × ${formatAmount(row.unitPrice, row.currency ?? "CNY")}`}
                    <br />
                    <span className="richer-cell-muted">增值税率 {row.taxRate ? `${row.taxRate}%` : "—"}，{row.direction === "purchase" ? "付款账期" : "回款账期"} {row.paymentDays ?? "—"} 天，{row.priceBasis === "delivered" ? "到货价" : row.priceBasis === "ex_works" ? "出厂价" : "—"}</span>
                  </>
                ) : (
                  <span className="richer-cell-muted">待补报价</span>
                )}
              </td>
              <td>{row.executionStartDate || "—"} 至 {row.executionEndDate || "—"}</td>
              <td><Status tone={entryStatus === "completed" ? "positive" : "warning"}>{CONTRACT_ENTRY_STATUS_LABELS[entryStatus]}</Status><br /><Status tone={dateStatus === "active" ? "positive" : dateStatus === "pending" ? "warning" : "neutral"}>{CONTRACT_DATE_STATUS_LABELS[dateStatus]}</Status><br /><Status tone={readiness.tone}>{readiness.label}</Status>{row.scheduledLegalEvent ? <><br /><span className="richer-cell-muted">{row.scheduledLegalEvent.lastExecutableDate} 后停止</span></> : null}</td>
              <td><details><summary>资料链，合同 v{row.currentRevision}，{documents.length} 份资料</summary><ol className="richer-evidence-list richer-contract-evidence-chain">{row.revisions.map((revision) => {
                const revisionDocuments = documents.filter((document) => document.contractRevisionId === revision.id);
                return <li key={revision.id}><strong>v{revision.revisionNumber}，{revision.changeReason || "合同修订"}</strong><span>，{formatBusinessDate(revision.createdAt)}</span>{revisionDocuments.length ? <ul>{revisionDocuments.map((document) => <li key={document.id}><button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>{document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"}，关联合同 v{revision.revisionNumber}，{document.fileName}{document.isCurrent ? "（当前）" : ""}</button></li>)}</ul> : <div className="richer-cell-muted">本修订暂无关联文件</div>}</li>;
              })}{unboundDocuments.length ? <li><strong>未绑定修订的历史资料</strong><ul>{unboundDocuments.map((document) => <li key={document.id}><button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>{document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"}，未绑定合同修订，{document.fileName}{document.isCurrent ? "（当前）" : ""}</button></li>)}</ul></li> : null}{(row.executionBases ?? []).length ? <li><strong>执行依据</strong><ul>{(row.executionBases ?? []).map((basis) => <li key={basis.id}>{basis.basisNumber}，{basis.entryStatus === "draft" ? "草稿" : basis.entryStatus === "applied" ? "已形成价格变更" : `剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}`}，{basis.priceIntervals.length} 个价格区间</li>)}</ul></li> : null}{(row.amountItems ?? []).length ? <li><strong>额外金额</strong><ul>{(row.amountItems ?? []).map((item) => <li key={item.id}>{item.reason}，{formatAmount(item.amount, item.currency)}，{item.status}</li>)}</ul></li> : null}</ol></details></td>
            </tr>;
          })}</tbody>
        </Table>
        {menu}
        </>}
        {deal && onNavigateToGlobalLedger ? <PageActions><Button onClick={onNavigateToGlobalLedger}>跨业务查询全部合同</Button></PageActions> : null}
      </Panel>
      {confirmDialog}
    </Stack>
  );
}
