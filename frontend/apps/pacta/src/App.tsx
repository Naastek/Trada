import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { isBackgroundPreloadAllowed, useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import {
  AlertTriangle,
  BookUser,
  Building2,
  ClipboardList,
  Coins,
  FileCheck2,
  FilePenLine,
  FileText,
  FolderKanban,
  Inbox,
  LogOut,
  Package,
  Receipt,
  Settings,
  SlidersHorizontal,
  Stamp,
  Truck,
  Users,
  Warehouse,
} from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_API_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import {
  AppShell,
  MobileMenuLogoutAction,
  MobileMenuSection,
  SidebarFolioGroup,
  SidebarNavGroup,
  SidebarUserMenu,
  SidebarUserMenuAction,
} from '@trada/ui/shell'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import {
  FeishuSettingsMobileAction,
  FeishuSettingsProvider,
  FeishuSettingsSidebarAction,
} from '../../../integrations/feishuIdentity'
import type { FolioCatalogKey, FolioEntityPresetFilter } from '../../../integrations/folioCatalog'
import { FOLIO_SESSION_EXPIRED_EVENT } from '../../../integrations/folioCatalog/api'
import { clearAllSwrCaches, readActiveShellAuthUserId } from '../../../integrations/folioCatalog/sessionDataCache'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { api, ApiError, SESSION_EXPIRED_EVENT, TOAST_EVENT, toast } from './api'
import {
  clearAllPactaCaches,
  getContractsCache,
  getDispatchesCache,
  pactaBootstrapCache,
  pactaDealsCache,
  pactaPendingCache,
} from './dataCache'
import type { OrderEntryLaunch } from './draftLaunch'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import type { PactaBootstrapResponse } from './types'

const loadContractEntryPage = () => import('../../../integrations/contractEntry').then((m) => ({ default: m.ContractEntryPage }))
const loadFolioCatalogWorkspace = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.FolioCatalogWorkspace }))
const loadFolioSigningAssetsWorkspace = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.FolioSigningAssetsWorkspace }))
const loadContractGroupsPage = () => import('./components/ContractGroupsPage').then((m) => ({ default: m.ContractGroupsPage }))
const loadContractsOrdersPage = () => import('./components/ContractsOrdersPage').then((m) => ({ default: m.ContractsOrdersPage }))
const loadCostsVariancesPage = () => import('./components/CostsVariancesPage').then((m) => ({ default: m.CostsVariancesPage }))
const loadDispatchTransportPage = () => import('./components/DispatchTransportPage').then((m) => ({ default: m.DispatchTransportPage }))
const loadOrdersPage = () => import('./components/OrdersPage').then((m) => ({ default: m.OrdersPage }))
const loadPactaDraftWorkbenchPage = () => import('./components/PactaDraftWorkbenchPage').then((m) => ({ default: m.PactaDraftWorkbenchPage }))
const loadPactaSettingsPage = () => import('./components/PactaSettingsPage').then((m) => ({ default: m.PactaSettingsPage }))
const loadPendingAttributionPage = () => import('./components/PendingAttributionPage').then((m) => ({ default: m.PendingAttributionPage }))
const loadPreferencesPage = () => import('./components/PreferencesPage').then((m) => ({ default: m.PreferencesPage }))

const ContractEntryPage = lazy(loadContractEntryPage)
const FolioCatalogWorkspace = lazy(loadFolioCatalogWorkspace)
const FolioSigningAssetsWorkspace = lazy(loadFolioSigningAssetsWorkspace)
const ContractGroupsPage = lazy(loadContractGroupsPage)
const ContractsOrdersPage = lazy(loadContractsOrdersPage)
const CostsVariancesPage = lazy(loadCostsVariancesPage)
const DispatchTransportPage = lazy(loadDispatchTransportPage)
const OrdersPage = lazy(loadOrdersPage)
const PactaDraftWorkbenchPage = lazy(loadPactaDraftWorkbenchPage)
const PactaSettingsPage = lazy(loadPactaSettingsPage)
const PendingAttributionPage = lazy(loadPendingAttributionPage)
const PreferencesPage = lazy(loadPreferencesPage)

