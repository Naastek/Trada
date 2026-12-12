import { lazy, Suspense, useMemo, useState, type ReactNode } from "react"
import { TRADA_API_BASE_PATHS } from "@trada/shared/runtimeTopology"
import { LoadingState } from "@trada/ui/states"
import { Page } from "@trada/ui/surfaces"
import type { ManualDefaultTabKey } from "@trada/ui/visualManual"
import { createCustomerBusinessApi } from "../../../../integrations/customerBusiness/api"
import type { FolioCatalogKey, FolioEntityPresetFilter } from "../../../../integrations/folioCatalog"
import { FOLIO_SESSION_EXPIRED_EVENT } from "../../../../integrations/folioCatalog/api"
import { RICHER_SESSION_EXPIRED_EVENT, type Bootstrap, type TradeDeal } from "../api"
import { RICHER_TOAST_EVENT } from "../toast"
import { type Selection } from "../workflowTypes"
import { type View, type BusinessLedgerView, type GlobalLedgerTab, type ContractViewMode, type BusinessMapTab, type FinanceSubview } from "../workspaceModel"

const loadContractEditorModal = () =>
  import("../../../../integrations/contractEntry").then((mod) => ({ default: mod.ContractEditorModal }))
const loadFolioCatalogWorkspace = () =>
  import("../../../../integrations/folioCatalog").then((mod) => ({ default: mod.FolioCatalogWorkspace }))
const loadAccessView = () =>
  import("./AccessView").then((mod) => ({ default: mod.AccessView }))
const loadDealsView = () =>
  import("./DealsView").then((mod) => ({ default: mod.DealsView }))
const loadBusinessLineageBoard = () =>
  import("../../../../integrations/customerBusiness").then((mod) => ({ default: mod.CustomerBusinessLineageBoard }))
const loadArApWorkspaceView = () =>
  import("./arAp/ArApWorkspaceView").then((mod) => ({ default: mod.ArApWorkspaceView }))
const loadAllocationMatrixView = () =>
  import("./AllocationMatrixView").then((mod) => ({ default: mod.AllocationMatrixView }))
const loadGlobalLedgerView = () =>
  import("./GlobalLedgerView").then((mod) => ({ default: mod.GlobalLedgerView }))
const loadFulfillmentCostingView = () =>
  import("./FulfillmentCostingView").then((mod) => ({ default: mod.FulfillmentCostingView }))
const loadManagementCockpitView = () =>
  import("./ManagementCockpitView").then((mod) => ({ default: mod.ManagementCockpitView }))
const loadSettingsView = () =>
  import("./SettingsView").then((mod) => ({ default: mod.SettingsView }))
const loadRicherManualView = () =>
  import("./RicherManualView").then((mod) => ({ default: mod.RicherManualView }))

const ContractEditorModal = lazy(loadContractEditorModal)
const FolioCatalogWorkspace = lazy(loadFolioCatalogWorkspace)
const AccessView = lazy(loadAccessView)
const DealsView = lazy(loadDealsView)
const CustomerBusinessLineageBoard = lazy(loadBusinessLineageBoard)
const ArApWorkspaceView = lazy(loadArApWorkspaceView)
const AllocationMatrixView = lazy(loadAllocationMatrixView)
const GlobalLedgerView = lazy(loadGlobalLedgerView)
const FulfillmentCostingView = lazy(loadFulfillmentCostingView)
const ManagementCockpitView = lazy(loadManagementCockpitView)
const SettingsView = lazy(loadSettingsView)
const RicherManualView = lazy(loadRicherManualView)

