import { useEffect, type ReactNode } from "react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { WorkspaceTabsPage } from "@trada/ui/workspaceTabs"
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
  actions,
  notices,
}: {
  boot: Bootstrap;
  tab: GlobalLedgerTab;
  contractViewMode: ContractViewMode;
  onTabChange: (tab: GlobalLedgerTab) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
  actions?: ReactNode;
  notices?: ReactNode;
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
  return (
    <WorkspaceTabsPage title="全局台账" label="全局台账分类" options={tabs} value={tab} onChange={onTabChange} actions={actions}>
    <Stack>
      {notices}
      <DynamicSummary preferenceKey="global-ledger" title="全局台账摘要" scopeLabel="当前账号可见记录" items={summaryItems} defaultVisibleCount={5} />
      <Panel title="全局台账" titleHint="跨业务检索原始记录；每条记录都可回到所属业务继续处理。">
        <p className="richer-ledger-description">{tab === "contracts" ? "合同：查签约主体、采销关系和执行准备情况。价格时间轴在具体业务的“合同与价格”中查看。" : tab === "orders" ? "订单：查已登记的履行数量、执行日期和冻结的采销价格，核对经营结果的来源。" : "对账：查各合同的应收应付周期、确认状态和未结清事项；实际收付款仍以凭证为准。"}</p>
      </Panel>
        {tab === "contracts" ? <ContractsView boot={boot} viewMode="ledger" onViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
        {tab === "orders" ? <OperationsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} /> : null}
        {tab === "reconciliation" ? <SettlementsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
    </Stack>
    </WorkspaceTabsPage>
  );
}
