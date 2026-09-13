import { useEffect, type KeyboardEvent } from "react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { globalLedgerSummaryItems } from "../summaryItems"
import { type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab } from "../workspaceModel";
import { ContractsView } from "./ContractsView"
import { OperationsView } from "./OperationsView"
import { SettlementsView } from "./SettlementsView"

export function GlobalLedgerView({
  boot,
  tab,
  contractViewMode,
  onTabChange,
  onContractViewModeChange,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  tab: GlobalLedgerTab;
  contractViewMode: ContractViewMode;
  onTabChange: (tab: GlobalLedgerTab) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  useEffect(() => {
    if (contractViewMode !== "ledger") onContractViewModeChange("ledger");
  }, [contractViewMode, onContractViewModeChange]);
  const tabs: Array<{ value: GlobalLedgerTab; label: string }> = [
    { value: "contracts", label: "合同" },
    { value: "orders", label: "订单" },
    { value: "reconciliation", label: "对账" },
  ];
  const summaryItems = globalLedgerSummaryItems(boot).map((item) => ({
    ...item,
    onClick: () => onTabChange(item.id.startsWith("contracts") || item.id === "scheduled-legal-events" || item.id === "documents" ? "contracts" : item.id === "orders" || item.id === "costs-unreconciled" ? "orders" : "reconciliation"),
  }));
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: GlobalLedgerTab) => {
    const current = tabs.findIndex((item) => item.value === value);
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (current + 1) % tabs.length : event.key === "ArrowLeft" ? (current - 1 + tabs.length) % tabs.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = tabs[target]!.value;
    onTabChange(next);
    document.getElementById(`richer-global-ledger-tab-${next}`)?.focus();
  };
  return (
    <Stack>
      <DynamicSummary preferenceKey="global-ledger" title="全局台账摘要" scopeLabel="当前账号可见记录" items={summaryItems} defaultVisibleCount={5} />
      <Panel title="全局台账" titleHint="跨业务检索原始记录；每条记录都可回到所属业务继续处理。">
        <p className="richer-ledger-description">{tab === "contracts" ? "合同：查签约主体、采销关系和执行准备情况。价格时间轴在具体业务的“合同与价格”中查看。" : tab === "orders" ? "订单：查已登记的履行数量、执行日期和冻结的采销价格，核对经营结果的来源。" : "对账：查各合同的应收应付周期、确认状态和未结清事项；实际收付款仍以凭证为准。"}</p>
        <div className="richer-map-tabs" role="tablist" aria-label="全局台账分类">
          {tabs.map((item) => <button id={`richer-global-ledger-tab-${item.value}`} key={item.value} role="tab" type="button" aria-controls={`richer-global-ledger-panel-${item.value}`} aria-selected={tab === item.value} tabIndex={tab === item.value ? 0 : -1} onClick={() => onTabChange(item.value)} onKeyDown={(event) => onKeyDown(event, item.value)}>{item.label}</button>)}
        </div>
      </Panel>
      <div id={`richer-global-ledger-panel-${tab}`} role="tabpanel" aria-labelledby={`richer-global-ledger-tab-${tab}`}>
        {tab === "contracts" ? <ContractsView boot={boot} viewMode="ledger" onViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
        {tab === "orders" ? <OperationsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} /> : null}
        {tab === "reconciliation" ? <SettlementsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
      </div>
    </Stack>
  );
}