export const RICHER_VIEW_PRELOAD_CONFIG: Partial<Record<View, { load: () => Promise<unknown>; priority: number }>> = {
  analysis: { load: loadManagementCockpitView, priority: 0 },
  allocationMatrix: { load: loadAllocationMatrixView, priority: 1 },
  business: { load: loadDealsView, priority: 0 },
  businessLineage: { load: loadBusinessLineageBoard, priority: 1 },
  globalLedger: { load: loadGlobalLedgerView, priority: 0 },
  fulfillmentCosting: { load: loadFulfillmentCostingView, priority: 0 },
  finance: { load: loadArApWorkspaceView, priority: 1 },
  entry: { load: loadContractEditorModal, priority: 1 },
  access: { load: loadAccessView, priority: 2 },
  settings: { load: loadSettingsView, priority: 2 },
  manual: { load: loadRicherManualView, priority: 2 },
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
  financeSubview,
  manualTab,
  accessibleViews,
  onBusinessLedgerViewChange,
  onGlobalLedgerTabChange,
  onContractViewModeChange,
  onFinanceSubviewChange,
  onManualTabChange,
  onNavigate,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpen,
  onReload,
  onFolioDirtyChange,
  onFolioRecordMutated,
  onOpenFolioContract,
  pageTitle,
  pageActions,
  pageNotices,
}: {
  boot: Bootstrap
  view: View
  businessLedgerView: BusinessLedgerView
  globalLedgerTab: GlobalLedgerTab
  contractViewMode: ContractViewMode
  financeSubview: FinanceSubview
  manualTab: ManualDefaultTabKey
  accessibleViews: ReadonlySet<View>
  businessMapDealSelected?: boolean
  onBusinessLedgerViewChange: (view: BusinessLedgerView) => void
  onGlobalLedgerTabChange: (tab: GlobalLedgerTab) => void
  onContractViewModeChange: (view: ContractViewMode) => void
  onFinanceSubviewChange: (subview: FinanceSubview) => void
  onManualTabChange: (tab: ManualDefaultTabKey) => void
  onNavigate: (view: View) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab, options?: { locateInTree?: boolean; highlightContractId?: string; fromView?: View }) => void
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void
  onBusinessMapDealSelectedChange: (selected: boolean) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
  onFolioDirtyChange: (dirty: boolean) => void
  onFolioRecordMutated: () => void
  onOpenFolioContract: (target: { recordId?: string | null; code?: string | null }) => void
  pageTitle?: string
  pageActions?: ReactNode
  pageNotices?: ReactNode
}) {
  const [visitedKeepAliveViews, setVisitedKeepAliveViews] = useState<Set<View>>(() => new Set([view]))
  const [lastFolioConfig, setLastFolioConfig] = useState<(typeof FOLIO_VIEW_CONFIG)[View]>(() => FOLIO_VIEW_CONFIG[view])
  const richerLineageApi = useMemo(
    () =>
      createCustomerBusinessApi({
        apiBasePath: TRADA_API_BASE_PATHS.richer,
        sessionExpiredEventName: RICHER_SESSION_EXPIRED_EVENT,
      }),
    [],
  )
  const effectiveKeepAliveViews = visitedKeepAliveViews.has(view)
    ? visitedKeepAliveViews
    : new Set([...visitedKeepAliveViews, view])
  if (!visitedKeepAliveViews.has(view)) {
    setVisitedKeepAliveViews(effectiveKeepAliveViews)
  }

  const folioConfig = FOLIO_VIEW_CONFIG[view]
  if (folioConfig && folioConfig !== lastFolioConfig) {
    setLastFolioConfig(folioConfig)
  }
  const mountedFolioConfig = folioConfig ?? lastFolioConfig
  const fallback = <LoadingState variant="page" message="正在加载视图…" />

  const businessNode = (
    <Suspense fallback={fallback}>
      <DealsView boot={boot} ledgerView={businessLedgerView} contractViewMode={contractViewMode} onLedgerViewChange={onBusinessLedgerViewChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
    </Suspense>
  )

  const keepAliveMainViews = (
    <>
      {effectiveKeepAliveViews.has("business") ? (
        <div hidden={view !== "business"} style={view === "business" ? undefined : { display: "none" }}>
          {businessNode}
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("businessLineage") ? (
        <div hidden={view !== "businessLineage"} style={view === "businessLineage" ? undefined : { display: "none" }}>
          <Suspense fallback={fallback}>
            <CustomerBusinessLineageBoard
              host="richer"
              api={richerLineageApi}
              active={view === "businessLineage"}
              pageActions={pageActions}
              pageNotices={pageNotices}
            />
          </Suspense>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("globalLedger") ? (
        <div hidden={view !== "globalLedger"} style={view === "globalLedger" ? undefined : { display: "none" }}>
          <Suspense fallback={fallback}>
            <GlobalLedgerView boot={boot} tab={globalLedgerTab} contractViewMode={contractViewMode} onTabChange={onGlobalLedgerTabChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpenFolioContract={onOpenFolioContract} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
          </Suspense>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("fulfillmentCosting") ? (
        <div hidden={view !== "fulfillmentCosting"} style={view === "fulfillmentCosting" ? undefined : { display: "none" }}>
          <Suspense fallback={fallback}>
            <FulfillmentCostingView boot={boot} onOpen={onOpen} onReload={onReload} actions={pageActions} notices={pageNotices} />
          </Suspense>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("analysis") ? (
        <div hidden={view !== "analysis"} style={view === "analysis" ? undefined : { display: "none" }}>
          <Page title="经营驾驶舱" action={pageActions}>
            {pageNotices}
            <Suspense fallback={fallback}>
              <ManagementCockpitView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} />
            </Suspense>
          </Page>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("allocationMatrix") ? (
        <div hidden={view !== "allocationMatrix"} style={view === "allocationMatrix" ? undefined : { display: "none" }}>
          <Page title="多对多配货与毛利看板" action={pageActions}>
            {pageNotices}
            <Suspense fallback={fallback}>
              <AllocationMatrixView />
            </Suspense>
          </Page>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("finance") ? (
        <div hidden={view !== "finance"} style={view === "finance" ? undefined : { display: "none" }}>
          <Suspense fallback={fallback}>
            <ArApWorkspaceView
              boot={boot}
              subview={financeSubview}
              onSubviewChange={onFinanceSubviewChange}
              onNavigateToBusinessDeal={onNavigateToBusinessDeal}
              onOpen={onOpen}
              onReload={onReload}
              actions={pageActions}
              notices={pageNotices}
            />
          </Suspense>
        </div>
      ) : null}
      {effectiveKeepAliveViews.has("settings") ? (
        <div hidden={view !== "settings"} style={view === "settings" ? undefined : { display: "none" }}>
          <Page title="系统设置" action={pageActions}>
            {pageNotices}
            <Suspense fallback={fallback}>
              <SettingsView boot={boot} onReload={onReload} onOpen={onOpen} />
            </Suspense>
          </Page>
        </div>
      ) : null}
      {mountedFolioConfig ? (
        <div hidden={!folioConfig} style={folioConfig ? undefined : { display: "none" }}>
          {pageNotices}
          <Suspense fallback={fallback}>
            <FolioCatalogWorkspace
              catalogKey={mountedFolioConfig.catalogKey}
              presetFilter={mountedFolioConfig.presetFilter}
              title={mountedFolioConfig.title}
              toastEventName={RICHER_TOAST_EVENT}
              readOnly
              onDirtyChange={onFolioDirtyChange}
              onRecordMutated={onFolioRecordMutated}
              renderContractModal={
                mountedFolioConfig.catalogKey === "contracts"
                  ? (modalProps) => (
                      <Suspense fallback={null}>
                        <ContractEditorModal
                          apiBasePath={TRADA_API_BASE_PATHS.folio}
                          sessionExpiredEventName={FOLIO_SESSION_EXPIRED_EVENT}
                          {...modalProps}
                          readOnly
                        />
                      </Suspense>
                    )
                  : undefined
              }
            />
          </Suspense>
        </div>
      ) : null}
    </>
  )

  let content: ReactNode = null
  if (view === "entry") {
    content = (
      <Suspense fallback={fallback}>
        <ContractEditorModal apiBasePath={TRADA_API_BASE_PATHS.richer} sessionExpiredEventName={RICHER_SESSION_EXPIRED_EVENT} open contractId={null} onClose={() => onNavigate("business")} onOpenDuplicateContract={() => onNavigate("business")} onSaved={() => { onReload(); onNavigate("business") }} />
      </Suspense>
    )
  } else if (view === "manual") {
    content = (
      <Suspense fallback={fallback}>
        <RicherManualView
          activeTab={manualTab}
          onTabChange={onManualTabChange}
          accessibleViews={accessibleViews}
          onNavigate={onNavigate}
        />
      </Suspense>
    )
  } else if (!folioConfig && view !== "business" && view !== "businessLineage" && view !== "globalLedger" && view !== "fulfillmentCosting" && view !== "analysis" && view !== "allocationMatrix" && view !== "finance" && view !== "settings") {
    content = (
      <Page title={pageTitle ?? "Richer"} action={pageActions}>
        {pageNotices}
        <Suspense fallback={fallback}>
          <AccessView boot={boot} />
        </Suspense>
      </Page>
    )
  }

  return <>{keepAliveMainViews}{content}</>
}
