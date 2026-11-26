import { type ReactNode } from "react"
import { FolioCatalogWorkspace, type FolioCatalogKey, type FolioEntityPresetFilter } from "../../../../integrations/folioCatalog"
import { type Bootstrap, type BusinessPortfolio, type TradeDeal } from "../api"
import { type InputDraft } from "../inputDraftApi"
import { RICHER_TOAST_EVENT } from "../toast"
import { type Selection } from "../workflowTypes"
import { type View, type BusinessLedgerView, type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab } from "../workspaceModel"
import { AccessView } from "./AccessView"
import { BusinessEntryView } from "./BusinessEntryView"
import { DealsView } from "./DealsView"
import { FinanceRemindersView } from "./FinanceRemindersView"
import { GlobalLedgerView } from "./GlobalLedgerView"
import { ManagementCockpitView } from "./ManagementCockpitView"
import { SettingsView } from "./SettingsView"

const FOLIO_VIEW_CONFIG: Partial<Record<View, { catalogKey: FolioCatalogKey; presetFilter?: FolioEntityPresetFilter; title: string }>> = {
  folioGroups: { catalogKey: "groups", title: "往来集团" },
  folioCounterparties: { catalogKey: "entities", presetFilter: "counterparty", title: "往来主体" },
  folioOwnEntities: { catalogKey: "entities", presetFilter: "own", title: "我方主体" },
  folioProducts: { catalogKey: "products", title: "产品" },
  folioContracts: { catalogKey: "contracts", title: "合同" },
}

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
  onFolioDirtyChange,
  onFolioRecordMutated,
  onOpenFolioContract,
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
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab, options?: { locateInTree?: boolean; highlightContractId?: string; fromView?: View }) => void
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void
  onBusinessMapDealSelectedChange: (selected: boolean) => void
  onOpen: (selection: Selection) => void
  onResumeDraft: (draft: InputDraft) => void
  onViewCompletedDraft: (draft: InputDraft) => void
  onContractRegistered: (draft: InputDraft) => void
  onBusinessPortfolioCreated: (portfolio: BusinessPortfolio) => void
  onDealCreated: (deal: TradeDeal) => void
  onReload: () => void
  onFolioDirtyChange: (dirty: boolean) => void
  onFolioRecordMutated: () => void
  onOpenFolioContract: (target: { recordId?: string | null; code?: string | null }) => void
  pageActions?: ReactNode
  pageNotices?: ReactNode
}) {
  const folioConfig = FOLIO_VIEW_CONFIG[view]
  if (folioConfig) {
    return (
      <>
        {pageNotices}
        <FolioCatalogWorkspace
          key={view}
          catalogKey={folioConfig.catalogKey}
          presetFilter={folioConfig.presetFilter}
          title={folioConfig.title}
          toastEventName={RICHER_TOAST_EVENT}
          onDirtyChange={onFolioDirtyChange}
          onRecordMutated={onFolioRecordMutated}
        />
      </>
    )
  }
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
        onNavigateToBusinessDeal={onNavigateToBusinessDeal}
        onOpenFolioContract={onOpenFolioContract}
        onReload={onReload}
        actions={pageActions}
        notices={pageNotices}
      />
    )
  }
  if (view === "business") return <DealsView boot={boot} ledgerView={businessLedgerView} contractViewMode={contractViewMode} onLedgerViewChange={onBusinessLedgerViewChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} />
  if (view === "globalLedger") return <GlobalLedgerView boot={boot} tab={globalLedgerTab} contractViewMode={contractViewMode} onTabChange={onGlobalLedgerTabChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
  if (view === "analysis") return <ManagementCockpitView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} />
  if (view === "finance") return <FinanceRemindersView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} />
  if (view === "settings") return <SettingsView boot={boot} onReload={onReload} onOpen={onOpen} />
  return <AccessView boot={boot} />
}
