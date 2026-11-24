import { useEffect, type ReactNode } from "react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Stack } from "@trada/ui/layout"
import { Page } from "@trada/ui/surfaces"
import { type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { globalLedgerSummaryItems } from "../summaryItems"
import { type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab } from "../workspaceModel"
import { ContractsView } from "./ContractsView"

export function GlobalLedgerView({
  boot,
  contractViewMode,
  onContractViewModeChange,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap
  tab: GlobalLedgerTab
  contractViewMode: ContractViewMode
  onTabChange: (tab: GlobalLedgerTab) => void
  onContractViewModeChange: (view: ContractViewMode) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  useEffect(() => {
    if (contractViewMode !== "ledger") onContractViewModeChange("ledger")
  }, [contractViewMode, onContractViewModeChange])

  const summaryItems = globalLedgerSummaryItems(boot).filter(item =>
    item.id === "contracts-needing-evidence"
    || item.id === "scheduled-legal-events"
    || item.id === "documents",
  )

  return (
    <Page title="合同台账" action={actions}>
      <Stack>
        {notices}
        <DynamicSummary preferenceKey="global-ledger" title="合同台账摘要" scopeLabel="当前账号可见合同与资料" items={summaryItems} defaultVisibleCount={3} />
        <ContractsView
          boot={boot}
          viewMode="ledger"
          onViewModeChange={onContractViewModeChange}
          onNavigateToBusinessDeal={onNavigateToBusinessDeal}
          onOpen={onOpen}
          onReload={onReload}
        />
      </Stack>
    </Page>
  )
}
