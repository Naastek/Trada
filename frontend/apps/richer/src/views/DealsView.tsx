import { folioReferenceLabel } from '../folioReferenceLabel'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react"
import { Archive, Trash2 } from "lucide-react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, TextAction } from "@trada/ui/controls"
import { FloatingPopover } from "@trada/ui/floating"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { TableEmptyState } from "@trada/ui/table"
import { richerApi, type Bootstrap, type FullCycleProjectionRow, type PortfolioHealthRow, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { useDeleteResolution } from "../deleteContext"
import { businessSituationSummaryItems } from "../summaryItems"
import { type BusinessLedgerView, type ContractViewMode, type View, type GlobalLedgerTab, replaceBusinessMapLocation, labelOfOwner, errorMessage, labelOfParty, dealDisplayName, formatQuantity, formatAmount, formatPercent } from "../workspaceModel";
import { Status, Table, BusinessCashOccupationCell } from "../components/WorkspacePrimitives";
import { BusinessMapView } from "./BusinessMapView"

export function DealsView({
  boot,
  ledgerView,
  contractViewMode,
  onLedgerViewChange,
  onContractViewModeChange,
  onNavigate,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  ledgerView: BusinessLedgerView;
  contractViewMode: ContractViewMode;
  onLedgerViewChange: (view: BusinessLedgerView) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onNavigate: (view: View) => void;
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void;
  onBusinessMapDealSelectedChange: (selected: boolean) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const [layout, setLayout] = useState(() => new URLSearchParams(window.location.search).get("layout") === "ledger" ? "ledger" : "tree");
  const useBusinessMap = boot.businessPortfoliosSupported && layout === "tree";
  useEffect(() => {
    if (!useBusinessMap) onBusinessMapDealSelectedChange(false);
  }, [onBusinessMapDealSelectedChange, useBusinessMap]);
  if (useBusinessMap) return <BusinessMapView boot={boot} contractViewMode={contractViewMode} onContractViewModeChange={onContractViewModeChange} onOpen={onOpen} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onReload={onReload} onSwitchToLedger={() => { const params = new URLSearchParams(window.location.search); params.set("layout", "ledger"); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`); setLayout("ledger"); }} />;
  return <BusinessLedgerLayout boot={boot} ledgerView={ledgerView} onLedgerViewChange={onLedgerViewChange} onNavigate={onNavigate} onOpen={onOpen} onReload={onReload} onSwitchToMap={(deal) => { if (deal) replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "__unclassified__", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" }); const params = new URLSearchParams(window.location.search); params.set("layout", "tree"); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`); setLayout("tree"); }} />;
}

function BusinessLedgerLayout({
  boot,
  ledgerView,
  onLedgerViewChange,
  onNavigate,
  onOpen,
  onReload,
  onSwitchToMap,
}: {
  boot: Bootstrap;
  ledgerView: BusinessLedgerView;
  onLedgerViewChange: (view: BusinessLedgerView) => void;
  onNavigate: (view: View) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
  onSwitchToMap: (deal?: TradeDeal) => void;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const rows = boot.deals.filter(
    (row) =>
      !deferredQuery ||
      `${row.code} ${row.customerGroupName ?? row.customerName ?? "历史业务未绑定客户集团"} ${row.productName ?? ""} ${row.category} ${labelOfOwner(boot, row.ownerAuthUserId)}`
        .toLowerCase()
        .includes(deferredQuery),
  );
  return (
    <Stack>
      {boot.businessPortfoliosSupported ? <div className="richer-ledger-map-switch"><TextAction onClick={() => onSwitchToMap()}>切换到业务地图</TextAction></div> : null}
      <BusinessSituationSummary boot={boot} deals={rows} ledgerView={ledgerView} />
      <BusinessAnalysisPanel
        onOpenBusiness={onSwitchToMap}
        boot={boot}
        deals={rows}
        ledgerView={ledgerView}
        query={query}
        onNavigate={onNavigate}
        onOpen={onOpen}
        onReload={onReload}
        onQueryChange={setQuery}
        onLedgerViewChange={onLedgerViewChange}
      />
    </Stack>
  );
}

function BusinessSituationSummary({ boot, deals, ledgerView }: { boot: Bootstrap; deals: TradeDeal[]; ledgerView: "current" | "full_cycle" }) {
  return (
    <DynamicSummary
      preferenceKey={`business-ledger-${ledgerView}`}
      title="业务情况摘要"
      scopeLabel={`${deals.length} 笔业务 · ${ledgerView === "current" ? "已登记订单预计" : "合同全周期预计"}`}
      items={businessSituationSummaryItems(boot, deals, ledgerView)}
      defaultVisibleCount={5}
    />
  );
}

function BusinessAnalysisPanel({
  boot,
  deals,
  ledgerView,
  query,
  onNavigate,
  onOpenBusiness,
  onOpen,
  onReload,
  onQueryChange,
  onLedgerViewChange,
}: {
  boot: Bootstrap;
  deals: TradeDeal[];
  ledgerView: "current" | "full_cycle";
  query: string;
  onNavigate: (view: View) => void;
  onOpenBusiness: (deal: TradeDeal) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
  onQueryChange: (value: string) => void;
  onLedgerViewChange: (value: "current" | "full_cycle") => void;
}) {
  const openDelete = useDeleteResolution();
  const [actionMenu, setActionMenu] = useState<{
    deal: TradeDeal;
    point: { x: number; y: number };
    initialFocus: boolean;
  } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  const currentByDeal = useMemo(() => {
    const grouped = new Map<string, PortfolioHealthRow[]>();
    for (const item of boot.reporting.portfolio) grouped.set(item.dealId, [...(grouped.get(item.dealId) ?? []), item]);
    return grouped;
  }, [boot.reporting.portfolio]);
  const fullCycleByDeal = useMemo(() => {
    const grouped = new Map<string, FullCycleProjectionRow[]>();
    for (const item of boot.reporting.fullCyclePortfolio ?? []) grouped.set(item.dealId, [...(grouped.get(item.dealId) ?? []), item]);
    return grouped;
  }, [boot.reporting.fullCyclePortfolio]);
  const currentRows = deals.flatMap<{ deal: TradeDeal; analysis: PortfolioHealthRow | null }>((deal) => {
    const analyses = currentByDeal.get(deal.id) ?? [];
    return analyses.length > 0
      ? analyses.map((analysis) => ({ deal, analysis }))
      : [{ deal, analysis: null }];
  });
  const fullCycleRows = deals.flatMap<{ deal: TradeDeal; analysis: FullCycleProjectionRow | null }>((deal) => {
    const analyses = fullCycleByDeal.get(deal.id) ?? [];
    return analyses.length > 0 ? analyses.map((analysis) => ({ deal, analysis })) : [{ deal, analysis: null }];
  });
  const healthLabel = { healthy: "健康", thin: "薄利", loss: "亏损" } as const;
  const canCreateContract = (deal: TradeDeal) => deal.status === "active" && boot.capabilities.manageContracts;
  const canManageBusiness = boot.capabilities.createDeals;
  const canEditBusiness = (deal: TradeDeal) => deal.status === "active" && canManageBusiness;
  const contractsForDeal = (deal: TradeDeal) => boot.legalContracts.filter((contract) => contract.dealId === deal.id);
  const canOpenActions = (deal: TradeDeal) => canCreateContract(deal) || canManageBusiness || contractsForDeal(deal).length > 0;
  const closeActionMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) actionMenuAnchorRef.current = null;
    setActionMenu(null);
  }, []);
  const openActionMenu = (
    deal: TradeDeal,
    anchor: HTMLElement,
    event?: ReactMouseEvent<HTMLElement>,
    initialFocus = false,
  ) => {
    if (!canOpenActions(deal)) return;
    if (actionMenu?.deal.id === deal.id) {
      closeActionMenu();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const pointerX = event && event.clientX > 0 ? event.clientX : rect.left;
    const pointerY = event && event.clientY > 0 ? event.clientY : rect.bottom;
    actionMenuAnchorRef.current = anchor;
    setActionMenu({ deal, point: { x: pointerX, y: pointerY }, initialFocus });
  };
  const archiveBusiness = async (deal: TradeDeal) => {
    closeActionMenu(false);
    const confirmed = await confirm({
      title: "确认归档业务",
      message: `确定归档业务“${deal.code}”吗？`,
      impact: ["合同、订单、对账和文件会完整保留。", "归档后业务只读，不能再新增合同、订单或修改业务资料。"],
      confirmLabel: "确认归档",
    });
    if (!confirmed) return;
    try {
      await richerApi.archiveDeal(deal.id);
      notify("业务已归档", "success");
      onReload();
    } catch (cause) {
      notify(errorMessage(cause), "error");
    }
  };
  const deleteBusiness = (deal: TradeDeal) => { closeActionMenu(false); openDelete({ kind: "deals", id: deal.id, name: deal.code }); };
  const actionMenuContracts = actionMenu ? contractsForDeal(actionMenu.deal) : [];
  const menu = <FloatingPopover
      anchorPoint={actionMenu?.point ?? { x: 0, y: 0 }}
      className="richer-business-row-menu"
      contentRef={actionMenuRef}
      exclusiveGroup="richer-row-actions"
      id="richer-business-row-menu"
      initialFocus={Boolean(actionMenu?.initialFocus)}
      label={actionMenu ? `业务 ${actionMenu.deal.code} 操作` : "业务操作"}
      open={Boolean(actionMenu)}
      returnFocusRef={actionMenuAnchorRef}
      role="menu"
      width={380}
      onClose={closeActionMenu}
    >
      {actionMenu ? <>
      <div className="richer-business-row-menu__header">
        <strong>业务操作</strong>
      </div>
      <div className="richer-business-row-menu__actions">
        {canCreateContract(actionMenu.deal) ? (
          <Button role="menuitem" variant="secondary" onClick={() => { const deal = actionMenu.deal; closeActionMenu(false); onOpen({ kind: "legalContract", deal }); }}>
            新建合同
          </Button>
        ) : null}
        {canEditBusiness(actionMenu.deal) ? (
          <Button role="menuitem" variant="secondary" onClick={() => { const deal = actionMenu.deal; closeActionMenu(false); onOpen({ kind: "dealEdit", deal }); }}>
            编辑业务
          </Button>
        ) : null}
      </div>
      <div className="richer-business-row-menu__contracts">
        <strong>合同列表 · {actionMenuContracts.length} 份</strong>
        {actionMenuContracts.length ? (
          <div className="richer-business-row-menu__contract-list">
            {actionMenuContracts.map((contract) => (
              <Button
                aria-label={`查看${contract.direction === "purchase" ? "采购" : "销售"}合同 ${contract.contractNumber}`}
                className="richer-business-row-menu__contract"
                key={contract.id}
                role="menuitem"
                variant="secondary"
                onClick={() => { closeActionMenu(false); onNavigate("globalLedger"); }}
              >
                <span>
                  <strong>{contract.direction === "purchase" ? "采购合同" : "销售合同"} · {contract.contractNumber}</strong>
                  <small>{folioReferenceLabel(contract.revisions.find((item) => item.revisionNumber === contract.currentRevision)?.folioReferences, 'parties', contract.partyId) ?? labelOfParty(boot.parties, contract.partyId)}</small>
                </span>
                <Status tone={contract.status === "effective" ? "positive" : contract.status === "draft" ? "warning" : "neutral"}>
                  {contract.status === "effective" ? "已生效" : contract.status === "draft" ? "草稿" : contract.status === "expired" ? "已到期" : contract.status === "archived" ? "已归档" : "已终止"}
                </Status>
              </Button>
            ))}
          </div>
        ) : <p>该业务暂无合同</p>}
      </div>
      {canManageBusiness ? (
        <div className="richer-business-row-menu__lifecycle">
          <strong>业务状态</strong>
          {actionMenu.deal.status === "active" ? (
            <>
              <p>归档保留全部历史；删除仅适用于误建的空业务。</p>
              <div>
                <Button icon={<Archive size={15} />} role="menuitem" variant="secondary" onClick={() => void archiveBusiness(actionMenu.deal)}>归档业务</Button>
                <Button icon={<Trash2 size={15} />} role="menuitem" variant="danger" onClick={() => void deleteBusiness(actionMenu.deal)}>删除业务</Button>
              </div>
            </>
          ) : <p>已归档，只读。</p>}
        </div>
      ) : null}
      </> : null}
    </FloatingPopover>;
  return (
    <>
    <Panel
      title="经营汇总"
      titleHint={ledgerView === "current" ? "按具体业务汇总已登记订单形成的经营结果；合同、订单和对账明细请到全局台账查询。" : "按具体业务汇总生效采销合同形成的全周期预计；合同、订单和对账明细请到全局台账查询。"}
      actions={
        <div className="richer-header-tools">
          <div className="richer-view-switch" role="group" aria-label="经营汇总口径">
            <Button aria-pressed={ledgerView === "current"} variant={ledgerView === "current" ? "primary" : "secondary"} onClick={() => onLedgerViewChange("current")}>当前进度</Button>
            <Button aria-pressed={ledgerView === "full_cycle"} variant={ledgerView === "full_cycle" ? "primary" : "secondary"} onClick={() => onLedgerViewChange("full_cycle")}>全周期预计</Button>
          </div>
          <SearchField
            ariaLabel="搜索经营汇总"
            placeholder="搜索客户、编码、品名或负责人"
            value={query}
            onValueChange={onQueryChange}
          />
        </div>
      }
    >
      <p className="richer-ledger-description">{ledgerView === "current" ? "当前进度：已登记订单的预计收入、成本、利润与现金占用，不等同于已核实利润。" : "全周期预计：生效采销合同和执行依据覆盖范围内的预估；缺失证据会明确标注。"} 每行是一笔具体业务，可打开业务工作区继续核对。不同币种、单位分开列示。</p>
      {ledgerView === "current" ? <Table className="richer-analysis-table" label="业务当前进度">
        <thead>
          <tr>
            <th>业务</th>
            <th>已执行数量</th>
            <th>已执行预估收入</th>
            <th>已执行成本构成</th>
            <th>单位利差</th>
            <th>当前预估经营毛利</th>
            <th>当前预计最大资金占用</th>
            <th>毛利率</th>
          </tr>
        </thead>
        <tbody>
          {currentRows.length === 0 ? (
            <TableEmptyState
              colSpan={8}
              title={query ? "没有匹配的业务" : "经营汇总暂无记录"}
              message={query ? "调整搜索条件。" : "新增业务；登记订单后显示经营结果。"}
            />
          ) : currentRows.map(({ deal, analysis }) => {
            return (
              <tr
                aria-controls={actionMenu?.deal.id === deal.id ? "richer-business-row-menu" : undefined}
                aria-expanded={canOpenActions(deal) ? actionMenu?.deal.id === deal.id : undefined}
                aria-haspopup={canOpenActions(deal) ? "menu" : undefined}
                aria-label={canOpenActions(deal) ? `业务 ${deal.code} 操作` : undefined}
                className="richer-business-analysis-row"
                data-actionable={canOpenActions(deal) ? true : undefined}
                data-menu-open={actionMenu?.deal.id === deal.id ? true : undefined}
                key={`${deal.id}-${analysis?.currency ?? "pending"}-${analysis?.quantityUnit ?? "pending"}`}
                onClick={canOpenActions(deal) ? (event) => openActionMenu(deal, event.currentTarget, event) : undefined}
                onKeyDown={canOpenActions(deal) ? (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  openActionMenu(deal, event.currentTarget, undefined, true);
                } : undefined}
                tabIndex={canOpenActions(deal) ? 0 : undefined}
              >
                <td>
                  <div className="richer-business-cell">
                    <TextAction onClick={(event) => { event.stopPropagation(); onOpenBusiness(deal); }} onKeyDown={(event) => event.stopPropagation()}>{dealDisplayName(deal)}</TextAction>
                    <span className="richer-cell-muted">{deal.code}</span>
                    <div className="richer-business-cell__meta">
                      <Status tone={deal.status === "active" ? "positive" : deal.status === "draft" ? "warning" : "neutral"}>
                        {deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}
                      </Status>
                      {analysis ? (
                        <Status tone={analysis.health === "healthy" ? "positive" : analysis.health === "thin" ? "warning" : "critical"}>
                          {healthLabel[analysis.health]}
                        </Status>
                      ) : <Status tone="neutral">待登记订单</Status>}
                      <Status tone="neutral">负责人：{labelOfOwner(boot, deal.ownerAuthUserId)}</Status>
                    </div>
                  </div>
                </td>
                <td>{analysis ? `${formatQuantity(analysis.quantity)} ${analysis.quantityUnit}` : "—"}</td>
                <td>{analysis ? formatAmount(analysis.revenueAmount, analysis.currency) : "—"}</td>
                <td>{analysis ? <><span>采购 {formatAmount(analysis.purchaseCostAmount, analysis.currency)}</span><br /><span className="richer-cell-muted">运费 {formatAmount(analysis.freightCostAmount, analysis.currency)} · 其他费用 {formatAmount(analysis.directCostAmount, analysis.currency)}</span></> : "—"}</td>
                <td>{analysis ? `${formatAmount(analysis.unitMargin, analysis.currency)} / ${analysis.quantityUnit}` : "—"}</td>
                <td>{analysis ? <strong>{formatAmount(analysis.contributionMarginAmount, analysis.currency)}</strong> : "—"}</td>
                <td>{analysis ? <BusinessCashOccupationCell cash={analysis.cashOccupation} scopeLabel="整笔业务合并" /> : "—"}</td>
                <td>{analysis ? formatPercent(analysis.marginRate) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </Table> : <Table className="richer-analysis-table" label="业务全周期预计">
        <thead><tr><th>业务</th><th>采购 / 销售合同数量</th><th>合同预计收入</th><th>合同预计成本</th><th>合同口径预计毛利</th><th>全周期最大资金占用</th><th>口径说明</th></tr></thead>
        <tbody>
          {fullCycleRows.length === 0 ? <TableEmptyState colSpan={7} title={query ? "没有匹配的业务" : "经营汇总暂无记录"} message={query ? "调整搜索条件。" : "新增业务并建立采销合同。"} /> : fullCycleRows.map(({ deal, analysis }) => (
            <tr
              aria-controls={actionMenu?.deal.id === deal.id ? "richer-business-row-menu" : undefined}
              aria-expanded={canOpenActions(deal) ? actionMenu?.deal.id === deal.id : undefined}
              aria-haspopup={canOpenActions(deal) ? "menu" : undefined}
              aria-label={canOpenActions(deal) ? `业务 ${deal.code} 操作` : undefined}
              className="richer-business-analysis-row"
              data-actionable={canOpenActions(deal) ? true : undefined}
              data-menu-open={actionMenu?.deal.id === deal.id ? true : undefined}
              key={`${deal.id}-${analysis?.currency ?? "pending"}-${analysis?.quantityUnit ?? "pending"}`}
              onClick={canOpenActions(deal) ? (event) => openActionMenu(deal, event.currentTarget, event) : undefined}
              onKeyDown={canOpenActions(deal) ? (event) => { if (event.key !== "Enter" && event.key !== " ") return; event.preventDefault(); openActionMenu(deal, event.currentTarget, undefined, true); } : undefined}
              tabIndex={canOpenActions(deal) ? 0 : undefined}
            >
              <td><div className="richer-business-cell"><TextAction onClick={(event) => { event.stopPropagation(); onOpenBusiness(deal); }} onKeyDown={(event) => event.stopPropagation()}>{dealDisplayName(deal)}</TextAction><span className="richer-cell-muted">{deal.code}</span><div className="richer-business-cell__meta"><Status tone={deal.status === "active" ? "positive" : deal.status === "draft" ? "warning" : "neutral"}>{deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}</Status>{analysis?.health ? <Status tone={analysis.health === "healthy" ? "positive" : analysis.health === "thin" ? "warning" : "critical"}>{healthLabel[analysis.health]}</Status> : <Status tone="neutral">待补合同</Status>}<Status tone="neutral">负责人：{labelOfOwner(boot, deal.ownerAuthUserId)}</Status></div></div></td>
              <td>{analysis ? <>采购 {formatQuantity(analysis.purchaseQuantity)} {analysis.quantityUnit}<br /><span className="richer-cell-muted">销售 {formatQuantity(analysis.saleQuantity)} {analysis.quantityUnit}</span></> : "—"}</td>
              <td>{analysis ? formatAmount(analysis.revenueAmount, analysis.currency) : "—"}</td>
              <td>{analysis ? <>采购 {formatAmount(analysis.purchaseCostAmount, analysis.currency)}<br /><span className="richer-cell-muted">其他费用 {formatAmount(analysis.directCostAmount, analysis.currency)}</span></> : "—"}</td>
              <td>{analysis ? <strong>{formatAmount(analysis.contributionMarginAmount, analysis.currency)}</strong> : "—"}</td>
              <td>{analysis ? <BusinessCashOccupationCell cash={analysis.cashOccupation} /> : "—"}</td>
              <td>{analysis ? <div title={[...(analysis.notes ?? []), ...analysis.warnings].join("；")}>{(analysis.notes ?? []).map((note) => <div key={note}>{note}</div>)}{analysis.warnings.filter((warning) => !warning.includes("全周期最大资金占用")).map((warning) => <div className="richer-cell-muted" key={warning}>{warning}</div>)}</div> : <Status tone="neutral">待补合同</Status>}</td>
            </tr>
          ))}
        </tbody>
      </Table>}
      {menu}
    </Panel>
    {confirmDialog}
    </>
  );
}
