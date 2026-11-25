import { type ReactNode } from "react"
import { type Bootstrap, type BusinessPortfolio, type TradeDeal } from "../api"
import { type InputDraft } from "../inputDraftApi"
import { type Selection } from "../workflowTypes"
import { type View, type BusinessLedgerView, type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab } from "../workspaceModel"
import { AccessView } from "./AccessView"
import { BusinessEntryView } from "./BusinessEntryView"
import { DealsView } from "./DealsView"
import { GlobalLedgerView } from "./GlobalLedgerView"
import { ManagementCockpitView } from "./ManagementCockpitView"
import { SettingsView } from "./SettingsView"

export function ViewContent({
  boot,
  view,
  businessLedgerView,
  globalLedgerTab,
  contractViewMode,
  onBusinessLedgerViewChange,
  onGlobalLedgerTabChange,
  onContractViewModeChange,
  onNavigate,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpen,
  onResumeDraft,
  onViewCompletedDraft,
  onContractRegistered,
  onBusinessPortfolioCreated,
  onDealCreated,
  onReload,
  onMasterDataReload,
  pageActions,
  pageNotices,
}: {
  boot: Bootstrap
  view: View
  businessLedgerView: BusinessLedgerView
  globalLedgerTab: GlobalLedgerTab
  contractViewMode: ContractViewMode
  onBusinessLedgerViewChange: (view: BusinessLedgerView) => void
  onGlobalLedgerTabChange: (tab: GlobalLedgerTab) => void
  onContractViewModeChange: (view: ContractViewMode) => void
  onNavigate: (view: View) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void
  onBusinessMapDealSelectedChange: (selected: boolean) => void
  onOpen: (selection: Selection) => void
  onResumeDraft: (draft: InputDraft) => void
  onViewCompletedDraft: (draft: InputDraft) => void
  onContractRegistered: (draft: InputDraft) => void
  onBusinessPortfolioCreated: (portfolio: BusinessPortfolio) => void
  onDealCreated: (deal: TradeDeal) => void
  onReload: () => void
  onMasterDataReload: () => Promise<void>
  pageActions?: ReactNode
  pageNotices?: ReactNode
}) {
  if (view === "entry") {
    return (
      <BusinessEntryView
        boot={boot}
        onOpen={onOpen}
        onResumeDraft={onResumeDraft}
        onViewCompletedDraft={onViewCompletedDraft}
        onContractRegistered={onContractRegistered}
        onBusinessPortfolioCreated={onBusinessPortfolioCreated}
        onDealCreated={onDealCreated}
        onNavigate={onNavigate}
        onNavigateToBusinessDeal={onNavigateToBusinessDeal}
        onReload={onReload}
        actions={pageActions}
        notices={pageNotices}
      />
    )
  }
  if (view === "business") return <DealsView boot={boot} ledgerView={businessLedgerView} contractViewMode={contractViewMode} onLedgerViewChange={onBusinessLedgerViewChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onOpen={onOpen} onReload={onReload} />
  if (view === "globalLedger") return <GlobalLedgerView boot={boot} tab={globalLedgerTab} contractViewMode={contractViewMode} onTabChange={onGlobalLedgerTabChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
  if (view === "analysis") return <ManagementCockpitView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} />
  if (view === "settings") return <SettingsView boot={boot} onReload={onReload} onOpen={onOpen} onMasterDataReload={onMasterDataReload} />
  return <AccessView boot={boot} />
}
