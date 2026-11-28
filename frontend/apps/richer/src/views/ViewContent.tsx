import { lazy, Suspense, useEffect, useState, type ReactNode } from "react"
import { TRADA_API_BASE_PATHS } from "@trada/shared/runtimeTopology"
import { LoadingState } from "@trada/ui/states"
import type { FolioCatalogKey, FolioEntityPresetFilter } from "../../../../integrations/folioCatalog"
import { FOLIO_SESSION_EXPIRED_EVENT } from "../../../../integrations/folioCatalog/api"
import { RICHER_SESSION_EXPIRED_EVENT, type Bootstrap, type TradeDeal } from "../api"
import { RICHER_TOAST_EVENT } from "../toast"
import { type Selection } from "../workflowTypes"
import { type View, type BusinessLedgerView, type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab } from "../workspaceModel"

const loadContractEditorModal = () =>
  import("../../../../integrations/contractEntry").then((mod) => ({ default: mod.ContractEditorModal }))
const loadFolioCatalogWorkspace = () =>
  import("../../../../integrations/folioCatalog").then((mod) => ({ default: mod.FolioCatalogWorkspace }))
const loadAccessView = () =>
  import("./AccessView").then((mod) => ({ default: mod.AccessView }))
const loadDealsView = () =>
  import("./DealsView").then((mod) => ({ default: mod.DealsView }))
const loadFinanceRemindersView = () =>
  import("./FinanceRemindersView").then((mod) => ({ default: mod.FinanceRemindersView }))
const loadGlobalLedgerView = () =>
  import("./GlobalLedgerView").then((mod) => ({ default: mod.GlobalLedgerView }))
const loadFulfillmentCostingView = () =>
  import("./FulfillmentCostingView").then((mod) => ({ default: mod.FulfillmentCostingView }))
const loadManagementCockpitView = () =>
  import("./ManagementCockpitView").then((mod) => ({ default: mod.ManagementCockpitView }))
const loadSettingsView = () =>
  import("./SettingsView").then((mod) => ({ default: mod.SettingsView }))

const ContractEditorModal = lazy(loadContractEditorModal)
const FolioCatalogWorkspace = lazy(loadFolioCatalogWorkspace)
const AccessView = lazy(loadAccessView)
const DealsView = lazy(loadDealsView)
const FinanceRemindersView = lazy(loadFinanceRemindersView)
const GlobalLedgerView = lazy(loadGlobalLedgerView)
const FulfillmentCostingView = lazy(loadFulfillmentCostingView)
const ManagementCockpitView = lazy(loadManagementCockpitView)
const SettingsView = lazy(loadSettingsView)