const PACTA_VIEW_PRELOAD_CONFIG: Record<PactaView, { load: () => Promise<unknown>; priority: number }> = {
  draft: { load: loadPactaDraftWorkbenchPage, priority: 0 },
  orders: { load: loadOrdersPage, priority: 0 },
  dispatch: { load: loadDispatchTransportPage, priority: 0 },
  pending: { load: loadPendingAttributionPage, priority: 0 },
  'contract-entry': { load: loadContractEntryPage, priority: 1 },
  groups: { load: loadContractGroupsPage, priority: 1 },
  contracts: { load: loadContractsOrdersPage, priority: 1 },
  freight: { load: loadCostsVariancesPage, priority: 1 },
  'other-costs': { load: loadCostsVariancesPage, priority: 1 },
  variances: { load: loadCostsVariancesPage, priority: 1 },
  'folio-groups': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-counterparties': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-own-entities': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-products': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-locations': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-signing-assets': { load: loadFolioSigningAssetsWorkspace, priority: 2 },
  preferences: { load: loadPreferencesPage, priority: 2 },
  settings: { load: loadPactaSettingsPage, priority: 2 },
}

type PactaView =
  | 'contract-entry'
  | 'groups'
  | 'contracts'
  | 'draft'
  | 'orders'
  | 'dispatch'
  | 'pending'
  | 'freight'
  | 'other-costs'
  | 'variances'
  | 'folio-groups'
  | 'folio-counterparties'
  | 'folio-own-entities'
  | 'folio-products'
  | 'folio-locations'
  | 'folio-signing-assets'
  | 'preferences'
  | 'settings'

type ContractKindFilter = 'all' | 'sale' | 'purchase'

const APP_BRAND = appBrandFor('pacta')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('pacta')
const LOGIN_HREF = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/pacta/')}`
const VALID_VIEWS: readonly PactaView[] = [
  'contract-entry',
  'groups',
  'contracts',
  'draft',
  'orders',
  'dispatch',
  'pending',
  'freight',
  'other-costs',
  'variances',
  'folio-groups',
  'folio-counterparties',
  'folio-own-entities',
  'folio-products',
  'folio-locations',
  'folio-signing-assets',
  'preferences',
  'settings',
]

const FOLIO_CATALOG_MAP: Partial<
  Record<PactaView, { catalogKey: FolioCatalogKey; presetFilter?: FolioEntityPresetFilter; title: string }>
> = {
  'folio-groups': { catalogKey: 'groups', title: '往来集团' },
  'folio-counterparties': { catalogKey: 'entities', presetFilter: 'counterparty', title: '往来主体' },
  'folio-own-entities': { catalogKey: 'entities', presetFilter: 'own', title: '我方主体' },
  'folio-products': { catalogKey: 'products', title: '产品' },
  'folio-locations': { catalogKey: 'locations', title: '仓库' },
}

function readViewFromLocation(): PactaView {
  const value = new URLSearchParams(window.location.search).get('view')
  return VALID_VIEWS.includes(value as PactaView) ? (value as PactaView) : 'contracts'
}

function readKindFromLocation(): ContractKindFilter {
  const value = new URLSearchParams(window.location.search).get('kind')
  return value === 'sale' || value === 'purchase' ? value : 'all'
}

