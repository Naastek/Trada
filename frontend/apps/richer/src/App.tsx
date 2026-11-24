import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { MobileAppSwitch, SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { useBootstrapRefresh } from "./useBootstrapRefresh"
import { getAppReleaseVersion } from "@trada/shared/releaseVersions"
import { TRADA_DEPLOY_BASE_PATHS,TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology"
import { appSwitchOptionsFor } from "@trada/ui/appSwitch"
import { AccessDeniedScreen,PassAuthRedirectScreen,SessionExpiredDialog } from "@trada/ui/authScreens"
import { Button } from "@trada/ui/controls"
import { SummaryPreferencesProvider } from "@trada/ui/dynamicSummary"
import { SelectField } from "@trada/ui/form"
import { PageActions } from "@trada/ui/layout"
import { notifySessionRevoked,useIdleSessionGuard } from "@trada/ui/sessionGuard"
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { AppShell,MobileMenuLogoutAction } from "@trada/ui/shell"
import { ErrorState,FullscreenState,LoadingState,SuccessState } from "@trada/ui/states"
import { Modal, Panel, Page } from "@trada/ui/surfaces"
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from "@trada/ui/deletionNotices"
import { BarChart3,BookOpenCheck,Building2,FileText,Gauge,LogOut,Plus,RefreshCw,Settings,ShieldCheck } from "lucide-react"
import { useCallback,useEffect,useMemo,useRef,useState } from "react"
import { ApiError,folioNoticeRequest,RICHER_SESSION_EXPIRED_EVENT,richerApi,type Bootstrap,type TradeDeal } from "./api"
import { DeleteResolutionProvider } from "./DeleteResolution"
import type { DeleteReference } from "./deletionPlan"
import { inputDraftApi,type InputDraft } from "./inputDraftApi"
import { ContractDetails } from "./ContractDetails"
import { InputDraftList } from "./InputDraftList"
import { notify } from "./toast"
import { ViewContent } from "./views/ViewContent"
import { selectionFromInputDraft } from "./workflowDraftState"
import { WorkflowModal } from "./workflows/WorkflowModal"
import { type Selection } from "./workflowTypes"
import { downloadDocument, errorMessage, readBusinessMapLocation, replaceBusinessMapLocation, type BusinessLedgerView, type BusinessMapTab, type ContractViewMode, type GlobalLedgerTab, type MasterDataSection, type View } from "./workspaceModel";

type NavigationSubviews = {
  business: BusinessLedgerView;
  globalLedger: GlobalLedgerTab;
  contracts: ContractViewMode;
  masterData: MasterDataSection;
};

type CompletedDraftDestination =
  | { kind: "business"; deal: TradeDeal; tab: BusinessMapTab; label: string }
  | { kind: "globalLedger"; tab: GlobalLedgerTab; label: string }
  | { kind: "masterData"; section: MasterDataSection; label: string };

function completedDraftDestination(draft: InputDraft, boot: Bootstrap): CompletedDraftDestination | null {
  const completedResourceType = draft.completedResourceType;
  const completedResourceId = draft.completedResourceId;
  if (!completedResourceType || !completedResourceId) return null;
  const business = (dealId: string | null | undefined, tab: BusinessMapTab, label: string) => {
    const deal = dealId ? boot.deals.find((row) => row.id === dealId) : undefined;
    return deal ? { kind: "business" as const, deal, tab, label } : null;
  };
  if (completedResourceType === "trade_deal") return business(completedResourceId, "overview", "业务记录");
  if (completedResourceType === "legal_contract") return business(boot.legalContracts.find((row) => row.id === completedResourceId)?.dealId, "contracts", "合同记录");
  if (completedResourceType === "execution_basis") {
    const contract = boot.legalContracts.find((row) => row.executionBases?.some((basis) => basis.id === completedResourceId));
    return business(contract?.dealId, "contracts", "执行依据");
  }
  if (completedResourceType === "execution") return business(boot.executions.find((row) => row.id === completedResourceId)?.dealId, "orders", "订单记录");
  if (completedResourceType === "freight_order") {
    const freight = boot.freightOrders.find((row) => row.id === completedResourceId);
    const execution = freight?.allocations.map((allocation) => boot.executions.find((row) => row.id === allocation.executionId)).find(Boolean);
    return business(execution?.dealId, "orders", "运费记录") ?? { kind: "globalLedger", tab: "orders", label: "运费记录" };
  }
  if (completedResourceType === "other_cost") return business(boot.otherCosts.find((row) => row.id === completedResourceId)?.dealId, "orders", "其他成本记录");
  if (completedResourceType === "settlement_period") return business(boot.settlementPeriods.find((row) => row.id === completedResourceId)?.dealId, "settlements", "对账记录");
  if (completedResourceType === "party" && boot.parties.some((row) => row.id === completedResourceId)) return { kind: "masterData", section: "parties", label: "往来主体资料" };
  return null;
}

const NAV_GROUPS = ["经营分析", "业务中心", "资料与治理"] as const;
const RICHER_APP_SWITCH_OPTIONS = appSwitchOptionsFor("richer");

type NavGroup = (typeof NAV_GROUPS)[number];

const NAV: Array<{
  view: View;
  label: string;
  icon: typeof BarChart3;
  group: NavGroup;
  gated?: "audit" | "systemSettings";
}> = [
  { view: "analysis", label: "经营看板", icon: Gauge, group: "经营分析" },
  { view: "business", label: "业务地图", icon: BookOpenCheck, group: "业务中心" },
  { view: "globalLedger", label: "全局台账", icon: FileText, group: "业务中心" },
  { view: "masterData", label: "资料中心", icon: Building2, group: "资料与治理" },
  { view: "access", label: "权限与审计", icon: ShieldCheck, group: "资料与治理", gated: "audit" },
  { view: "settings", label: "系统设置", icon: Settings, group: "资料与治理", gated: "systemSettings" },
];

const DEFAULT_NAVIGATION_SUBVIEWS: NavigationSubviews = {
  business: "current",
  globalLedger: "contracts",
  contracts: "ledger",
  masterData: "customerGroups",
};

const BUSINESS_LEDGER_VIEWS = new Set<BusinessLedgerView>(["current", "full_cycle"]);

const GLOBAL_LEDGER_TABS = new Set<GlobalLedgerTab>(["contracts", "orders", "reconciliation"]);

const CONTRACT_VIEW_MODES = new Set<ContractViewMode>(["calendar", "ledger"]);

const MASTER_DATA_SECTION_VALUES = new Set<MasterDataSection>(["entities", "customerGroups", "parties", "categories", "products"]);

function readNavigationState(): { requestedView: View | null; subviews: NavigationSubviews; legacyTasksBookmark: boolean } {
  const params = new URLSearchParams(window.location.search);
  const requestedViewValue = params.get("view");
  const legacyTasksBookmark = requestedViewValue === "tasks";
  const requestedView = legacyTasksBookmark
    ? "business"
    : requestedViewValue === "contracts" || requestedViewValue === "operations" || requestedViewValue === "settlements"
      ? "globalLedger"
      : NAV.some((item) => item.view === requestedViewValue) ? requestedViewValue as View : null;
  const requestedSubview = params.get("subview");
  const requestedLedgerView = params.get("ledgerView") ?? requestedSubview;
  const globalLedger = requestedViewValue === "operations" ? "orders" : requestedViewValue === "settlements" ? "reconciliation" : requestedViewValue === "contracts" ? "contracts" : GLOBAL_LEDGER_TABS.has(requestedSubview as GlobalLedgerTab) ? requestedSubview as GlobalLedgerTab : DEFAULT_NAVIGATION_SUBVIEWS.globalLedger;
  return {
    requestedView,
    legacyTasksBookmark,
    subviews: {
      business: requestedView === "business" && BUSINESS_LEDGER_VIEWS.has(requestedSubview as BusinessLedgerView)
        ? requestedSubview as BusinessLedgerView
        : DEFAULT_NAVIGATION_SUBVIEWS.business,
      globalLedger,
      contracts: (requestedViewValue === "contracts" || requestedView === "globalLedger" || requestedView === "business") && CONTRACT_VIEW_MODES.has(requestedLedgerView as ContractViewMode)
        ? requestedLedgerView as ContractViewMode
        : DEFAULT_NAVIGATION_SUBVIEWS.contracts,
      masterData: requestedView === "masterData" && MASTER_DATA_SECTION_VALUES.has(requestedSubview as MasterDataSection)
        ? requestedSubview as MasterDataSection
        : DEFAULT_NAVIGATION_SUBVIEWS.masterData,
    },
  };
}

function replaceNavigationState(view: View, subviews: NavigationSubviews) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", view);
  if (view === "business") {
    params.set("subview", subviews.business);
    if (params.get("tab") === "contracts") params.set("ledgerView", subviews.contracts);
  }
  else if (view === "globalLedger") {
    params.set("subview", subviews.globalLedger);
    if (subviews.globalLedger === "contracts") params.set("ledgerView", subviews.contracts);
    else params.delete("ledgerView");
  }
  else if (view === "masterData") params.set("subview", subviews.masterData);
  else params.delete("subview");
  if (view !== "globalLedger" && view !== "business") params.delete("ledgerView");
  if (view !== "business") {
    params.delete("layout");
    params.delete("customerGroup");
    params.delete("businessPortfolio");
    params.delete("deal");
    params.delete("tab");
    params.delete("filter");
  }
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

function roleSummary(actor: Bootstrap['actor']) {
  if (actor.isPlatformAdmin) return '管理员'
  if (actor.role === 'sales') return '业务员'
  if (actor.role === 'finance') return '财务'
  return '管理员'
}

function defaultViewForRole(role: Bootstrap["actor"]["role"]): View {
  return role === "sales" ? "business" : "analysis";
}

function allowed(boot: Bootstrap, item: (typeof NAV)[number]) {
  return !item.gated ||
    (item.gated === "audit" && boot.capabilities.viewAudit) ||
    (item.gated === "systemSettings" && (boot.capabilities.manageApiSettings || boot.capabilities.rebuildReporting));
}

function apiStatus(cause: unknown) {
  return cause instanceof ApiError ? cause.status : 0;
}

export default function App() {
  const [initialNavigation] = useState(readNavigationState);
  const { boot, setBoot, loading, failure, commonDataError, refresh } = useBootstrapRefresh();
  const [view, setView] = useState<View>(initialNavigation.requestedView ?? "analysis");
  const [businessLedgerView, setBusinessLedgerView] = useState<BusinessLedgerView>(initialNavigation.subviews.business);
  const [globalLedgerTab, setGlobalLedgerTab] = useState<GlobalLedgerTab>(initialNavigation.subviews.globalLedger);
  const [contractViewMode, setContractViewMode] = useState<ContractViewMode>(initialNavigation.subviews.contracts);
  const [masterDataSection, setMasterDataSection] = useState<MasterDataSection>(initialNavigation.subviews.masterData);
  const [businessMapDealSelected, setBusinessMapDealSelected] = useState(() => Boolean(readBusinessMapLocation().dealId));
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>({ kind: null });
  const [orderContractPickerOpen, setOrderContractPickerOpen] = useState(false);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [draftResumeError, setDraftResumeError] = useState("");
  const [draftCompletionMessage, setDraftCompletionMessage] = useState("");
  const restoredDraftRef = useRef(false);
  const [logoutError, setLogoutError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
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
  const load = useCallback(async () => {
    try {
      const nextBoot = await refresh();
      if (!initialViewApplied.current) {
        initialViewApplied.current = true;
        const initialNav = NAV.filter((item) => allowed(nextBoot, item));
        const roleDefault = defaultViewForRole(nextBoot.actor.role);
        const fallbackView = initialNav.some((item) => item.view === roleDefault) ? roleDefault : initialNav[0]?.view ?? "analysis";
        const initialView = initialNavigation.requestedView && initialNav.some((item) => item.view === initialNavigation.requestedView)
          ? initialNavigation.requestedView
          : fallbackView;
        setView(initialView);
        if (initialNavigation.legacyTasksBookmark) {
          const params = new URLSearchParams(window.location.search);
          params.set("filter", "closure-gaps");
          params.set("layout", "tree");
          window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`);
        }
        replaceNavigationState(initialView, initialNavigation.subviews);
      }
      return nextBoot;
    } catch {
      return undefined;
    }
  }, [initialNavigation, refresh]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (view !== "business") setBusinessMapDealSelected(false);
  }, [view]);
  const nav = useMemo(
    () => (boot ? NAV.filter((item) => allowed(boot, item)) : []),
    [boot],
  );
  const navigationSubviews = useMemo<NavigationSubviews>(() => ({
    business: businessLedgerView,
    globalLedger: globalLedgerTab,
    contracts: contractViewMode,
    masterData: masterDataSection,
  }), [businessLedgerView, contractViewMode, globalLedgerTab, masterDataSection]);
  const navigateToView = useCallback((nextView: View) => {
    setView(nextView);
    replaceNavigationState(nextView, navigationSubviews);
  }, [navigationSubviews]);
  const navigateToBusinessDeal = useCallback((deal: TradeDeal, tab: BusinessMapTab) => {
    replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab });
    setView("business");
  }, []);
  const navigateToGlobalLedger = useCallback((nextTab: GlobalLedgerTab) => {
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
  const changeMasterDataSection = useCallback((nextSection: MasterDataSection) => {
    setMasterDataSection(nextSection);
    if (view === "masterData") replaceNavigationState(view, { ...navigationSubviews, masterData: nextSection });
  }, [navigationSubviews, view]);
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
      setMasterDataSection(destination.section);
      setView("masterData");
      replaceNavigationState("masterData", { ...navigationSubviews, masterData: destination.section });
    } catch (cause) {
      setDraftResumeError(errorMessage(cause));
    }
  }, [load, navigationSubviews]);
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
    if (!boot || !initialViewApplied.current || !nav.length || nav.some((item) => item.view === view)) return;
    const roleDefault = defaultViewForRole(boot.actor.role);
    const fallbackView = nav.some((item) => item.view === roleDefault) ? roleDefault : nav[0]!.view;
    setView(fallbackView);
    replaceNavigationState(fallbackView, navigationSubviews);
  }, [boot, nav, navigationSubviews, view]);
  const logout = async () => {
    setLogoutError("");
    setLoggingOut(true);
    try {
      await richerApi.logout();
      notifySessionRevoked();
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.richer}`);
    } catch (cause) {
      setLogoutError(errorMessage(cause));
    } finally {
      setLoggingOut(false);
    }
  };
  if (loading)
    return <FullscreenState loading><LoadingState message="正在加载 Richer…" /></FullscreenState>;
  if (failure) {
    const status = apiStatus(failure);
    if (status === 401)
      return (
        <PassAuthRedirectScreen eyebrow="管理会计" module="richer" />
      );
    if (status === 403)
      return (
        <AccessDeniedScreen
          eyebrow="管理会计"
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
    return items.length ? <section className="richer-nav-group" key={group} aria-label={group}><span className="richer-nav-group__label">{group}</span>{items.map(item => navigationItem(item))}</section> : null;
  });
  const draftsButton = (mobile = false) => <button className={mobile ? "mobile-menu__item" : "nav-item"} type="button" disabled={isReadOnlyPreviewActive()} onClick={() => { setDraftsOpen(true); setMenuOpen(false); }}><FileText size={17} /><span>{isReadOnlyPreviewActive() ? "私人草稿不可模拟" : "我的草稿"}</span></button>;
  const navigation = (
    <nav aria-label="Richer 主导航" className="nav-list richer-nav">
      {navigationGroups}
      <section className="richer-nav-group">{draftsButton()}</section>
    </nav>
  );
  const title = NAV.find((item) => item.view === view)?.label ?? "Richer";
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
    if (!target) { navigateToGlobalLedger("orders"); return; }
    if (target.kind === "portfolios") { const row = boot.businessPortfolios.find(row => row.id === target.id); if (row && boot.capabilities.manageBusinessPortfolios) openWorkflow({ kind: "businessPortfolioEdit", businessPortfolio: row }); return; }
    if (!boot.capabilities.manageMasterData) { notify("请联系有资料维护权限的管理员处理。", "info"); return; }
    if (target.kind === "customerGroups") openWorkflow({ kind: "customerGroupEdit", customerGroup: boot.customerGroups.find(row => row.id === target.id) });
    if (target.kind === "parties") openWorkflow({ kind: "partyEdit", party: boot.parties.find(row => row.id === target.id) });
    if (target.kind === "products") openWorkflow({ kind: "productEdit", product: boot.products.find(row => row.id === target.id) });
    if (target.kind === "categories") openWorkflow({ kind: "categoryEdit", category: boot.categories.find(row => row.id === target.id) });
    if (target.kind === "entities") openWorkflow({ kind: "ownEntityEdit", ownEntity: boot.ownEntities.find(row => row.id === target.id) });
  };
  const usesWorkspaceTabsPage = view === "globalLedger" || view === "masterData";
  const showDeletionNotices = !isReadOnlyPreviewActive();
  const showWorkflowActions = view !== "settings" && !(view === "business" && (boot.businessPortfoliosSupported || businessMapDealSelected));
  const pageActions = showDeletionNotices || showWorkflowActions ? (
    <PageActions>
      {showDeletionNotices ? <DeletionNoticeCenter identityKey={boot.actor.authUserId} adapter={deletionNoticeAdapter} /> : null}
      {showWorkflowActions ? (
        <>
          <WorkflowActions view={view} boot={boot} onOpen={openWorkflow} />
          <Button icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新</Button>
        </>
      ) : null}
    </PageActions>
  ) : undefined;
  const viewNotices = <>
    {commonDataError ? <ErrorState title="共同资料刷新失败" message={commonDataError} /> : null}
    {draftResumeError ? <ErrorState message={draftResumeError} action={<Button onClick={() => { setDraftResumeError(""); setDraftsOpen(true); }}>查看我的草稿</Button>} /> : null}
    {draftCompletionMessage ? <SuccessState message={draftCompletionMessage} /> : null}
  </>;
  const showDailyWork = !isReadOnlyPreviewActive() && (view === "business" && !businessMapDealSelected || view === "analysis");
  const orderContracts = orderContractPickerOpen ? boot.legalContracts.filter(contract =>
    contract.executionStatus !== "stopped" && boot.deals.some(deal => deal.id === contract.dealId && deal.status === "active")) : [];
  const dailyWork = showDailyWork ? <Panel title="日常办理">
    <PageActions>
      {boot.capabilities.manageContracts ? <Button variant="primary" onClick={() => openWorkflow({ kind: "legalContract" })}>登记合同电子档</Button> : null}
      {boot.capabilities.recordExecutions ? <Button onClick={() => setOrderContractPickerOpen(true)}>已有合同再下单</Button> : null}
      <Button onClick={() => setDraftsOpen(true)}>我的待续填</Button>
    </PageActions>
  </Panel> : null;
  const viewContent = <ViewContent
    boot={boot}
    view={view}
    businessLedgerView={businessLedgerView}
    globalLedgerTab={globalLedgerTab}
    contractViewMode={contractViewMode}
    masterDataSection={masterDataSection}
    onBusinessLedgerViewChange={changeBusinessLedgerView}
    onGlobalLedgerTabChange={changeGlobalLedgerTab}
    onContractViewModeChange={changeContractViewMode}
    onMasterDataSectionChange={changeMasterDataSection}
    onNavigate={navigateToView}
    onNavigateToBusinessDeal={navigateToBusinessDeal}
    onNavigateToGlobalLedger={navigateToGlobalLedger}
    onBusinessMapDealSelectedChange={setBusinessMapDealSelected}
    onOpen={openWorkflow}
    onReload={load}
    onMasterDataReload={async () => { setBoot(await richerApi.bootstrap()); }}
    pageActions={usesWorkspaceTabsPage ? pageActions : undefined}
    pageNotices={usesWorkspaceTabsPage ? viewNotices : undefined}
  />;
  return (
    <AccountThemeProvider toastEventName="richer:toast" authUserId={boot.actor.authUserId}><SummaryPreferencesProvider appId="richer" userId={isReadOnlyPreviewActive() ? null : boot.actor.authUserId}>
    <DeleteResolutionProvider boot={boot} onBeforeOpen={closeWorkflow} onInspect={inspectDeletionReference} onRefresh={() => refresh({ quiet: true, customerTitles: true })}>
    <FeishuSettingsProvider key={boot.actor.authUserId} disabled={sessionExpired}><AppShell
      appSwitchOptions={RICHER_APP_SWITCH_OPTIONS}
      brand={{ title: "Richer", subtitle: "管理会计" }}
      collapsed={collapsed}
      version={getAppReleaseVersion("richer")}
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: boot.actor.displayName, role: roleLabel }}>
<SidebarUserMenuAction
            icon={<LogOut aria-hidden="true" size={16} />}
            disabled={loggingOut}
            label={loggingOut ? "正在退出" : "退出"}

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
            {draftsButton(true)}
            <MobileAppSwitch options={RICHER_APP_SWITCH_OPTIONS} />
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
      {usesWorkspaceTabsPage ? viewContent : <Page title={title} action={pageActions}>{viewNotices}{dailyWork}{viewContent}</Page>}
      <InputDraftList open={draftsOpen} boot={boot} onClose={() => setDraftsOpen(false)} onResume={(draft) => {
        try { openWorkflow(selectionFromInputDraft(draft, boot)); setDraftsOpen(false); setDraftResumeError(""); }
        catch (cause) { setDraftResumeError(errorMessage(cause)); }
      }} onViewCompleted={(draft) => { void recoverCompletedDraft(draft); }} />
      {orderContractPickerOpen ? <Modal open title="已有合同再下单" onClose={() => setOrderContractPickerOpen(false)}>
        {orderContracts.length ? <SelectField label="选择关联合同" value="" options={orderContracts.map(contract => ({
          value: contract.id,
          label: `${contract.direction === "purchase" ? "采购" : "销售"} · ${contract.contractNumber} · ${boot.deals.find(deal => deal.id === contract.dealId)?.code ?? ""} · ${boot.parties.find(party => party.id === contract.partyId)?.name ?? ""}`,
        }))} onChange={value => {
          const contract = orderContracts.find(row => row.id === value);
          if (!contract) return;
          setOrderContractPickerOpen(false);
          openWorkflow({ kind: "execution", contract, deal: boot.deals.find(row => row.id === contract.dealId) });
        }} /> : <p>当前没有可用于办理订单的合同。</p>}
      </Modal> : null}
      {selection.kind === "contractDetails" && selection.contract ? <ContractDetails
        boot={boot} contract={selection.contract} revisionId={selection.contractRevisionId} priceIntervalId={selection.contractPriceIntervalId}
        onClose={closeWorkflow} onOpen={openWorkflow} onGoToBusiness={deal => { closeWorkflow(); navigateToBusinessDeal(deal, "contracts"); }}
      /> : selection.kind ? <WorkflowModal
        key={`${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}:${selection.contract?.id ?? selection.deal?.id ?? selection.period?.id ?? selection.otherCost?.id ?? ""}`}
        boot={boot}
        selection={selection}
        onClose={closeWorkflow}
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
        onSaved={(message, tone = "success") => {
          closeWorkflow();
          if (message) notify(message, tone);
          void load();
        }}
      /> : null}
    </AppShell></FeishuSettingsProvider>
    </DeleteResolutionProvider>
    </SummaryPreferencesProvider></AccountThemeProvider>
  );
}

function WorkflowActions({ view, boot, onOpen }: { view: View; boot: Bootstrap; onOpen: (selection: Selection) => void }) {
  if (view === "business" && (boot.capabilities.createDeals || boot.capabilities.createBusinessPortfolios))
    return (
      <>
        {boot.capabilities.createBusinessPortfolios ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "businessPortfolio" })}>新建业务组</Button> : null}
        {boot.capabilities.createDeals ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "deal" })}>{boot.businessPortfoliosSupported ? "新建具体业务" : "新建业务"}</Button> : null}
      </>
    );
  if (view === "masterData") return null;
  return null;
}