export const RICHER_VIEW_PRELOAD_CONFIG: Partial<Record<View, { load: () => Promise<unknown>; priority: number }>> = {
  analysis: { load: loadManagementCockpitView, priority: 0 },
  business: { load: loadDealsView, priority: 0 },
  globalLedger: { load: loadGlobalLedgerView, priority: 0 },
  fulfillmentCosting: { load: loadFulfillmentCostingView, priority: 0 },
  finance: { load: loadFinanceRemindersView, priority: 1 },
  entry: { load: loadContractEditorModal, priority: 1 },
  access: { load: loadAccessView, priority: 2 },
  settings: { load: loadSettingsView, priority: 2 },
  folioGroups: { load: loadFolioCatalogWorkspace, priority: 2 },
  folioCounterparties: { load: loadFolioCatalogWorkspace, priority: 2 },
  folioOwnEntities: { load: loadFolioCatalogWorkspace, priority: 2 },
  folioProducts: { load: loadFolioCatalogWorkspace, priority: 2 },
  folioContracts: { load: loadFolioCatalogWorkspace, priority: 2 },
}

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
  onReload: () => void
  onFolioDirtyChange: (dirty: boolean) => void
  onFolioRecordMutated: () => void
  onOpenFolioContract: (target: { recordId?: string | null; code?: string | null }) => void
  pageActions?: ReactNode
  pageNotices?: ReactNode
}) {
  const [visitedKeepAliveViews, setVisitedKeepAliveViews] = useState<Set<View>>(() => new Set([view]))
  useEffect(() => {
    setVisitedKeepAliveViews((prev) => {
      if (prev.has(view)) return prev
      const next = new Set(prev)
      next.add(view)
      return next
    })
  }, [view])

  const folioConfig = FOLIO_VIEW_CONFIG[view]
  const keepAliveMainViews = (
    <>
      {visitedKeepAliveViews.has("business") ? (
        <div hidden={view !== "business"} style={view === "business" ? undefined : { display: "none" }}>
          <DealsView boot={boot} ledgerView={businessLedgerView} contractViewMode={contractViewMode} onLedgerViewChange={onBusinessLedgerViewChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} notices={pageNotices} />
        </div>
      ) : null}
      {visitedKeepAliveViews.has("globalLedger") ? (
        <div hidden={view !== "globalLedger"} style={view === "globalLedger" ? undefined : { display: "none" }}>
          <GlobalLedgerView boot={boot} tab={globalLedgerTab} contractViewMode={contractViewMode} onTabChange={onGlobalLedgerTabChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
        </div>
      ) : null}
      {visitedKeepAliveViews.has("fulfillmentCosting") ? (
        <div hidden={view !== "fulfillmentCosting"} style={view === "fulfillmentCosting" ? undefined : { display: "none" }}>
          <FulfillmentCostingView boot={boot} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
        </div>
      ) : null}
      {visitedKeepAliveViews.has("analysis") ? (
        <div hidden={view !== "analysis"} style={view === "analysis" ? undefined : { display: "none" }}>
          <ManagementCockpitView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} />
        </div>
      ) : null}
      {visitedKeepAliveViews.has("finance") ? (
        <div hidden={view !== "finance"} style={view === "finance" ? undefined : { display: "none" }}>
          <FinanceRemindersView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} />
        </div>
      ) : null}
      {visitedKeepAliveViews.has("settings") ? (
        <div hidden={view !== "settings"} style={view === "settings" ? undefined : { display: "none" }}>
          <SettingsView boot={boot} onReload={onReload} onOpen={onOpen} />
        </div>
      ) : null}
    </>
  )

  let content: ReactNode
  if (folioConfig) {
    content = (
      <>
        {pageNotices}
        <FolioCatalogWorkspace
          key={view}
          catalogKey={folioConfig.catalogKey}
          presetFilter={folioConfig.presetFilter}
          title={folioConfig.title}
          toastEventName={RICHER_TOAST_EVENT}
          readOnly
          onDirtyChange={onFolioDirtyChange}
          onRecordMutated={onFolioRecordMutated}
          renderContractModal={
            folioConfig.catalogKey === "contracts"
              ? (modalProps) => (
                  <ContractEditorModal
                    apiBasePath={TRADA_API_BASE_PATHS.folio}
                    sessionExpiredEventName={FOLIO_SESSION_EXPIRED_EVENT}
                    {...modalProps}
                    readOnly
                  />
                )
              : undefined
          }
        />
      </>
    )
  } else if (view === "business" || view === "globalLedger" || view === "fulfillmentCosting" || view === "analysis" || view === "finance" || view === "settings") {
    content = null
  } else if (view === "entry") {
    content = <ContractEditorModal apiBasePath={TRADA_API_BASE_PATHS.richer} sessionExpiredEventName={RICHER_SESSION_EXPIRED_EVENT} open contractId={null} onClose={() => onNavigate("business")} onOpenDuplicateContract={() => onNavigate("business")} onSaved={() => { onReload(); onNavigate("business") }} />
  } else {
    content = <AccessView boot={boot} />
  }

  return <Suspense fallback={<LoadingState variant="page" message="正在加载视图…" />}>{keepAliveMainViews}{content}</Suspense>
}
