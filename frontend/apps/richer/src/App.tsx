import { AccountThemeProvider } from '../../../integrations/themePreference'
import { RicherTableViewProvider } from './tableViewBridge'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { folioApi, FOLIO_SESSION_EXPIRED_EVENT } from '../../../integrations/folioCatalog/api'
import { clearAllSwrCaches } from '../../../integrations/folioCatalog/sessionDataCache'
import { SidebarFolioGroup, SidebarNavGroup, SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { useBootstrapRefresh } from "./useBootstrapRefresh"
import { getAppReleaseVersion } from "@trada/shared/releaseVersions"
import { TRADA_API_BASE_PATHS,TRADA_DEPLOY_BASE_PATHS,TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology"
import { appBrandFor, appSwitchOptionsFor } from "@trada/ui/appSwitch"
import { AccessDeniedScreen,PassAuthRedirectScreen,SessionExpiredDialog } from "@trada/ui/authScreens"
import { Button } from "@trada/ui/controls"
import { SummaryPreferencesProvider } from "@trada/ui/dynamicSummary"
import { PageActions } from "@trada/ui/layout"
import { notifySessionRevoked,useIdleSessionGuard } from "@trada/ui/sessionGuard"
import { checkPassAuthSession, clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from '../../../integrations/passAuthSession'
import { AppShell,MobileMenuLogoutAction } from "@trada/ui/shell"
import { ErrorState,FullscreenState,LoadingState,SuccessState } from "@trada/ui/states"
import { useConfirmDialog } from "@trada/ui/surfaces"
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from "@trada/ui/deletionNotices"
import type { ManualDefaultTabKey } from "@trada/ui/visualManual"
import { BarChart3,BookOpen,BookUser,Building2,Calculator,CalendarClock,FileText,FolderKanban,Gauge,GitBranch,LogOut,Package,RefreshCw,ScrollText,Settings,ShieldCheck,Users } from "lucide-react"
import { lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState } from "react"
import { useIdleChunkPreload, type ChunkPreloadItem } from "@trada/ui/chunkPreload"
import { ApiError,folioNoticeRequest,RICHER_SESSION_EXPIRED_EVENT,richerApi,type Bootstrap,type TradeDeal } from "./api"
import { DeleteResolutionProvider } from "./DeleteResolution"
import type { DeleteReference } from "./deletionPlan"
import { inputDraftApi,type InputDraft } from "./inputDraftApi"
import { notify } from "./toast"
import { selectionFromInputDraft } from "./workflowDraftState"
import { type Selection } from "./workflowTypes"
import { downloadDocument, errorMessage, FOLIO_CATALOG_VIEWS, readBusinessMapLocation, replaceBusinessMapLocation, type BusinessLedgerView, type BusinessMapTab, type ContractViewMode, type FinanceSubview, type GlobalLedgerTab, type View } from "./workspaceModel";
import { RICHER_VIEW_PRELOAD_CONFIG, ViewContent } from "./views/ViewContent";

const loadContractEditorModal = () => import('../../../integrations/contractEntry').then((m) => ({ default: m.ContractEditorModal }));
const loadContractDetails = () => import("./ContractDetails").then((m) => ({ default: m.ContractDetails }));
const loadInputDraftList = () => import("./InputDraftList").then((m) => ({ default: m.InputDraftList }));
const loadWorkflowModal = () => import("./workflows/WorkflowModal").then((m) => ({ default: m.WorkflowModal }));
const loadTradeLineageDrawer = () => import("./components/lineage/TradeLineageDrawer").then((m) => ({ default: m.TradeLineageDrawer }));
const ContractEditorModal = lazy(loadContractEditorModal);
const ContractDetails = lazy(loadContractDetails);
const InputDraftList = lazy(loadInputDraftList);
const WorkflowModal = lazy(loadWorkflowModal);
const TradeLineageDrawer = lazy(loadTradeLineageDrawer);

type NavigationSubviews = {
  business: BusinessLedgerView;
  globalLedger: GlobalLedgerTab;
  contracts: ContractViewMode;
  finance: FinanceSubview;
};

type CompletedDraftDestination =
  | { kind: "business"; deal: TradeDeal; tab: BusinessMapTab; label: string }
  | { kind: "globalLedger"; tab: GlobalLedgerTab; label: string }
  | { kind: "fulfillmentCosting"; label: string };

function completedDraftDestination(draft: InputDraft, boot: Bootstrap): CompletedDraftDestination | null {
  const completedResourceType = draft.completedResourceType;
  const completedResourceId = draft.completedResourceId;
  if (!completedResourceType || !completedResourceId) return null;
  const business = (dealId: string | null | undefined, tab: BusinessMapTab, label: string) => {
    const deal = dealId ? boot.deals.find((row) => row.id === dealId) : undefined;
    return deal ? { kind: "business" as const, deal, tab, label } : null;
  };
  if (completedResourceType === "trade_deal") return business(completedResourceId, "overview", "业务记录");
  if (completedResourceType === "legal_contract") {
    const contract = boot.legalContracts.find((row) => row.id === completedResourceId);
    return business(contract?.dealId, "contracts", "合同记录") ?? (contract ? { kind: "globalLedger", tab: "contracts", label: "合同记录" } : null);
  }
  if (completedResourceType === "execution_basis") {
    const contract = boot.legalContracts.find((row) => row.executionBases?.some((basis) => basis.id === completedResourceId));
    return business(contract?.dealId, "contracts", "执行依据");
  }
  if (completedResourceType === "execution") return business(boot.executions.find((row) => row.id === completedResourceId)?.dealId, "orders", "订单记录");
  if (completedResourceType === "freight_order") {
    const freight = boot.freightOrders.find((row) => row.id === completedResourceId);
    const execution = freight?.allocations.map((allocation) => boot.executions.find((row) => row.id === allocation.executionId)).find(Boolean);
    return business(execution?.dealId, "orders", "运费记录") ?? { kind: "fulfillmentCosting", label: "运费记录" };
  }
  if (completedResourceType === "other_cost") return business(boot.otherCosts.find((row) => row.id === completedResourceId)?.dealId, "orders", "其他成本记录");
  if (completedResourceType === "settlement_period") return business(boot.settlementPeriods.find((row) => row.id === completedResourceId)?.dealId, "settlements", "对账记录");
  if (completedResourceType === "party" && boot.parties.some((row) => row.id === completedResourceId)) return { kind: "globalLedger", tab: "contracts", label: "合同管理" };
  return null;
}

const NAV_GROUPS = ["经营与财务", "合同与业务", "Folio", "设置与管理"] as const;
const RICHER_BRAND = appBrandFor("richer");
const RICHER_APP_SWITCH_OPTIONS = appSwitchOptionsFor("richer");

type NavGroup = (typeof NAV_GROUPS)[number];

const NAV: Array<{
  view: View;
  label: string;
  icon: typeof BarChart3;
  group: NavGroup;
  gated?: "audit" | "systemSettings";
}> = [
  { view: "analysis", label: "经营透视", icon: Gauge, group: "经营与财务" },
  { view: "allocationMatrix", label: "配货与毛利看板", icon: BarChart3, group: "经营与财务" },
  { view: "finance", label: "应收应付", icon: CalendarClock, group: "经营与财务" },
  { view: "business", label: "客户业务", icon: FolderKanban, group: "合同与业务" },
  { view: "businessLineage", label: "业务链路看板", icon: GitBranch, group: "合同与业务" },
  { view: "globalLedger", label: "合同管理", icon: FileText, group: "合同与业务" },
  { view: "fulfillmentCosting", label: "履约核算", icon: Calculator, group: "合同与业务" },
  { view: "folioGroups", label: "往来集团", icon: Users, group: "Folio" },
  { view: "folioCounterparties", label: "往来主体", icon: BookUser, group: "Folio" },
  { view: "folioOwnEntities", label: "我方主体", icon: Building2, group: "Folio" },
  { view: "folioProducts", label: "产品", icon: Package, group: "Folio" },
  { view: "folioContracts", label: "合同", icon: ScrollText, group: "Folio" },
  { view: "access", label: "权限与审计", icon: ShieldCheck, group: "设置与管理", gated: "audit" },
  { view: "settings", label: "Richer 设置", icon: Settings, group: "设置与管理", gated: "systemSettings" },
];

const DEFAULT_NAVIGATION_SUBVIEWS: NavigationSubviews = {
  business: "current",
  globalLedger: "contracts",
  contracts: "ledger",
  finance: "overview",
};

const BUSINESS_LEDGER_VIEWS = new Set<BusinessLedgerView>(["current", "full_cycle"]);

const GLOBAL_LEDGER_TABS = new Set<GlobalLedgerTab>(["contracts", "orders", "reconciliation"]);

const CONTRACT_VIEW_MODES = new Set<ContractViewMode>(["calendar", "ledger"]);

const FINANCE_SUBVIEWS = new Set<FinanceSubview>(["overview", "statements", "invoices", "payments", "reminders"]);

function readManualTabFromLocation(): ManualDefaultTabKey {
  const value = new URLSearchParams(window.location.search).get("manualTab");
  return value === "anatomy" || value === "rules" ? value : "flow";
}

function readNavigationState(): { requestedView: View | null; subviews: NavigationSubviews; manualTab: ManualDefaultTabKey; legacyTasksBookmark: boolean } {
  const params = new URLSearchParams(window.location.search);
  const requestedViewValue = params.get("view");
  const requestedSubview = params.get("subview");
  const legacyTasksBookmark = requestedViewValue === "tasks";
  const isFulfillmentBookmark =
    requestedViewValue === "fulfillmentCosting" ||
    requestedViewValue === "operations" ||
    (requestedViewValue === "globalLedger" && requestedSubview === "orders");
  const requestedView = legacyTasksBookmark
    ? "business"
    : requestedViewValue === "masterData"
      ? "folioCounterparties"
    : requestedViewValue === "entry" || requestedViewValue === "contract-entry"
      ? "analysis"
    : isFulfillmentBookmark
      ? "fulfillmentCosting"
    : requestedViewValue === "settlements"
      ? "finance"
    : requestedViewValue === "contracts"
      ? "globalLedger"
    : requestedViewValue === "manual"
      ? "manual"
      : NAV.some((item) => item.view === requestedViewValue) ? requestedViewValue as View : null;
  const requestedLedgerView = params.get("ledgerView") ?? requestedSubview;
  const globalLedger = requestedViewValue === "contracts" ? "contracts" : GLOBAL_LEDGER_TABS.has(requestedSubview as GlobalLedgerTab) && requestedSubview !== "orders" ? requestedSubview as GlobalLedgerTab : DEFAULT_NAVIGATION_SUBVIEWS.globalLedger;
  const finance: FinanceSubview = requestedViewValue === "settlements"
    ? "statements"
    : FINANCE_SUBVIEWS.has(requestedSubview as FinanceSubview)
      ? requestedSubview as FinanceSubview
      : DEFAULT_NAVIGATION_SUBVIEWS.finance;
  return {
    requestedView,
    legacyTasksBookmark,
    manualTab: readManualTabFromLocation(),
    subviews: {
      business: requestedView === "business" && BUSINESS_LEDGER_VIEWS.has(requestedSubview as BusinessLedgerView)
        ? requestedSubview as BusinessLedgerView
        : DEFAULT_NAVIGATION_SUBVIEWS.business,
      globalLedger,
      contracts: (requestedViewValue === "contracts" || requestedView === "globalLedger" || requestedView === "business") && CONTRACT_VIEW_MODES.has(requestedLedgerView as ContractViewMode)
        ? requestedLedgerView as ContractViewMode
        : DEFAULT_NAVIGATION_SUBVIEWS.contracts,
      finance,
    },
  };
}

function replaceNavigationState(view: View, subviews: NavigationSubviews, manualTab: ManualDefaultTabKey = "flow") {
  const params = new URLSearchParams(window.location.search);
  params.set("view", view);
  if (view === "business") {
    params.set("subview", subviews.business);
    if (params.get("tab") === "contracts") params.set("ledgerView", subviews.contracts);
  }
  else if (view === "finance") {
    params.set("subview", subviews.finance);
  }
  else if (view === "globalLedger") {
    params.delete("subview");
    params.set("ledgerView", subviews.contracts);
  }
  else params.delete("subview");
  if (view === "manual") {
    params.set("manualTab", manualTab);
  } else {
    params.delete("manualTab");
  }
  if (view !== "globalLedger" && view !== "business") params.delete("ledgerView");
  if (view !== "business") {
    params.delete("layout");
    params.delete("customerGroup");
    params.delete("businessPortfolio");
    params.delete("deal");
    params.delete("highlightDeal");
    params.delete("highlightContract");
    params.delete("from");
    params.delete("tab");
    params.delete("filter");
  }
  if (view !== "businessLineage") {
    params.delete("lineageCustomer");
    params.delete("lineageAnchorKind");
    params.delete("lineageAnchorId");
    params.delete("lineageStatus");
  }
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

function roleSummary(actor: Bootstrap['actor']) {
  return actor.isPlatformAdmin ? '系统管理员' : '普通用户'
}

function defaultViewForRole(role: Bootstrap["actor"]["role"]): View {
  if (role === "finance") return "finance";
  return "analysis";
}

function allowed(boot: Bootstrap, item: (typeof NAV)[number]) {
  return !item.gated ||
    (item.gated === "audit" && boot.capabilities.viewAudit) ||
    (item.gated === "systemSettings" && (boot.capabilities.manageApiSettings || boot.capabilities.manageMasterData));
}

function apiStatus(cause: unknown) {
  return cause instanceof ApiError ? cause.status : 0;
}

export default function App() {
  const [shellSnapshot] = useState(() => readShellSessionSnapshot());
  const [initialNavigation] = useState(readNavigationState);
  const { boot, setBoot, loading, failure, refresh } = useBootstrapRefresh();
  const [view, setView] = useState<View>(initialNavigation.requestedView ?? "analysis");
  const [businessLedgerView, setBusinessLedgerView] = useState<BusinessLedgerView>(initialNavigation.subviews.business);
  const [globalLedgerTab, setGlobalLedgerTab] = useState<GlobalLedgerTab>(initialNavigation.subviews.globalLedger);
  const [contractViewMode, setContractViewMode] = useState<ContractViewMode>(initialNavigation.subviews.contracts);
  const [financeSubview, setFinanceSubview] = useState<FinanceSubview>(initialNavigation.subviews.finance);
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(initialNavigation.manualTab);
  const [businessMapDealSelected, setBusinessMapDealSelected] = useState(() => Boolean(readBusinessMapLocation().dealId));
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>({ kind: null });
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [draftResumeError, setDraftResumeError] = useState("");
  const [draftCompletionMessage, setDraftCompletionMessage] = useState("");
  const restoredDraftRef = useRef(false);
  const [logoutError, setLogoutError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [folioWorkspaceDirty, setFolioWorkspaceDirty] = useState(false);
  const [folioRefreshError, setFolioRefreshError] = useState("");
  const [folioContractRecordId, setFolioContractRecordId] = useState<string | null>(null);
  const folioContractLookupSeq = useRef(0);
  const { confirm: confirmExit, confirmDialog: exitConfirmDialog } = useConfirmDialog();
  useEffect(() => {
    const forwardFolioSessionExpired = () => {
      window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT));
    };
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired);
    return () => window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired);
  }, []);
  const sessionExpired = useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled: Boolean(boot) && !loggingOut,
    passAuthKeepAlive: richerApi.refreshPassAuthSession,
    sessionExpiredEventName: RICHER_SESSION_EXPIRED_EVENT,
  });
  const deletionNoticeAdapter = useMemo<DeletionNoticeAdapter>(() => ({
    load: (signal) => folioNoticeRequest('/deletion-notices?app=richer', { signal }),
    markRead: (id) => folioNoticeRequest(`/deletion-notices/${encodeURIComponent(id)}/read?app=richer`, { method: 'POST', body: JSON.stringify({}) }),
    restore: (id, version) => folioNoticeRequest(`/deletions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ version }) }),
    bindRestore: (id, version, externalId) => folioNoticeRequest(`/deletions/${encodeURIComponent(id)}/restore-binding`, { method: 'POST', body: JSON.stringify({ version, externalId, confirmed: true }) }),
  }), []);
  const initialViewApplied = useRef(false);
  const workflowReturnFocusRef = useRef<HTMLElement | null>(null);
  const load = useCallback(async (options?: { quiet?: boolean }) => {
    try {
      const nextBoot = await refresh({ quiet: options?.quiet })
      setFolioRefreshError("");
      if (!initialViewApplied.current) {
        initialViewApplied.current = true;
        const initialNav = NAV.filter((item) => allowed(nextBoot, item));
        const roleDefault = defaultViewForRole(nextBoot.actor.role);
        const fallbackView = initialNav.some((item) => item.view === roleDefault) ? roleDefault : initialNav[0]?.view ?? "analysis";
        const initialView = initialNavigation.requestedView === "manual"
          || (initialNavigation.requestedView && initialNav.some((item) => item.view === initialNavigation.requestedView))
          ? initialNavigation.requestedView
          : fallbackView;
        setView(initialView);
        if (initialNavigation.legacyTasksBookmark) {
          const params = new URLSearchParams(window.location.search);
          params.set("filter", "closure-gaps");
          params.set("layout", "tree");
          window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`);
        }
        replaceNavigationState(initialView, initialNavigation.subviews, initialNavigation.manualTab);
      }
      return nextBoot;
    } catch {
      return undefined;
    }
  }, [initialNavigation, refresh]);
  const initialMountQuiet = useRef(Boolean(boot));
  useEffect(() => {
    void load({ quiet: initialMountQuiet.current });
  }, [load]);
  useEffect(() => {
    if (view !== "business") setBusinessMapDealSelected(false);
    if (!FOLIO_CATALOG_VIEWS.has(view)) setFolioWorkspaceDirty(false);
  }, [view]);
  const nav = useMemo(
    () => (boot ? NAV.filter((item) => allowed(boot, item)) : []),
    [boot],
  );
  const accessibleViews = useMemo<ReadonlySet<View>>(
    () => new Set<View>(nav.map((item) => item.view)),
    [nav],
  );
  const richerPreloadItems = useMemo<ChunkPreloadItem[]>(() => {
    if (!boot) return [];
    const items: ChunkPreloadItem[] = [];
    for (const item of nav) {
      const config = RICHER_VIEW_PRELOAD_CONFIG[item.view];
      if (config) {
        items.push({ key: item.view, load: config.load, priority: config.priority });
      }
    }
    const manualConfig = RICHER_VIEW_PRELOAD_CONFIG.manual;
    if (manualConfig) {
      items.push({ key: "manual", load: manualConfig.load, priority: manualConfig.priority });
    }
    items.push(
      { key: "__contract-details__", load: loadContractDetails, priority: 2 },
      { key: "__workflow-modal__", load: loadWorkflowModal, priority: 2 },
      { key: "__input-draft-list__", load: loadInputDraftList, priority: 2 },
    );
    return items;
  }, [boot, nav]);
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(boot) && !loading,
    activeKey: view,
    items: richerPreloadItems,
  });
  const navigationSubviews = useMemo<NavigationSubviews>(() => ({
    business: businessLedgerView,
    globalLedger: globalLedgerTab,
    contracts: contractViewMode,
    finance: financeSubview,
  }), [businessLedgerView, contractViewMode, financeSubview, globalLedgerTab]);
  const confirmFolioExitIfDirty = useCallback(async () => {
    if (!FOLIO_CATALOG_VIEWS.has(view) || !folioWorkspaceDirty) return true;
    return confirmExit({
      title: "放弃未保存修改",
      message: "当前共同资料修改尚未保存。继续切换页面将丢失这些修改。",
      confirmLabel: "放弃修改",
    });
  }, [confirmExit, folioWorkspaceDirty, view]);
  const navigateToView = useCallback((nextView: View) => {
    if (nextView === view) return;
    if (!FOLIO_CATALOG_VIEWS.has(view) || !folioWorkspaceDirty) {
      setView(nextView);
      replaceNavigationState(nextView, navigationSubviews, manualTab);
      return;
    }
    void confirmFolioExitIfDirty().then((allowedToLeave) => {
      if (!allowedToLeave) return;
      setFolioWorkspaceDirty(false);
      setView(nextView);
      replaceNavigationState(nextView, navigationSubviews, manualTab);
    });
  }, [confirmFolioExitIfDirty, folioWorkspaceDirty, manualTab, navigationSubviews, view]);
  const navigateToBusinessDeal = useCallback((
    deal: TradeDeal,
    tab: BusinessMapTab,
    options?: { locateInTree?: boolean; highlightContractId?: string; fromView?: View },
  ) => {
    if (options?.locateInTree) {
      replaceBusinessMapLocation({
        customerGroupId: "",
        businessPortfolioId: "",
        dealId: "",
        tab,
        layout: "tree",
        highlightDealId: deal.id,
        highlightContractId: options.highlightContractId ?? "",
        fromView: options.fromView ?? view,
      });
    } else {
      replaceBusinessMapLocation({
        customerGroupId: deal.customerGroupId ?? "",
        businessPortfolioId: deal.businessPortfolioId ?? "",
        dealId: deal.id,
        tab,
        highlightDealId: "",
        highlightContractId: "",
        fromView: options?.fromView ?? view,
      });
    }
    setView("business");
  }, [view]);
  const navigateToGlobalLedger = useCallback((nextTab: GlobalLedgerTab) => {
    if (nextTab === "orders") {
      setView("fulfillmentCosting");
      replaceNavigationState("fulfillmentCosting", navigationSubviews);
      return;
    }
    setGlobalLedgerTab(nextTab);
    setView("globalLedger");
    replaceNavigationState("globalLedger", { ...navigationSubviews, globalLedger: nextTab });
  }, [navigationSubviews]);
  const changeBusinessLedgerView = useCallback((nextView: BusinessLedgerView) => {
    setBusinessLedgerView(nextView);
    if (view === "business") replaceNavigationState(view, { ...navigationSubviews, business: nextView });
  }, [navigationSubviews, view]);
  const changeGlobalLedgerTab = useCallback((nextTab: GlobalLedgerTab) => {
    setGlobalLedgerTab(nextTab);
    if (view === "globalLedger") replaceNavigationState(view, { ...navigationSubviews, globalLedger: nextTab });
  }, [navigationSubviews, view]);
  const changeContractViewMode = useCallback((nextView: ContractViewMode) => {
    setContractViewMode(nextView);
    if (view === "globalLedger" || view === "business") replaceNavigationState(view, { ...navigationSubviews, contracts: nextView });
  }, [navigationSubviews, view]);
  const changeFinanceSubview = useCallback((nextSubview: FinanceSubview) => {
    setFinanceSubview(nextSubview);
    if (view === "finance") replaceNavigationState("finance", { ...navigationSubviews, finance: nextSubview }, manualTab);
  }, [manualTab, navigationSubviews, view]);
  const changeManualTab = useCallback((nextTab: ManualDefaultTabKey) => {
    setManualTab(nextTab);
    if (view === "manual") replaceNavigationState("manual", navigationSubviews, nextTab);
  }, [navigationSubviews, view]);
  useEffect(() => {
    const onPopState = () => {
      const nextNav = readNavigationState();
      setManualTab(nextNav.manualTab);
      setFinanceSubview(nextNav.subviews.finance);
      if (nextNav.requestedView === "manual") {
        setView("manual");
      } else if (nextNav.requestedView && accessibleViews.has(nextNav.requestedView)) {
        setView(nextNav.requestedView);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [accessibleViews]);
  const recoverCompletedDraft = useCallback(async (draft: InputDraft) => {
    try {
      if (draft.status !== "completed") throw new ApiError("这份草稿尚未完成提交。", 409);
      const refreshedBoot = await load();
      if (!refreshedBoot) throw new ApiError("提交结果已保存，但暂时无法刷新业务数据。", 503);
      const destination = completedDraftDestination(draft, refreshedBoot);
      if (!destination) throw new ApiError("提交结果已保存，但对应记录当前不可访问。", 409);
      const url = new URL(window.location.href);
      url.searchParams.delete("inputDraftId");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      setSelection({ kind: null });
      setDraftsOpen(false);
      setDraftResumeError("");
      setDraftCompletionMessage(`已确认提交成功，现已打开${destination.label}。`);
      if (draft.completedResourceType === "legal_contract") {
        const contract = refreshedBoot.legalContracts.find(row => row.id === draft.completedResourceId);
        if (contract) {
          setSelection({ kind: "contractDetails", contract });
          return;
        }
      }
      if (destination.kind === "business") {
        replaceBusinessMapLocation({ customerGroupId: destination.deal.customerGroupId ?? "", businessPortfolioId: destination.deal.businessPortfolioId ?? "", dealId: destination.deal.id, tab: destination.tab });
        setBusinessMapDealSelected(true);
        setView("business");
        return;
      }
      if (destination.kind === "globalLedger") {
        setGlobalLedgerTab(destination.tab);
        setView("globalLedger");
        replaceNavigationState("globalLedger", { ...navigationSubviews, globalLedger: destination.tab });
        return;
      }
      if (destination.kind === "fulfillmentCosting") {
        setView("fulfillmentCosting");
        replaceNavigationState("fulfillmentCosting", navigationSubviews);
        return;
      }
    } catch (cause) {
      setDraftResumeError(errorMessage(cause));
    }
  }, [load, navigationSubviews]);
  const refreshAfterFolioMutation = useCallback(async () => {
    setFolioRefreshError("");
    try {
      await refresh({ quiet: true, customerTitles: true });
    } catch (cause) {
      if ((cause instanceof DOMException && cause.name === "AbortError") || (cause && typeof cause === "object" && "name" in cause && (cause as { name?: string }).name === "AbortError")) {
        return;
      }
      setFolioRefreshError(errorMessage(cause, "业务目录刷新失败，请重试。"));
    }
  }, [refresh]);
  const openFolioContract = useCallback(async (target: { recordId?: string | null; code?: string | null }) => {
    const directId = target.recordId?.trim();
    if (directId) {
      folioContractLookupSeq.current += 1;
      setFolioContractRecordId(directId);
      return;
    }
    const code = target.code?.trim();
    if (!code) return;
    const seq = ++folioContractLookupSeq.current;
    try {
      const folioBoot = await folioApi.bootstrap();
      if (folioContractLookupSeq.current !== seq) return;
      const normalized = code.toLowerCase();
      const matched = folioBoot.records.find(
        (record) => record.kind === "contracts" && (record.code?.trim().toLowerCase() === normalized || record.id === code),
      );
      if (matched) {
        setFolioContractRecordId(matched.id);
      } else {
        notify(`未在共同资料中找到合同 ${code}`, "error");
      }
    } catch (cause) {
      if (folioContractLookupSeq.current !== seq) return;
      notify(errorMessage(cause, `无法打开合同 ${code}`), "error");
    }
  }, []);
  useEffect(() => {
    if (!boot || restoredDraftRef.current || isReadOnlyPreviewActive()) return;
    restoredDraftRef.current = true;
    const id = new URLSearchParams(window.location.search).get("inputDraftId");
    if (!id) return;
    void inputDraftApi.get(id).then((draft) => {
      if (draft.status === "completed") {
        void recoverCompletedDraft(draft);
        return;
      }
      setSelection(selectionFromInputDraft(draft, boot));
    }).catch((cause) => setDraftResumeError(errorMessage(cause)));
  }, [boot, recoverCompletedDraft]);
  useEffect(() => {
    if (!boot || !initialViewApplied.current || view === "manual" || !nav.length || nav.some((item) => item.view === view)) return;
    const roleDefault = defaultViewForRole(boot.actor.role);
    const fallbackView = nav.some((item) => item.view === roleDefault) ? roleDefault : nav[0]!.view;
    setView(fallbackView);
    replaceNavigationState(fallbackView, navigationSubviews, manualTab);
  }, [boot, manualTab, nav, navigationSubviews, view]);
  useEffect(() => {
    if (boot) {
      writeShellSessionSnapshot({
        authUserId: boot.actor.authUserId,
        displayName: boot.actor.displayName,
        isPlatformAdmin: boot.actor.isPlatformAdmin === true || boot.actor.role === "admin",
      });
    } else if (failure) {
      const status = apiStatus(failure);
      if (status === 401 || status === 403) clearShellSessionSnapshot();
    }
  }, [boot, failure]);
  const logout = async () => {
    setLogoutError("");
    setLoggingOut(true);
    try {
      await richerApi.logout();
      clearShellSessionSnapshot();
      clearAllSwrCaches();
      notifySessionRevoked();
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.richer}`);
    } catch (cause) {
      setLogoutError(errorMessage(cause));
    } finally {
      setLoggingOut(false);
    }
  };
  const renderShellHost = (authUserId: string | null, disabled: boolean, children: import("react").ReactNode, userLabel?: string) => (
    <AccountThemeProvider toastEventName="richer:toast" authUserId={authUserId}>
      <SummaryPreferencesProvider appId="richer" userId={isReadOnlyPreviewActive() ? null : authUserId}>
        <RicherTableViewProvider authUserId={authUserId} userLabel={userLabel}>
          <FeishuSettingsProvider key={authUserId ?? "anonymous"} disabled={disabled}>
            {children}
          </FeishuSettingsProvider>
        </RicherTableViewProvider>
      </SummaryPreferencesProvider>
    </AccountThemeProvider>
  );
  if (loading && !shellSnapshot)
    return <FullscreenState loading><LoadingState message="正在加载 Richer…" /></FullscreenState>;
  if (loading && shellSnapshot) {
    const shellGroups = NAV_GROUPS.map((group) => {
      const items = NAV.filter((item) => item.group === group && (!item.gated || shellSnapshot.isPlatformAdmin));
      if (!items.length) return null;
      if (group === "Folio") {
        return <SidebarFolioGroup key={group} label={group}>{items.map(({ view: key, label, icon: Icon }) => <div aria-hidden="true" className={view === key ? "nav-item nav-item--active" : "nav-item"} key={key}><Icon aria-hidden="true" size={17} /><span>{label}</span></div>)}</SidebarFolioGroup>;
      }
      return <SidebarNavGroup key={group} label={group}>{items.map(({ view: key, label, icon: Icon }) => <div aria-hidden="true" className={view === key ? "nav-item nav-item--active" : "nav-item"} key={key}><Icon aria-hidden="true" size={17} /><span>{label}</span></div>)}</SidebarNavGroup>;
    });
    return renderShellHost(
      shellSnapshot.authUserId,
      true,
      <AppShell
        appSwitchOptions={RICHER_APP_SWITCH_OPTIONS}
        brand={RICHER_BRAND}
        collapsed={collapsed}
        version={getAppReleaseVersion("richer")}
        footer={
          <SidebarUserMenu userIdentity={{ displayName: shellSnapshot.displayName, role: shellSnapshot.isPlatformAdmin ? "系统管理员" : "普通用户" }}>
            <SidebarUserMenuAction icon={<LogOut aria-hidden="true" size={16} />} disabled label="退出登录" onClick={() => undefined} />
          </SidebarUserMenu>
        }
        mobile={{ subtitle: shellSnapshot.displayName, menuOpen: false, onToggleMenu: () => undefined, menu: null }}
        nav={
          <nav aria-label="Richer 主导航" className="nav-list richer-nav">
            {shellGroups}
            <div aria-hidden="true" className={view === "manual" ? "nav-item nav-item--active" : "nav-item"}>
              <BookOpen aria-hidden="true" size={16} />
              <span>操作指南</span>
            </div>
          </nav>
        }
        onToggleCollapsed={() => setCollapsed((value) => !value)}
      >
        <LoadingState variant="page" message="正在加载 Richer…" />
      </AppShell>,
    );
  }
  if (failure) {
    const status = apiStatus(failure);
    if (status === 401)
      return (
        <PassAuthRedirectScreen eyebrow={RICHER_BRAND.subtitle} module="richer" />
      );
    if (status === 403)
      return (
        <AccessDeniedScreen
          eyebrow={RICHER_BRAND.subtitle}
          heading="暂无 Richer 访问权限"
          message={errorMessage(failure)}
        />
      );
    return (
      <FullscreenState>
        <ErrorState
          title="Richer 未能加载"
          message={errorMessage(failure)}
          action={<Button onClick={() => void load()}>重新加载</Button>}
        />
      </FullscreenState>
    );
  }
  if (!boot) return null;
  const navigationItem = ({ view: key, label, icon: Icon }: (typeof nav)[number], mobile = false) => (
    <button
      aria-current={view === key ? "page" : undefined}
      className={mobile ? `mobile-menu__item${view === key ? " mobile-menu__item--active" : ""}` : view === key ? "nav-item nav-item--active" : "nav-item"}
      key={key}
      type="button"
      {...(!mobile ? getPreloadProps(key) : undefined)}
      onClick={() => {
        navigateToView(key);
        setMenuOpen(false);
      }}
    >
      <Icon aria-hidden="true" size={17} />
      <span>{label}</span>
    </button>
  );
  const navigationGroups = NAV_GROUPS.map((group) => {
    const items = nav.filter((item) => item.group === group);
    if (!items.length) return null;
    if (group === "Folio") {
      return <SidebarFolioGroup key={group} label={group}>{items.map(item => navigationItem(item))}</SidebarFolioGroup>;
    }
    return <SidebarNavGroup key={group} label={group}>{items.map(item => navigationItem(item))}</SidebarNavGroup>;
  });
  const navigation = (
    <nav aria-label="Richer 主导航" className="nav-list richer-nav">
      {navigationGroups}
      <button
        aria-current={view === "manual" ? "page" : undefined}
        className={view === "manual" ? "nav-item nav-item--active" : "nav-item"}
        title="操作指南"
        type="button"
        {...getPreloadProps("manual")}
        onClick={() => {
          navigateToView("manual");
          setMenuOpen(false);
        }}
      >
        <BookOpen aria-hidden="true" size={16} />
        <span>操作指南</span>
      </button>
    </nav>
  );
  const title = view === "manual" ? "操作指南" : NAV.find((item) => item.view === view)?.label ?? "Richer";
  const roleLabel = roleSummary(boot.actor);
  const openWorkflow = (next: Selection) => {
    const rowAnchor = document.querySelector<HTMLElement>("[data-menu-open='true']");
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    workflowReturnFocusRef.current = rowAnchor ?? (activeElement?.isConnected ? activeElement : null);
    const url = new URL(window.location.href);
    if (next.inputDraftId) url.searchParams.set("inputDraftId", next.inputDraftId);
    else url.searchParams.delete("inputDraftId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    setSelection(next);
  };
  const closeWorkflow = () => {
    const returnTarget = workflowReturnFocusRef.current;
    workflowReturnFocusRef.current = null;
    setSelection({ kind: null });
    const url = new URL(window.location.href);
    url.searchParams.delete("inputDraftId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    window.setTimeout(() => returnTarget?.isConnected && returnTarget.focus({ preventScroll: true }), 0);
  };
  const inspectDeletionReference = (reference: DeleteReference) => {
    if (reference.documentId) { const document = boot.documents.find(row => row.id === reference.documentId); if (document) void downloadDocument(document); return; }
    const target = reference.target;
    const contract = target?.kind === "contracts" ? boot.legalContracts.find(row => row.id === target.id) : undefined;
    const dealId = reference.dealId ?? (target?.kind === "contractLinks" ? boot.contractLinks.find(row => row.id === target.id)?.dealId : undefined) ?? contract?.dealId ?? (target?.kind === "deals" ? target.id : undefined);
    if (dealId) {
      const deal = boot.deals.find(row => row.id === dealId);
      if (deal) {
        replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: reference.tab ?? (contract || target?.kind === "contractLinks" ? "contracts" : "overview") });
        // A full navigation also restores an already-mounted map from its URL.
        window.location.assign(window.location.href);
      }
      return;
    }
    if (!target) { navigateToView("fulfillmentCosting"); return; }
    if (target.kind === "portfolios") { const row = boot.businessPortfolios.find(row => row.id === target.id); if (row && boot.capabilities.manageBusinessPortfolios) openWorkflow({ kind: "businessPortfolioEdit", businessPortfolio: row }); return; }
    if (!boot.capabilities.manageMasterData) { notify("请联系有资料维护权限的管理员处理。", "info"); return; }
    if (target.kind === "customerGroups") openWorkflow({ kind: "customerGroupEdit", customerGroup: boot.customerGroups.find(row => row.id === target.id) });
    if (target.kind === "parties") openWorkflow({ kind: "partyEdit", party: boot.parties.find(row => row.id === target.id) });
    if (target.kind === "products") openWorkflow({ kind: "productEdit", product: boot.products.find(row => row.id === target.id) });
    if (target.kind === "categories") openWorkflow({ kind: "categoryEdit", category: boot.categories.find(row => row.id === target.id) });
    if (target.kind === "entities") openWorkflow({ kind: "ownEntityEdit", ownEntity: boot.ownEntities.find(row => row.id === target.id) });
  };
  const showDeletionNotices = !isReadOnlyPreviewActive();
  const showWorkflowActions = view !== "settings" && !(view === "business" && businessMapDealSelected);
  const pageActions = showDeletionNotices || showWorkflowActions ? (
    <PageActions>
      {showDeletionNotices ? <DeletionNoticeCenter identityKey={boot.actor.authUserId} adapter={deletionNoticeAdapter} /> : null}
      {showWorkflowActions ? (
        <Button icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新</Button>
      ) : null}
    </PageActions>
  ) : undefined;
  const viewNotices = <>
    {folioRefreshError ? <ErrorState title="资料已保存，业务目录刷新失败" message={folioRefreshError} action={<Button onClick={() => void refreshAfterFolioMutation()}>重试刷新</Button>} /> : null}
    {draftResumeError ? <ErrorState message={draftResumeError} action={<Button onClick={() => { setDraftResumeError(""); setDraftsOpen(true); }}>查看我的草稿</Button>} /> : null}
    {draftCompletionMessage ? <SuccessState message={draftCompletionMessage} /> : null}
  </>;
  const handleBusinessPortfolioCreated = (portfolio: Bootstrap["businessPortfolios"][number]) => {
    setBoot((current) => current ? {
      ...current,
      businessPortfolios: [...current.businessPortfolios.filter((item) => item.id !== portfolio.id), portfolio],
    } : current);
  };
  const handleDealCreated = (deal: TradeDeal) => {
    setBoot((current) => current ? {
      ...current,
      deals: [...current.deals.filter((item) => item.id !== deal.id), deal],
    } : current);
  };
  const resumeDraft = (draft: InputDraft) => {
    try {
      openWorkflow(selectionFromInputDraft(draft, boot));
      setDraftsOpen(false);
      setDraftResumeError("");
    } catch (cause) {
      setDraftResumeError(errorMessage(cause));
    }
  };
  const viewContent = <ViewContent
    boot={boot}
    view={view}
    businessLedgerView={businessLedgerView}
    globalLedgerTab={globalLedgerTab}
    contractViewMode={contractViewMode}
    financeSubview={financeSubview}
    manualTab={manualTab}
    accessibleViews={accessibleViews}
    businessMapDealSelected={businessMapDealSelected}
    onBusinessLedgerViewChange={changeBusinessLedgerView}
    onGlobalLedgerTabChange={changeGlobalLedgerTab}
    onContractViewModeChange={changeContractViewMode}
    onFinanceSubviewChange={changeFinanceSubview}
    onManualTabChange={changeManualTab}
    onNavigate={navigateToView}
    onNavigateToBusinessDeal={navigateToBusinessDeal}
    onNavigateToGlobalLedger={navigateToGlobalLedger}
    onBusinessMapDealSelectedChange={setBusinessMapDealSelected}
    onOpen={openWorkflow}
    onReload={load}
    onFolioDirtyChange={setFolioWorkspaceDirty}
    onFolioRecordMutated={() => { void refreshAfterFolioMutation(); }}
    onOpenFolioContract={(target) => { void openFolioContract(target); }}
    pageTitle={title}
    pageActions={pageActions}
    pageNotices={viewNotices}
  />;
  return renderShellHost(
    boot.actor.authUserId,
    sessionExpired,
    <AppShell
      appSwitchOptions={RICHER_APP_SWITCH_OPTIONS}
      brand={RICHER_BRAND}
      collapsed={collapsed}
      version={getAppReleaseVersion("richer")}
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: boot.actor.displayName, role: roleLabel }}>
          <SidebarUserMenuAction
            icon={<LogOut aria-hidden="true" size={16} />}
            disabled={loggingOut}
            label={loggingOut ? "正在退出…" : "退出登录"}

            onClick={() => void logout()}
          />
</SidebarUserMenu>
      }
      mobile={{ productActions: <FeishuSettingsMobileAction />,
        subtitle: `${boot.actor.displayName}（${roleLabel}）`,
        menuOpen,
        onToggleMenu: () => setMenuOpen((open) => !open),
        menu: (
          <>
            {nav.map(item => navigationItem(item, true))}
            <button
              aria-current={view === "manual" ? "page" : undefined}
              className={view === "manual" ? "mobile-menu__item mobile-menu__item--active" : "mobile-menu__item"}
              type="button"
              onClick={() => {
                navigateToView("manual");
                setMenuOpen(false);
              }}
            >
              <BookOpen aria-hidden="true" size={16} />
              <span>操作指南</span>
            </button>
            <MobileMenuLogoutAction
                disabled={loggingOut}
                label={loggingOut ? "正在退出…" : "退出登录"}
                onLogout={() => void logout()}
              />
          </>
        ),
      }}
      nav={navigation}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>}
              className="logout-error-banner"
              message={logoutError}
            />
          ) : null}
          <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.richer}`} />
        </>
      }
    >
      <DeleteResolutionProvider boot={boot} onBeforeOpen={closeWorkflow} onInspect={inspectDeletionReference} onRefresh={() => refresh({ quiet: true, customerTitles: true })}>
        <ContentRefreshTransition
          preserveScroll={false}
          transitionIndex={view === "manual" ? nav.length : Math.max(0, nav.findIndex((item) => item.view === view))}
          transitionKey={view}
        >
          {viewContent}
        </ContentRefreshTransition>
        <Suspense fallback={null}>
        <InputDraftList open={draftsOpen} boot={boot} onClose={() => setDraftsOpen(false)} onResume={resumeDraft} onViewCompleted={(draft) => { void recoverCompletedDraft(draft); }} />
        {selection.kind === "lineage" && selection.lineageAnchor ? <TradeLineageDrawer
          open
          anchor={selection.lineageAnchor}
          onClose={closeWorkflow}
        /> : selection.kind === "contractDetails" && selection.contract ? <ContractDetails
          boot={boot} contract={boot.legalContracts.find(item => item.id === selection.contract?.id) ?? selection.contract} revisionId={selection.contractRevisionId} priceIntervalId={selection.contractPriceIntervalId}
          onClose={closeWorkflow} onOpen={openWorkflow} onReload={load} onGoToBusiness={deal => { closeWorkflow(); navigateToBusinessDeal(deal, "contracts"); }} onOpenFolioContract={(target) => { closeWorkflow(); void openFolioContract(target); }}
        /> : selection.kind ? <WorkflowModal
          key={`${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}:${selection.contract?.id ?? selection.deal?.id ?? selection.period?.id ?? selection.otherCost?.id ?? ""}:${selection.initialContractIds?.join(",") ?? ""}`}
          boot={boot}
          selection={selection}
          onClose={closeWorkflow}
          onNavigate={navigateToView}
          onOpenFolioContract={(target) => { void openFolioContract(target); }}
          onSwitchContractDirection={(direction) => openWorkflow({ ...selection, inputDraftId: undefined, inputDraftBaseVersion: undefined, contractDirection: direction })}
          onContractRegistered={draft => { closeWorkflow(); void recoverCompletedDraft(draft); }}
          onDraftPersisted={(id) => {
            const url = new URL(window.location.href);
            url.searchParams.set("inputDraftId", id);
            window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
          }}
          onOwnEntityCreated={(ownEntity) => setBoot((current) => current ? {
            ...current,
            ownEntities: [...current.ownEntities.filter((item) => item.id !== ownEntity.id), ownEntity],
          } : current)}
          onCustomerGroupCreated={(customerGroup) => setBoot((current) => current ? {
            ...current,
            customerGroups: [...current.customerGroups.filter((item) => item.id !== customerGroup.id), customerGroup],
          } : current)}
          onBusinessPortfolioCreated={handleBusinessPortfolioCreated}
          onDealCreated={handleDealCreated}
          onOpenContract={(contract) => openWorkflow({ kind: "contractDetails", contract })}
          onSaved={(message, tone = "success") => {
            closeWorkflow();
            if (message) notify(message, tone);
            void load();
          }}
        /> : null}
        <ContractEditorModal
          open={Boolean(folioContractRecordId)}
          apiBasePath={TRADA_API_BASE_PATHS.richer}
          sessionExpiredEventName={RICHER_SESSION_EXPIRED_EVENT}
          contractId={folioContractRecordId}
          readOnly
          onClose={() => setFolioContractRecordId(null)}
          onOpenDuplicateContract={(dup) => setFolioContractRecordId(dup.id)}
        />
        </Suspense>
        {exitConfirmDialog}
      </DeleteResolutionProvider>
    </AppShell>,
  );
}