export default function App() {
  const [shellSnapshot] = useState(() => readShellSessionSnapshot())
  const [initialBootSnapshot] = useState(() => {
    const authUserId = shellSnapshot?.authUserId ?? readActiveShellAuthUserId()
    return authUserId ? pactaBootstrapCache.read(authUserId) : null
  })
  const [bootstrap, setBootstrap] = useState<PactaBootstrapResponse | null>(initialBootSnapshot)
  const [loading, setLoading] = useState(() => !initialBootSnapshot)
  const [authStatus, setAuthStatus] = useState(0)
  const [error, setError] = useState('')
  const [view, setView] = useState<PactaView>(readViewFromLocation)
  const [visitedViews, setVisitedViews] = useState<Set<PactaView>>(() => new Set([readViewFromLocation()]))
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>(readKindFromLocation)
  const [mainLedgerView, setMainLedgerView] = useState<'contracts' | 'groups' | 'orders' | 'dispatch'>('contracts')
  const [docTabs, setDocTabs] = useState<Array<{ id: string; label: string; dirty: boolean; launch: OrderEntryLaunch | null }>>(() =>
    readViewFromLocation() === 'draft'
      ? [{ id: 'draft-1', label: '制单草稿 #1', dirty: false, launch: null }]
      : [],
  )
  const [activeDocTabId, setActiveDocTabId] = useState<string | null>(() =>
    readViewFromLocation() === 'draft' ? 'draft-1' : null,
  )
  const [dataRefreshKey, setDataRefreshKey] = useState(0)
  const [editingContractId, setEditingContractId] = useState<string | null>(() => {
    return new URLSearchParams(window.location.search).get('editContractId') || null
  })
  const [deepLinkDealId, setDeepLinkDealId] = useState<string | null>(() => {
    return new URLSearchParams(window.location.search).get('dealId') || null
  })
  const [deepLinkVehicleGroupId, setDeepLinkVehicleGroupId] = useState<string | null>(() => {
    return new URLSearchParams(window.location.search).get('vehicleGroupId') || null
  })
  const [deepLinkContractId, setDeepLinkContractId] = useState<string | null>(() => {
    return new URLSearchParams(window.location.search).get('contractId') || null
  })
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)

  const actor = bootstrap?.actor ?? null
  const isAdmin = Boolean(actor && (actor.isPlatformAdmin || actor.role === 'admin'))

  useEffect(() => {
    setVisitedViews((prev) => {
      if (prev.has(view)) return prev
      const next = new Set(prev)
      next.add(view)
      return next
    })
  }, [view])

  useEffect(() => {
    const clearAll = () => {
      clearShellSessionSnapshot()
      clearAllPactaCaches()
      clearAllSwrCaches()
    }
    const forwardFolioExpired = () => {
      clearAll()
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioExpired)
    window.addEventListener(SESSION_EXPIRED_EVENT, clearAll)
    return () => {
      window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioExpired)
      window.removeEventListener(SESSION_EXPIRED_EVENT, clearAll)
    }
  }, [])

  const sessionExpired = useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled: Boolean(actor) && !loggingOut,
    passAuthKeepAlive: api.refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })

  const loadBootstrap = useCallback(async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background)
    try {
      const data = await api.bootstrap()
      setBootstrap(data)
      writeShellSessionSnapshot({
        authUserId: data.actor.authUserId,
        displayName: data.actor.displayName,
        isPlatformAdmin: Boolean(data.actor.isPlatformAdmin || data.actor.role === 'admin'),
      })
      pactaBootstrapCache.write(data, data.actor.authUserId)
      setAuthStatus(0)
      setError('')
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        clearShellSessionSnapshot()
        clearAllPactaCaches()
        clearAllSwrCaches()
        setBootstrap(null)
        setAuthStatus(cause.status)
      } else if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载 Pacta 工作区失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadBootstrap({ background: Boolean(initialBootSnapshot) })
    // Launch initial view's primary data fetch concurrently with bootstrap to avoid a serial waterfall.
    const initialAuthUserId = shellSnapshot?.authUserId ?? null
    if (view === 'contracts' && !getContractsCache(kindFilter, 'active').isFresh(10_000, initialAuthUserId)) {
      void api.listContracts({ kind: kindFilter, status: 'active' })
        .then((data) => getContractsCache(kindFilter, 'active').write(data, initialAuthUserId))
        .catch(() => undefined)
    } else if (view === 'orders' && !getContractsCache('all', 'active').isFresh(10_000, initialAuthUserId)) {
      void api.listContracts({ kind: 'all', status: 'active' })
        .then((data) => getContractsCache('all', 'active').write(data, initialAuthUserId))
        .catch(() => undefined)
    } else if (view === 'dispatch' && !getDispatchesCache('pending_pickup').isFresh(10_000, initialAuthUserId)) {
      void api.listDispatches({ stage: 'pending_pickup' })
        .then((data) => getDispatchesCache('pending_pickup').write(data, initialAuthUserId))
        .catch(() => undefined)
    } else if (view === 'pending' && !pactaPendingCache.isFresh(10_000, initialAuthUserId)) {
      void api.listPendingAttributions()
        .then((data) => pactaPendingCache.write(data, initialAuthUserId))
        .catch(() => undefined)
    } else if (view === 'groups' && !pactaDealsCache.isFresh(10_000, initialAuthUserId)) {
      void api.listDeals()
        .then((data) => pactaDealsCache.write(data, initialAuthUserId))
        .catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadBootstrap])

  // Lightly prefetch adjacent high-frequency page data once first screen is stable & idle.
  useEffect(() => {
    if (loading || !bootstrap?.actor.authUserId || !isBackgroundPreloadAllowed()) return
    let cancelled = false
    const authUserId = bootstrap.actor.authUserId
    const runPrefetch = () => {
      if (cancelled || !isBackgroundPreloadAllowed()) return
      if (view !== 'contracts' && !getContractsCache('all', 'active').isFresh(60_000, authUserId)) {
        void api.listContracts({ kind: 'all', status: 'active' })
          .then((data) => { if (!cancelled) getContractsCache('all', 'active').write(data, authUserId) })
          .catch(() => undefined)
      }
      if (view !== 'dispatch' && !getDispatchesCache('pending_pickup').isFresh(60_000, authUserId)) {
        void api.listDispatches({ stage: 'pending_pickup' })
          .then((data) => { if (!cancelled) getDispatchesCache('pending_pickup').write(data, authUserId) })
          .catch(() => undefined)
      }
      if (view !== 'pending' && !pactaPendingCache.isFresh(60_000, authUserId)) {
        void api.listPendingAttributions()
          .then((data) => { if (!cancelled) pactaPendingCache.write(data, authUserId) })
          .catch(() => undefined)
      }
      if (view !== 'groups' && !pactaDealsCache.isFresh(60_000, authUserId)) {
        void api.listDeals()
          .then((data) => { if (!cancelled) pactaDealsCache.write(data, authUserId) })
          .catch(() => undefined)
      }
    }
    const timer = window.setTimeout(runPrefetch, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [loading, bootstrap?.actor.authUserId, view])

  // Keep URL query synchronized for refresh-safe navigation
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const effectiveView: PactaView = view === 'settings' && bootstrap && !isAdmin ? 'contracts' : view
    if (effectiveView !== view) {
      setView(effectiveView)
      return
    }
    params.set('view', effectiveView)
    if (effectiveView === 'contracts' && kindFilter !== 'all') {
      params.set('kind', kindFilter)
    } else {
      params.delete('kind')
    }
    if (!editingContractId) params.delete('editContractId')
    if (!deepLinkDealId) params.delete('dealId')
    if (!deepLinkVehicleGroupId) params.delete('vehicleGroupId')
    if (!deepLinkContractId) params.delete('contractId')
    const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`
    if (nextUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [view, kindFilter, bootstrap, isAdmin, editingContractId, deepLinkDealId, deepLinkVehicleGroupId, deepLinkContractId])

  useEffect(() => {
    const onPopState = () => {
      setView(readViewFromLocation())
      setKindFilter(readKindFromLocation())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const handleLogout = async () => {
    setLoggingOut(true)
    try {
      await api.logout()
      clearShellSessionSnapshot()
      clearAllPactaCaches()
      clearAllSwrCaches()
      notifySessionRevoked()
      window.location.assign(LOGIN_HREF)
    } catch {
      setLoggingOut(false)
      toast('退出登录失败，请稍后重试', 'error')
    }
  }

  const navigate = (next: PactaView) => {
    if (next === 'contracts' || next === 'groups' || next === 'orders' || next === 'dispatch') {
      setMainLedgerView(next)
      setActiveDocTabId(null)
    } else if (next === 'draft') {
      if (docTabs.length === 0) {
        const id = 'draft-1'
        setDocTabs([{ id, label: '制单草稿 #1', dirty: false, launch: null }])
        setActiveDocTabId(id)
      } else if (!activeDocTabId) {
        setActiveDocTabId(docTabs[0]!.id)
      }
    }
    setView(next)
    setMenuOpen(false)
  }

  const launchOrderEntry = (target: OrderEntryLaunch) => {
    const nonce = Date.now() + Math.random()
    const nextLaunch: OrderEntryLaunch = { ...target, nonce }
    if (target.mode === 'from_batch') {
      const existing = docTabs.find((t) => t.launch?.mode === 'from_batch' && t.launch.batchId === target.batchId)
      if (existing) {
        setDocTabs((prev) => prev.map((t) => (t.id === existing.id ? { ...t, launch: nextLaunch } : t)))
        setActiveDocTabId(existing.id)
        setView('draft')
        setMenuOpen(false)
        return
      }
    }
    const contractRef = target.saleContractId ?? target.purchaseContractId
    const label =
      target.mode === 'from_sale' || target.mode === 'from_purchase'
        ? `${target.primaryAction === 'order' ? '订单' : '排车'} · ${contractRef ? contractRef.slice(0, 8) : `#${docTabs.length + 1}`}`
        : target.mode === 'from_batch'
          ? `批次 · ${(target.batchId ?? '').slice(0, 8) || `#${docTabs.length + 1}`}`
          : `新建草稿 #${docTabs.length + 1}`
    const id = `draft-${Date.now()}-${Math.floor(Math.random() * 1000)}`
    setDocTabs((prev) => [...prev, { id, label, dirty: false, launch: nextLaunch }])
    setActiveDocTabId(id)
    setView('draft')
    setMenuOpen(false)
  }

  const handleAddDocTab = () => {
    launchOrderEntry({ mode: 'direct' })
  }

  const handleCloseDocTab = (tabId: string) => {
    const idx = docTabs.findIndex((t) => t.id === tabId)
    const remaining = docTabs.filter((t) => t.id !== tabId)
    setDocTabs(remaining)
    if (activeDocTabId === tabId) {
      if (remaining.length > 0) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
        setActiveDocTabId(fallback.id)
        setView('draft')
      } else {
        setActiveDocTabId(null)
        setView(mainLedgerView)
      }
    }
  }

  const openDispatchBatch = (batchId: string) => {
    launchOrderEntry({ mode: 'from_batch', batchId })
  }

  const pactaPreloadItems = useMemo<ChunkPreloadItem[]>(() => {
    const keys: PactaView[] = [
      'draft',
      'orders',
      'dispatch',
      'pending',
      'contract-entry',
      'groups',
      'contracts',
      'freight',
      'other-costs',
      'variances',
      'folio-groups',
      'folio-counterparties',
      'folio-own-entities',
      'folio-products',
      'folio-locations',
      'folio-signing-assets',
      'preferences',
      ...(bootstrap?.actor.isPlatformAdmin || bootstrap?.actor.role === 'admin' ? (['settings'] as const) : []),
    ]
    return keys.map((key) => ({ key, ...PACTA_VIEW_PRELOAD_CONFIG[key] }))
  }, [bootstrap?.actor.isPlatformAdmin, bootstrap?.actor.role])

  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(bootstrap) && !loading,
    activeKey: view,
    items: pactaPreloadItems,
  })

  if (loading && !shellSnapshot) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在加载 Pacta 合同履约工作区..." />
      </FullscreenState>
    )
  }

  if (loading && shellSnapshot) {
    const shellGroups = [
      { label: '合同', items: [{ key: 'contract-entry', label: '合同录入', icon: FilePenLine }, { key: 'groups', label: '合同归组', icon: FolderKanban }, { key: 'contracts', label: '合同台账', icon: FileCheck2 }] },
      { label: '履约', items: [{ key: 'draft', label: '制单台', icon: FileText }, { key: 'orders', label: '订单管理', icon: ClipboardList }, { key: 'dispatch', label: '提货与运输', icon: Truck }, { key: 'pending', label: '待归属单据', icon: Inbox }] },
      { label: '费用', items: [{ key: 'freight', label: '整车运费', icon: Receipt }, { key: 'other-costs', label: '业务杂费', icon: Coins }, { key: 'variances', label: '货损与差额', icon: AlertTriangle }] },
    ]
    return (
      <AccountThemeProvider toastEventName={TOAST_EVENT} authUserId={shellSnapshot.authUserId}>
        <FeishuSettingsProvider key={shellSnapshot.authUserId ?? shellSnapshot.displayName} disabled>
          <AppShell
            brand={APP_BRAND}
            collapsed={collapsed}
            onToggleCollapsed={() => setCollapsed((v) => !v)}
            appSwitchOptions={APP_SWITCH_OPTIONS}
            version={getAppReleaseVersion('pacta')}
            nav={
              <nav className="nav-list" aria-label="Pacta 导航">
                {shellGroups.map((group) => (
                  <SidebarNavGroup key={group.label} label={group.label}>
                    {group.items.map(({ key, label, icon: Icon }) => (
                      <div aria-hidden="true" key={key} className={view === key ? 'nav-item nav-item--active' : 'nav-item'}>
                        <Icon size={16} aria-hidden="true" />
                        <span className="nav-item__label">{label}</span>
                      </div>
                    ))}
                  </SidebarNavGroup>
                ))}
              </nav>
            }
            footer={
              <SidebarUserMenu
                productActions={<FeishuSettingsSidebarAction />}
                userIdentity={{ displayName: shellSnapshot.displayName, role: shellSnapshot.isPlatformAdmin ? '系统管理员' : '普通用户' }}
              >
                <SidebarUserMenuAction disabled icon={<LogOut size={15} />} label="退出登录" onClick={() => undefined} />
              </SidebarUserMenu>
            }
            mobile={{
              productActions: <FeishuSettingsMobileAction />,
              menuOpen: false,
              onToggleMenu: () => undefined,
              subtitle: APP_BRAND.subtitle,
              menu: null,
            }}
          >
            <LoadingState variant="page" message="正在加载 Pacta…" />
          </AppShell>
        </FeishuSettingsProvider>
      </AccountThemeProvider>
    )
  }

  if (authStatus === 401) {
    return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="pacta" />
  }

  if (authStatus === 403) {
    return (
      <AccessDeniedScreen
        eyebrow={APP_BRAND.subtitle}
        heading="尚未开通 Pacta 访问权限"
        message="请联系系统管理员在 PassAuth（账号）开通 Pacta（合同履约）访问权限。"
      />
    )
  }

  if (error || !bootstrap) {
    return (
      <FullscreenState>
        <ErrorState
          message={error || '无法加载 Pacta 工作区'}
          action={<Button onClick={() => void loadBootstrap()}>重试</Button>}
        />
      </FullscreenState>
    )
  }

  const pendingCount = bootstrap.pendingAttributionCount
  const roleLabel = isAdmin ? '系统管理员' : '普通用户'

  type NavItem = {
    key: PactaView
    label: string
    icon: typeof FileCheck2
    badge?: number
  }

  const contractNavItems: NavItem[] = [
    { key: 'contract-entry', label: '合同录入', icon: FilePenLine },
    { key: 'groups', label: '合同归组', icon: FolderKanban },
    { key: 'contracts', label: '合同台账', icon: FileCheck2 },
  ]

  const fulfillmentNavItems: NavItem[] = [
    { key: 'draft', label: '制单台', icon: FileText },
    { key: 'orders', label: '订单管理', icon: ClipboardList },
    { key: 'dispatch', label: '提货与运输', icon: Truck },
    { key: 'pending', label: '待归属单据', icon: Inbox, badge: pendingCount },
  ]

  const costNavItems: NavItem[] = [
    { key: 'freight', label: '整车运费', icon: Receipt },
    { key: 'other-costs', label: '业务杂费', icon: Coins },
    { key: 'variances', label: '货损与差额', icon: AlertTriangle },
  ]

  const folioNavItems: NavItem[] = [
    { key: 'folio-groups', label: '往来集团', icon: Users },
    { key: 'folio-counterparties', label: '往来主体', icon: BookUser },
    { key: 'folio-own-entities', label: '我方主体', icon: Building2 },
    { key: 'folio-products', label: '产品', icon: Package },
    { key: 'folio-locations', label: '仓库', icon: Warehouse },
    { key: 'folio-signing-assets', label: '印章与签名', icon: Stamp },
  ]

  const systemNavItems: NavItem[] = [
    { key: 'preferences', label: '偏好设置', icon: SlidersHorizontal },
    ...(isAdmin ? [{ key: 'settings' as const, label: 'Pacta 设置', icon: Settings }] : []),
  ]

  const renderDesktopNavItems = (items: NavItem[]) =>
    items.map((item) => {
      const Icon = item.icon
      const active = view === item.key
      return (
        <button
          key={item.key}
          type="button"
          className={active ? 'nav-item nav-item--active' : 'nav-item'}
          aria-current={active ? 'page' : undefined}
          title={item.label}
          {...getPreloadProps(item.key)}
          onClick={() => navigate(item.key)}
        >
          <Icon size={17} aria-hidden="true" />
          <span>{item.label}</span>
          {item.badge && item.badge > 0 ? <PendingCountBadge count={item.badge} label="待归属单据" /> : null}
        </button>
      )
    })

  const renderMobileNavItems = (items: NavItem[]) =>
    items.map((item) => {
      const Icon = item.icon
      const active = view === item.key
      return (
        <button
          key={item.key}
          type="button"
          className={`mobile-menu__item${active ? ' mobile-menu__item--active' : ''}`}
          aria-current={active ? 'page' : undefined}
          onClick={() => navigate(item.key)}
        >
          <Icon size={17} aria-hidden="true" />
          <span>{item.label}</span>
          {item.badge && item.badge > 0 ? <PendingCountBadge count={item.badge} label="待归属单据" /> : null}
        </button>
      )
    })

  const desktopNav = (
    <nav aria-label="Pacta 主导航" className="nav-list">
      <SidebarNavGroup label="合同管理">
        {renderDesktopNavItems(contractNavItems)}
      </SidebarNavGroup>
      <SidebarNavGroup label="订单与运输">
        {renderDesktopNavItems(fulfillmentNavItems)}
      </SidebarNavGroup>
      <SidebarNavGroup label="费用与差额">
        {renderDesktopNavItems(costNavItems)}
      </SidebarNavGroup>
      <SidebarFolioGroup label="Folio">
        {renderDesktopNavItems(folioNavItems)}
      </SidebarFolioGroup>
      <SidebarNavGroup label="设置与管理">
        {renderDesktopNavItems(systemNavItems)}
      </SidebarNavGroup>
    </nav>
  )

  const sidebarFooter = (
    <SidebarUserMenu
      productActions={<FeishuSettingsSidebarAction />}
      userIdentity={{
        displayName: bootstrap.actor.displayName,
        role: roleLabel,
        username: bootstrap.actor.username,
      }}
    >
      <SidebarUserMenuAction
        icon={<LogOut size={15} aria-hidden="true" />}
        label="退出登录"
        onClick={() => void handleLogout()}
      />
    </SidebarUserMenu>
  )

  const mobileMenu = (
    <>
      <MobileMenuSection label="合同管理">
        {renderMobileNavItems(contractNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="订单与运输">
        {renderMobileNavItems(fulfillmentNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="费用与差额">
        {renderMobileNavItems(costNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="Folio">
        {renderMobileNavItems(folioNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="设置与管理">
        {renderMobileNavItems(systemNavItems)}
      </MobileMenuSection>
      <MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void handleLogout()} />
    </>
  )

  const activeFolioCatalog = FOLIO_CATALOG_MAP[view]

  return (
    <AccountThemeProvider authUserId={bootstrap.actor.authUserId}>
      <FeishuSettingsProvider>
        <AppShell
          brand={APP_BRAND}
          version={getAppReleaseVersion('pacta')}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((v) => !v)}
          nav={desktopNav}
          footer={sidebarFooter}
          appSwitchOptions={APP_SWITCH_OPTIONS}
          mobile={{
            productActions: <FeishuSettingsMobileAction />,
            menuOpen,
            onToggleMenu: () => setMenuOpen((v) => !v),
            menu: mobileMenu,
            subtitle: `${bootstrap.actor.displayName}（${roleLabel}）`,
          }}
          overlay={
            <SessionExpiredDialog
              open={sessionExpired}
              loginHref={LOGIN_HREF}
            />
          }
        >
          <ContentRefreshTransition transitionKey={view}>
            {view === 'contracts' || view === 'groups' || view === 'orders' || view === 'dispatch' || view === 'draft' ? (
              <DocumentTabsBar
                label="工作区单据"
                options={[
                  {
                    value: 'main',
                    label:
                      mainLedgerView === 'groups'
                        ? '合同归组台账'
                        : mainLedgerView === 'orders'
                          ? '订单台账'
                          : mainLedgerView === 'dispatch'
                            ? '提货运输台账'
                            : '合同履约台账',
                    pinned: true,
                  },
                  ...docTabs.map<WorkspaceTab<string>>((t) => ({
                    value: t.id,
                    label: t.label,
                    closable: true,
                    dirty: t.dirty,
                  })),
                ]}
                value={view === 'draft' && activeDocTabId ? activeDocTabId : 'main'}
                onChange={(nextTab) => {
                  if (nextTab === 'main') {
                    setActiveDocTabId(null)
                    setView(mainLedgerView)
                  } else {
                    setActiveDocTabId(nextTab)
                    setView('draft')
                  }
                }}
                onCloseTab={handleCloseDocTab}
                onAddTab={handleAddDocTab}
                addTabLabel="新建制单草稿"
              />
            ) : null}
            <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
            {view === 'contract-entry' ? (
              <ContractEntryPage
                apiBasePath={TRADA_API_BASE_PATHS.pacta}
                sessionExpiredEventName={SESSION_EXPIRED_EVENT}
                onNotify={(message, tone) => toast(message, tone === 'error' ? 'error' : tone === 'info' ? 'info' : 'success')}
                onContractSaved={() => {
                  void import('../../../integrations/folioCatalog').then((m) => m.clearFolioCatalogWorkspaceCache())
                  void loadBootstrap()
                }}
                onOpenExistingContract={(contractId) => {
                  setEditingContractId(contractId)
                  setView('contracts')
                }}
              />
            ) : null}

            {visitedViews.has('groups') ? (
              <div hidden={view !== 'groups'} style={view === 'groups' ? undefined : { display: 'none' }}>
                <ContractGroupsPage
                  actor={bootstrap.actor}
                  catalog={bootstrap.catalog}
                  refreshKey={dataRefreshKey}
                  initialDealId={deepLinkDealId}
                  onClearInitialDealId={() => setDeepLinkDealId(null)}
                  onOpenContract={(folioContractId) => {
                    setEditingContractId(folioContractId)
                    setView('contracts')
                  }}
                  onLaunchOrderEntry={launchOrderEntry}
                  onOpenOtherCostsForDeal={(dealId) => {
                    setDeepLinkDealId(dealId)
                    setView('other-costs')
                  }}
                  onDataChanged={() => void loadBootstrap({ background: true })}
                />
              </div>
            ) : null}

            {visitedViews.has('contracts') ? (
              <div hidden={view !== 'contracts'} style={view === 'contracts' ? undefined : { display: 'none' }}>
                <ContractsOrdersPage
                  kindFilter={kindFilter}
                  refreshKey={dataRefreshKey}
                  onKindFilterChange={setKindFilter}
                  onOpenDispatchBatch={openDispatchBatch}
                  onLaunchOrderEntry={launchOrderEntry}
                  onOpenContractEntry={() => navigate('contract-entry')}
                  externalEditContractId={editingContractId}
                  onClearExternalEditContractId={() => setEditingContractId(null)}
                  onDataChanged={() => void loadBootstrap({ background: true })}
                />
              </div>
            ) : null}

            {docTabs.map((tab) => {
              const isTabActive = view === 'draft' && activeDocTabId === tab.id
              return (
                <div key={tab.id} hidden={!isTabActive} style={isTabActive ? undefined : { display: 'none' }}>
                  <PactaDraftWorkbenchPage
                    bootstrap={bootstrap}
                    launch={tab.launch}
                    onClearLaunch={() =>
                      setDocTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, launch: null } : t)))
                    }
                    onDirtyChange={(dirty) =>
                      setDocTabs((prev) =>
                        prev.map((t) => (t.id === tab.id && t.dirty !== dirty ? { ...t, dirty } : t)),
                      )
                    }
                    onDataChanged={() => {
                      setDataRefreshKey((k) => k + 1)
                      void loadBootstrap({ background: true })
                    }}
                  />
                </div>
              )
            })}

            {visitedViews.has('orders') ? (
              <div hidden={view !== 'orders'} style={view === 'orders' ? undefined : { display: 'none' }}>
                <OrdersPage
                  refreshKey={dataRefreshKey}
                  onLaunchOrderEntry={launchOrderEntry}
                  onOpenDispatchBatch={openDispatchBatch}
                  onDataChanged={() => void loadBootstrap({ background: true })}
                />
              </div>
            ) : null}

            {visitedViews.has('dispatch') ? (
              <div hidden={view !== 'dispatch'} style={view === 'dispatch' ? undefined : { display: 'none' }}>
                <DispatchTransportPage
                  refreshKey={dataRefreshKey}
                  onLaunchOrderEntry={launchOrderEntry}
                  onOpenVehicleFreight={(vehicleGroupId) => {
                    setDeepLinkVehicleGroupId(vehicleGroupId)
                    setView('freight')
                  }}
                  onOpenVariances={() => setView('variances')}
                  onDataChanged={() => void loadBootstrap({ background: true })}
                />
              </div>
            ) : null}

            {visitedViews.has('pending') ? (
              <div hidden={view !== 'pending'} style={view === 'pending' ? undefined : { display: 'none' }}>
                <PendingAttributionPage onDataChanged={() => void loadBootstrap({ background: true })} />
              </div>
            ) : null}

            {(['freight', 'other-costs', 'variances'] as const).map((costMode) =>
              visitedViews.has(costMode) ? (
                <div key={costMode} hidden={view !== costMode} style={view === costMode ? undefined : { display: 'none' }}>
                  <CostsVariancesPage
                    mode={costMode}
                    initialVehicleGroupId={deepLinkVehicleGroupId}
                    initialDealId={deepLinkDealId}
                    initialContractId={deepLinkContractId}
                    onClearDeepLink={() => {
                      setDeepLinkVehicleGroupId(null)
                      setDeepLinkDealId(null)
                      setDeepLinkContractId(null)
                    }}
                    onDataChanged={() => void loadBootstrap({ background: true })}
                  />
                </div>
              ) : null,
            )}

            {activeFolioCatalog ? (
              <FolioCatalogWorkspace
                key={view}
                catalogKey={activeFolioCatalog.catalogKey}
                presetFilter={activeFolioCatalog.presetFilter}
                title={activeFolioCatalog.title}
                toastEventName={TOAST_EVENT}
                onRecordMutated={() => void loadBootstrap()}
              />
            ) : null}

            {view === 'folio-signing-assets' ? (
              <FolioSigningAssetsWorkspace
                title="印章与签名"
                sourceApp="pacta"
                toastEventName={TOAST_EVENT}
                onAssetMutated={() => {
                  void loadBootstrap()
                }}
              />
            ) : null}

            {view === 'preferences' ? (
              <PreferencesPage
                catalog={bootstrap.catalog}
                preferences={bootstrap.preferences}
                signatures={bootstrap.personalSignatures}
                onUpdated={() => void loadBootstrap()}
              />
            ) : null}

            {view === 'settings' && isAdmin ? (
              <PactaSettingsPage
                catalog={bootstrap.catalog}
                onDataChanged={() => void loadBootstrap()}
              />
            ) : null}
            </Suspense>
          </ContentRefreshTransition>
        </AppShell>
      </FeishuSettingsProvider>
    </AccountThemeProvider>
  )
}
