import { useEffect, useState, type ReactNode } from "react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Stack } from "@trada/ui/layout"
import { Page } from "@trada/ui/surfaces"
import { type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { contractLedgerSummaryItems } from "../summaryItems"
import { type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab, type View } from "../workspaceModel"
import { ContractsView } from "./ContractsView"

export function GlobalLedgerView({
  boot,
  contractViewMode,
  onContractViewModeChange,
  onNavigate,
  onNavigateToBusinessDeal,
  onOpenFolioContract,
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
  onNavigate?: (view: View) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab, options?: { locateInTree?: boolean; highlightContractId?: string; fromView?: View }) => void
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  const [initialQuery] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "")

  useEffect(() => {
    if (contractViewMode !== "ledger") onContractViewModeChange("ledger")
  }, [contractViewMode, onContractViewModeChange])

  const summaryItems = contractLedgerSummaryItems(boot)

  return (
    <Page title="合同管理" action={actions}>
      <Stack>
        {notices}
        <DynamicSummary preferenceKey="global-ledger" title="合同管理摘要" scopeLabel="当前账号可见合同与资料" items={summaryItems} defaultVisibleCount={3} />
        <ContractsView
          boot={boot}
          initialQuery={initialQuery}
          viewMode="ledger"
          onViewModeChange={onContractViewModeChange}
          onNavigate={onNavigate}
          onNavigateToBusinessDeal={onNavigateToBusinessDeal}
          onOpenFolioContract={onOpenFolioContract}
          onOpen={onOpen}
          onReload={onReload}
        />
      </Stack>
    </Page>
  )
}
