import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isBackgroundPreloadAllowed, useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import {
  BarChart3,
  BookOpen,
  BookUser,
  Building2,
  ClipboardList,
  Coins,
  FileCheck2,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  GitBranch,
  LogOut,
  Package,
  Settings,
  SlidersHorizontal,
  Users,
  Warehouse,
} from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_API_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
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
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import type { ManualDefaultTabKey } from '@trada/ui/visualManual'
import type { PactaManualTargetView } from './components/PactaManualPage'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { PactaTableViewSyncProvider } from './lib/tableViewSync'
import {
  FeishuSettingsMobileAction,
  FeishuSettingsProvider,
  FeishuSettingsSidebarAction,
} from '../../../integrations/feishuIdentity'
import type { FolioCatalogKey, FolioEntityPresetFilter } from '../../../integrations/folioCatalog'
import { FOLIO_SESSION_EXPIRED_EVENT, prefetchFolioBootstrap } from '../../../integrations/folioCatalog/api'
import { clearAllSwrCaches, readActiveShellAuthUserId } from '@trada/ui/sessionDataCache'
import { checkPassAuthSession, clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from '../../../integrations/passAuthSession'
import { createCustomerBusinessApi } from '../../../integrations/customerBusiness/api'
import { api, ApiError, SESSION_EXPIRED_EVENT, TOAST_EVENT, toast } from './api'
import {
  clearAllPactaCaches,
  getContractsCache,
  pactaBootstrapCache,
  pactaBusinessExpensesCache,
  pactaDealsCache,
  pactaInvoiceSubmissionsCache,
  pactaVariancesCache,
} from './dataCache'
import type { OpenContractRequest } from './components/ContractsOrdersPage'
import type {
  CostsExpenseDeepLink,
  CostsTab,
  VarianceClaimDeepLink,
} from './components/CostsVariancesPage'
import type { OrderEntryLaunch } from './draftLaunch'
import type { PactaBootstrapResponse } from './types'

const loadContractEntryPage = () => import('../../../integrations/contractEntry').then((m) => ({ default: m.ContractEntryPage }))
const loadFolioCatalogWorkspace = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.FolioCatalogWorkspace }))
const loadContractsOrdersPage = () => import('./components/ContractsOrdersPage').then((m) => ({ default: m.ContractsOrdersPage }))
const loadCustomerBusinessLineageBoard = () =>
  import('../../../integrations/customerBusiness').then((m) => ({ default: m.CustomerBusinessLineageBoard }))
const loadAllocationMatrixPage = () => import('./components/AllocationMatrixPage').then((m) => ({ default: m.AllocationMatrixPage }))
const loadCostsVariancesPage = () => import('./components/CostsVariancesPage').then((m) => ({ default: m.CostsVariancesPage }))
const loadInvoiceSubmissionsPage = () => import('./components/InvoiceSubmissionsPage').then((m) => ({ default: m.InvoiceSubmissionsPage }))
const loadOrdersPage = () => import('./components/OrdersPage').then((m) => ({ default: m.OrdersPage }))
const loadPactaDraftWorkbenchPage = () => import('./components/PactaDraftWorkbenchPage').then((m) => ({ default: m.PactaDraftWorkbenchPage }))
const loadPactaSettingsPage = () => import('./components/PactaSettingsPage').then((m) => ({ default: m.PactaSettingsPage }))
const loadPreferencesPage = () => import('./components/PreferencesPage').then((m) => ({ default: m.PreferencesPage }))
const loadPactaManualPage = () => import('./components/PactaManualPage').then((m) => ({ default: m.PactaManualPage }))

const ContractEntryPage = lazy(loadContractEntryPage)
const FolioCatalogWorkspace = lazy(loadFolioCatalogWorkspace)
const ContractsOrdersPage = lazy(loadContractsOrdersPage)
const CustomerBusinessLineageBoard = lazy(loadCustomerBusinessLineageBoard)
const AllocationMatrixPage = lazy(loadAllocationMatrixPage)
const CostsVariancesPage = lazy(loadCostsVariancesPage)
const InvoiceSubmissionsPage = lazy(loadInvoiceSubmissionsPage)
const OrdersPage = lazy(loadOrdersPage)
const PactaDraftWorkbenchPage = lazy(loadPactaDraftWorkbenchPage)
const PactaSettingsPage = lazy(loadPactaSettingsPage)
const PreferencesPage = lazy(loadPreferencesPage)
const PactaManualPage = lazy(loadPactaManualPage)

const PACTA_VIEW_PRELOAD_CONFIG: Record<PactaView, { load: () => Promise<unknown>; priority: number }> = {
  draft: { load: loadPactaDraftWorkbenchPage, priority: 0 },
  orders: { load: loadOrdersPage, priority: 0 },
  'contract-entry': { load: loadContractEntryPage, priority: 1 },
  contracts: { load: loadContractsOrdersPage, priority: 1 },
  'business-lineage': { load: loadCustomerBusinessLineageBoard, priority: 1 },
  'allocation-matrix': { load: loadAllocationMatrixPage, priority: 1 },
  costs: { load: loadCostsVariancesPage, priority: 1 },
  invoices: { load: loadInvoiceSubmissionsPage, priority: 1 },
  'folio-groups': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-counterparties': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-own-entities': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-products': { load: loadFolioCatalogWorkspace, priority: 2 },
  'folio-locations': { load: loadFolioCatalogWorkspace, priority: 2 },
  preferences: { load: loadPreferencesPage, priority: 2 },
  settings: { load: loadPactaSettingsPage, priority: 2 },
  manual: { load: loadPactaManualPage, priority: 2 },
}

type PactaView =
  | 'contract-entry'
  | 'contracts'
  | 'business-lineage'
  | 'allocation-matrix'
  | 'draft'
  | 'orders'
  | 'costs'
  | 'invoices'
  | 'folio-groups'
  | 'folio-counterparties'
  | 'folio-own-entities'
  | 'folio-products'
  | 'folio-locations'
  | 'preferences'
  | 'settings'
  | 'manual'

type ContractKindFilter = 'all' | 'sale' | 'purchase'

const APP_BRAND = appBrandFor('pacta')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('pacta')
const LOGIN_HREF = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/pacta/')}`
const VALID_VIEWS: readonly PactaView[] = [
  'contract-entry',
  'contracts',
  'business-lineage',
  'allocation-matrix',
  'draft',
  'orders',
  'costs',
  'invoices',
  'folio-groups',
  'folio-counterparties',
  'folio-own-entities',
  'folio-products',
  'folio-locations',
  'preferences',
  'settings',
  'manual',
]

function readManualTabFromLocation(): ManualDefaultTabKey {
  const value = new URLSearchParams(window.location.search).get('manualTab')
  return value === 'anatomy' || value === 'rules' ? value : 'flow'
}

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
  if (value === 'groups' || value === 'contract-groups') return 'contracts'
  if (value === 'dispatch' || value === 'pending') return 'orders'
  if (value === 'freight' || value === 'other-costs' || value === 'variances') return 'costs'
  return VALID_VIEWS.includes(value as PactaView) ? (value as PactaView) : 'contracts'
}

function readCostsTabFromLocation(): CostsTab {
  const params = new URLSearchParams(window.location.search)
  const rawView = params.get('view')
  if (rawView === 'variances') return 'claims'
  if (rawView === 'freight' || rawView === 'other-costs') return 'expenses'
  return params.get('tab') === 'claims' ? 'claims' : 'expenses'
}

function readExpenseDeepLinkFromLocation(): CostsExpenseDeepLink | null {
  const params = new URLSearchParams(window.location.search)
  const rawView = params.get('view')
  const vehicleGroupId = params.get('vehicleGroupId')
  const dealId = params.get('dealId')
  const contractId = params.get('contractId')
  if (rawView === 'freight') {
    return {
      kind: 'freight',
      openModal: Boolean(vehicleGroupId),
      vehicleGroupId,
      nonce: Date.now() + Math.random(),
    }
  }
  if (rawView === 'other-costs') {
    return {
      kind: 'other',
      openModal: Boolean(dealId || contractId),
      dealId,
      contractId,
      nonce: Date.now() + Math.random(),
    }
  }
  if (rawView === 'costs' && params.get('tab') !== 'claims') {
    if (vehicleGroupId) {
      return {
        kind: 'freight',
        openModal: true,
        vehicleGroupId,
        nonce: Date.now() + Math.random(),
      }
    }
    if (dealId || contractId) {
      return {
        kind: 'other',
        openModal: true,
        dealId,
        contractId,
        nonce: Date.now() + Math.random(),
      }
    }
  }
  return null
}

function readVarianceDeepLinkFromLocation(): VarianceClaimDeepLink | null {
  const params = new URLSearchParams(window.location.search)
  const rawView = params.get('view')
  const contractId = params.get('contractId')
  if ((rawView === 'variances' || (rawView === 'costs' && params.get('tab') === 'claims')) && contractId) {
    return { contractId, nonce: Date.now() + Math.random() }
  }
  return null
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
  const [costsTab, setCostsTab] = useState<CostsTab>(readCostsTabFromLocation)
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(readManualTabFromLocation)
  const [visitedViews, setVisitedViews] = useState<Set<PactaView>>(() => new Set([readViewFromLocation()]))
  const effectiveVisitedViews = visitedViews.has(view) ? visitedViews : new Set([...visitedViews, view])
  if (!visitedViews.has(view)) {
    setVisitedViews(effectiveVisitedViews)
  }
  const [lastFolioCatalog, setLastFolioCatalog] = useState<(typeof FOLIO_CATALOG_MAP)[PactaView]>(() => FOLIO_CATALOG_MAP[readViewFromLocation()])
  const [kindFilter, setKindFilter] = useState<ContractKindFilter>(readKindFromLocation)
  const draftSeqRef = useRef(1)
  const [draftTabs, setDraftTabs] = useState<Array<{ id: string; label: string; dirty: boolean; launch: OrderEntryLaunch | null }>>(() => [
    { id: 'draft-1', label: '制单草稿 #1', dirty: false, launch: null },
  ])
  const [activeDraftTabId, setActiveDraftTabId] = useState<string>('draft-1')
  const [dataRefreshKey, setDataRefreshKey] = useState(0)
  const [activeContractTabId, setActiveContractTabId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search)
    return readViewFromLocation() === 'contracts'
      ? params.get('contractId') || params.get('editContractId') || null
      : null
  })
  const [openContractRequest, setOpenContractRequest] = useState<OpenContractRequest | null>(() => {
    const editId = new URLSearchParams(window.location.search).get('editContractId')
    return editId ? { contractId: editId, editMode: true, nonce: 1 } : null
  })
  const [deepLinkCustomerKey] = useState<string | null>(() => {
    const value = new URLSearchParams(window.location.search).get('customerKey')
    return value?.trim() || null
  })
  const [deepLinkDealId, setDeepLinkDealId] = useState<string | null>(() => {
    return readViewFromLocation() === 'contracts'
      ? new URLSearchParams(window.location.search).get('dealId') || null
      : null
  })
  const [expenseDeepLink, setExpenseDeepLink] = useState<CostsExpenseDeepLink | null>(readExpenseDeepLinkFromLocation)
  const [varianceClaimDeepLink, setVarianceClaimDeepLink] = useState<VarianceClaimDeepLink | null>(
    readVarianceDeepLinkFromLocation,
  )
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [returnedInvoiceCount, setReturnedInvoiceCount] = useState<number>(() => {
    const cached = pactaInvoiceSubmissionsCache.read()?.submissions
    return cached ? cached.filter((s) => s.status === 'returned').length : 0
  })

  const actor = bootstrap?.actor ?? null
  const isAdmin = Boolean(actor && (actor.isPlatformAdmin || actor.role === 'admin'))
  const pactaCustomerBusinessApi = useMemo(
    () =>
      createCustomerBusinessApi({
        apiBasePath: TRADA_API_BASE_PATHS.pacta,
        sessionExpiredEventName: SESSION_EXPIRED_EVENT,
      }),
    [],
  )

  const refreshReturnedInvoiceCount = useCallback(async (authUserIdOverride?: string | null) => {
    const uid = authUserIdOverride ?? pactaBootstrapCache.read()?.actor.authUserId
    try {
      const res = await api.listInvoiceSubmissions()
      if (Array.isArray(res?.submissions)) {
        pactaInvoiceSubmissionsCache.write(res, uid)
        setReturnedInvoiceCount(res.submissions.filter((s) => s.status === 'returned').length)
      }
    } catch {
      // Non-blocking badge update
    }
  }, [])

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
      void refreshReturnedInvoiceCount(data.actor.authUserId)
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
  }, [refreshReturnedInvoiceCount])

  useEffect(() => {
    void loadBootstrap({ background: Boolean(initialBootSnapshot) })
    // Launch initial view's primary data fetch concurrently with bootstrap to avoid a serial waterfall.
    const initialAuthUserId = shellSnapshot?.authUserId ?? null
    if (view === 'contracts') {
      if (!getContractsCache(kindFilter, 'active').isFresh(10_000, initialAuthUserId)) {
        void api.listContracts({ kind: kindFilter, status: 'active' })
          .then((data) => getContractsCache(kindFilter, 'active').write(data, initialAuthUserId))
          .catch(() => undefined)
      }
      if (!pactaDealsCache.isFresh(10_000, initialAuthUserId)) {
        void api.listDeals()
          .then((data) => pactaDealsCache.write(data, initialAuthUserId))
          .catch(() => undefined)
      }
    } else if (view === 'orders' && !getContractsCache('all', 'active').isFresh(10_000, initialAuthUserId)) {
      void api.listContracts({ kind: 'all', status: 'active' })
        .then((data) => getContractsCache('all', 'active').write(data, initialAuthUserId))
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
      if (view !== 'contracts' && !pactaDealsCache.isFresh(60_000, authUserId)) {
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
    if (effectiveView === 'costs') {
      params.set('tab', costsTab)
    } else {
      params.delete('tab')
    }
    if (effectiveView === 'manual') {
      params.set('manualTab', manualTab)
    } else {
      params.delete('manualTab')
    }
    if (effectiveView === 'contracts' && kindFilter !== 'all') {
      params.set('kind', kindFilter)
    } else {
      params.delete('kind')
    }
    params.delete('editContractId')
    const keepCostsDeal = effectiveView === 'costs' && Boolean(expenseDeepLink?.dealId)
    const keepCostsVehicleGroup = effectiveView === 'costs' && Boolean(expenseDeepLink?.vehicleGroupId)
    const keepCostsContract =
      effectiveView === 'costs' &&
      Boolean(expenseDeepLink?.contractId || varianceClaimDeepLink?.contractId)
    if (!keepCostsDeal && !(effectiveView === 'contracts' && deepLinkDealId)) {
      params.delete('dealId')
    }
    if (!keepCostsVehicleGroup) {
      params.delete('vehicleGroupId')
    }
    if (effectiveView === 'contracts') {
      if (activeContractTabId) params.set('contractId', activeContractTabId)
      else params.delete('contractId')
    } else if (!keepCostsContract) {
      params.delete('contractId')
    }
    if (effectiveView !== 'business-lineage') {
      params.delete('lineageCustomer')
      params.delete('lineageAnchorKind')
      params.delete('lineageAnchorId')
      params.delete('lineageStatus')
    }
    const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`
    if (nextUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [
    view,
    costsTab,
    manualTab,
    kindFilter,
    bootstrap,
    isAdmin,
    activeContractTabId,
    deepLinkDealId,
    expenseDeepLink,
    varianceClaimDeepLink,
  ])

  useEffect(() => {
    const onPopState = () => {
      const nextView = readViewFromLocation()
      setView(nextView)
      setCostsTab(readCostsTabFromLocation())
      setManualTab(readManualTabFromLocation())
      setKindFilter(readKindFromLocation())
      if (nextView === 'contracts') {
        const params = new URLSearchParams(window.location.search)
        const contractId = params.get('contractId')
        if (contractId) {
          setOpenContractRequest({ contractId, nonce: Date.now() + Math.random() })
        }
        const dealId = params.get('dealId')
        if (dealId) {
          setDeepLinkDealId(dealId)
        }
      } else if (nextView === 'costs') {
        const nextExpense = readExpenseDeepLinkFromLocation()
        const nextVariance = readVarianceDeepLinkFromLocation()
        if (nextExpense) setExpenseDeepLink(nextExpense)
        if (nextVariance) setVarianceClaimDeepLink(nextVariance)
      }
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
    setView(next)
    setMenuOpen(false)
  }

  const openContractDetail = useCallback((contractId: string, options?: { editMode?: boolean }) => {
    setOpenContractRequest({
      contractId,
      editMode: options?.editMode,
      nonce: Date.now() + Math.random(),
    })
    setView('contracts')
    setMenuOpen(false)
  }, [])

  const launchOrderEntry = (target: OrderEntryLaunch) => {
    const nonce = Date.now() + Math.random()
    const nextLaunch: OrderEntryLaunch = { ...target, nonce }
    if (target.mode === 'from_batch') {
      const existing = draftTabs.find((t) => t.launch?.mode === 'from_batch' && t.launch.batchId === target.batchId)
      if (existing) {
        setDraftTabs((prev) => prev.map((t) => (t.id === existing.id ? { ...t, launch: nextLaunch } : t)))
        setActiveDraftTabId(existing.id)
        setView('draft')
        setMenuOpen(false)
        return
      }
    }
    const contractRefId = target.saleContractId ?? target.purchaseContractId
    const cachedContract = contractRefId
      ? getContractsCache('all', 'active').read()?.contracts.find((c) => c.contractId === contractRefId)
      : undefined
    const canReuseSoleCleanDefault =
      draftTabs.length === 1 &&
      draftTabs[0]!.id === 'draft-1' &&
      !draftTabs[0]!.dirty &&
      draftTabs[0]!.launch === null
    const seq = canReuseSoleCleanDefault ? 1 : (draftSeqRef.current += 1)
    const readableRef = cachedContract?.title || cachedContract?.code || (contractRefId ? contractRefId.slice(0, 8) : `#${seq}`)
    const label =
      target.mode === 'from_sale' || target.mode === 'from_purchase'
        ? `${target.primaryAction === 'order' ? '订单' : '排车'} · ${readableRef}`
        : target.mode === 'from_batch'
          ? `批次 · ${(target.batchId ?? '').slice(0, 8) || `#${seq}`}`
          : `制单草稿 #${seq}`
    if (canReuseSoleCleanDefault) {
      setDraftTabs([{ id: 'draft-1', label, dirty: false, launch: nextLaunch }])
      setActiveDraftTabId('draft-1')
    } else {
      const id = `draft-${seq}-${Date.now()}`
      setDraftTabs((prev) => [...prev, { id, label, dirty: false, launch: nextLaunch }])
      setActiveDraftTabId(id)
    }
    setView('draft')
    setMenuOpen(false)
  }

  const handleAddDraftTab = () => {
    draftSeqRef.current += 1
    const seq = draftSeqRef.current
    const id = `draft-${seq}-${Date.now()}`
    setDraftTabs((prev) => [...prev, { id, label: `制单草稿 #${seq}`, dirty: false, launch: null }])
    setActiveDraftTabId(id)
  }

  const handleCloseDraftTab = (tabId: string) => {
    if (draftTabs.length <= 1) return
    const idx = draftTabs.findIndex((t) => t.id === tabId)
    const remaining = draftTabs.filter((t) => t.id !== tabId)
    setDraftTabs(remaining)
    if (activeDraftTabId === tabId) {
      const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
      setActiveDraftTabId(fallback.id)
    }
  }

  const openDispatchBatch = (batchId: string) => {
    launchOrderEntry({ mode: 'from_batch', batchId })
  }

  const pactaPreloadItems = useMemo<ChunkPreloadItem[]>(() => {
    const authUserId = bootstrap?.actor.authUserId
    const prefetchContracts = async () => {
      if (getContractsCache('all', 'active').isFresh(60_000, authUserId)) return
      const data = await api.listContracts({ kind: 'all', status: 'active' })
      getContractsCache('all', 'active').write(data, authUserId)
    }
    const prefetchDeals = async () => {
      if (pactaDealsCache.isFresh(60_000, authUserId)) return
      const data = await api.listDeals()
      pactaDealsCache.write(data, authUserId)
    }
    const prefetchBusinessExpenses = async () => {
      if (pactaBusinessExpensesCache.isFresh(60_000, authUserId)) return
      const data = await api.listBusinessExpenses()
      pactaBusinessExpensesCache.write(data, authUserId)
    }
    const prefetchVariances = async () => {
      if (pactaVariancesCache.isFresh(60_000, authUserId)) return
      const data = await api.listVariances()
      pactaVariancesCache.write(data, authUserId)
    }
    const prefetchFolio = () => prefetchFolioBootstrap(authUserId)

    const keys: PactaView[] = [
      'draft',
      'orders',
      'contract-entry',
      'contracts',
      'business-lineage',
      'costs',
      'invoices',
      'folio-groups',
      'folio-counterparties',
      'folio-own-entities',
      'folio-products',
      'folio-locations',
      'preferences',
      'manual',
      ...(bootstrap?.actor.isPlatformAdmin || bootstrap?.actor.role === 'admin' ? (['settings'] as const) : []),
    ]
    return keys.map((key) => {
      const base = { key, ...PACTA_VIEW_PRELOAD_CONFIG[key] }
      if (!authUserId) return base
      switch (key) {
        case 'contract-entry':
          return {
            ...base,
            dataKey: 'contract-entry-bootstrap',
            prefetchData: () =>
              import('../../../integrations/contractEntry/api').then((m) =>
                m.prefetchContractEditorBootstrap(TRADA_API_BASE_PATHS.pacta, SESSION_EXPIRED_EVENT),
              ),
          }
        case 'orders':
          return { ...base, dataKey: 'pacta-contracts', prefetchData: prefetchContracts }
        case 'contracts':
          return {
            ...base,
            dataKey: 'pacta-contracts',
            prefetchData: async () => {
              await Promise.all([prefetchContracts(), prefetchDeals()])
            },
          }
        case 'costs':
          return {
            ...base,
            prefetchData: async () => {
              await Promise.all([prefetchBusinessExpenses(), prefetchVariances()])
            },
          }
        case 'folio-groups':
        case 'folio-counterparties':
        case 'folio-own-entities':
        case 'folio-products':
        case 'folio-locations':
          return { ...base, dataKey: 'folio-bootstrap', prefetchData: prefetchFolio }
        default:
          return base
      }
    })
  }, [bootstrap?.actor.authUserId, bootstrap?.actor.isPlatformAdmin, bootstrap?.actor.role])

  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(bootstrap) && !loading,
    activeKey: view,
    items: pactaPreloadItems,
  })

  const renderShellHost = (authUserId: string | null, disabled: boolean, children: import('react').ReactNode) => (
    <AccountThemeProvider toastEventName={TOAST_EVENT} authUserId={authUserId}>
      <PactaTableViewSyncProvider
        authUserId={authUserId}
        userLabel={bootstrap?.actor.displayName || bootstrap?.actor.username || shellSnapshot?.displayName || undefined}
        toastEventName={TOAST_EVENT}
      >
        <FeishuSettingsProvider key={authUserId ?? 'anonymous'} disabled={disabled}>
          {children}
        </FeishuSettingsProvider>
      </PactaTableViewSyncProvider>
    </AccountThemeProvider>
  )

  if (loading && !shellSnapshot) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在加载 Pacta 合同履约工作区..." />
      </FullscreenState>
    )
  }

  if (loading && shellSnapshot) {
    const shellGroups = [
      {
        label: '合同与业务',
        items: [
          { key: 'contract-entry', label: '合同录入', icon: FilePenLine },
          { key: 'contracts', label: '合同管理', icon: FileCheck2 },
          { key: 'business-lineage', label: '业务链路看板', icon: GitBranch },
        ],
      },
      { label: '订单与运输', items: [{ key: 'draft', label: '制单台', icon: FileText }, { key: 'orders', label: '订单管理', icon: ClipboardList }] },
      { label: '费用与票据', items: [{ key: 'costs', label: '费用管理', icon: Coins }, { key: 'invoices', label: '发票提交', icon: FileSpreadsheet }] },
    ]
    const shellFolioItems = [
      { key: 'folio-groups', label: '往来集团', icon: Users },
      { key: 'folio-counterparties', label: '往来主体', icon: BookUser },
      { key: 'folio-own-entities', label: '我方主体', icon: Building2 },
      { key: 'folio-products', label: '产品', icon: Package },
      { key: 'folio-locations', label: '仓库', icon: Warehouse },
    ]
    return renderShellHost(
      shellSnapshot.authUserId,
      true,
      <AppShell
        brand={APP_BRAND}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((v) => !v)}
        appSwitchOptions={APP_SWITCH_OPTIONS}
        version={getAppReleaseVersion('pacta')}
        nav={
          <nav className="nav-list" aria-label="Pacta 主导航">
            {shellGroups.map((group) => (
              <SidebarNavGroup key={group.label} label={group.label}>
                {group.items.map(({ key, label, icon: Icon }) => (
                  <div aria-hidden="true" key={key} className={view === key ? 'nav-item nav-item--active' : 'nav-item'}>
                    <Icon size={17} aria-hidden="true" />
                    <span>{label}</span>
                  </div>
                ))}
              </SidebarNavGroup>
            ))}
            <SidebarFolioGroup label="Folio">
              {shellFolioItems.map(({ key, label, icon: Icon }) => (
                <div aria-hidden="true" key={key} className={view === key ? 'nav-item nav-item--active' : 'nav-item'}>
                  <Icon size={17} aria-hidden="true" />
                  <span>{label}</span>
                </div>
              ))}
            </SidebarFolioGroup>
            <div aria-hidden="true" className={view === 'manual' ? 'nav-item nav-item--active' : 'nav-item'}>
              <BookOpen size={16} aria-hidden="true" />
              <span>操作指南</span>
            </div>
          </nav>
        }
        footer={
          <SidebarUserMenu
            userIdentity={{ displayName: shellSnapshot.displayName, role: shellSnapshot.isPlatformAdmin ? '系统管理员' : '普通用户' }}
          >
            <SidebarUserMenuAction disabled icon={<LogOut size={15} />} label="退出登录" onClick={() => undefined} />
          </SidebarUserMenu>
        }
        mobile={{
          menuOpen: false,
          onToggleMenu: () => undefined,
          subtitle: APP_BRAND.subtitle,
          menu: null,
        }}
      >
        <LoadingState variant="page" message="正在加载 Pacta…" />
      </AppShell>,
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

  const roleLabel = isAdmin ? '系统管理员' : '普通用户'

  type NavItem = {
    key: PactaView
    label: string
    icon: typeof FileCheck2
    badgeCount?: number
    badgeLabel?: string
  }

  const contractNavItems: NavItem[] = [
    { key: 'contract-entry', label: '合同录入', icon: FilePenLine },
    { key: 'contracts', label: '合同管理', icon: FileCheck2 },
    { key: 'business-lineage', label: '业务链路看板', icon: GitBranch },
    { key: 'allocation-matrix', label: '配货看板', icon: BarChart3 },
  ]

  const fulfillmentNavItems: NavItem[] = [
    { key: 'draft', label: '制单台', icon: FileText },
    { key: 'orders', label: '订单管理', icon: ClipboardList },
  ]

  const costNavItems: NavItem[] = [
    { key: 'costs', label: '费用管理', icon: Coins },
    {
      key: 'invoices',
      label: '发票提交',
      icon: FileSpreadsheet,
      badgeCount: returnedInvoiceCount,
      badgeLabel: '已退回发票',
    },
  ]

  const folioNavItems: NavItem[] = [
    { key: 'folio-groups', label: '往来集团', icon: Users },
    { key: 'folio-counterparties', label: '往来主体', icon: BookUser },
    { key: 'folio-own-entities', label: '我方主体', icon: Building2 },
    { key: 'folio-products', label: '产品', icon: Package },
    { key: 'folio-locations', label: '仓库', icon: Warehouse },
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
          {item.badgeCount ? <PendingCountBadge count={item.badgeCount} label={item.badgeLabel} /> : null}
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
          {item.badgeCount ? <PendingCountBadge count={item.badgeCount} label={item.badgeLabel} /> : null}
        </button>
      )
    })

  const desktopNav = (
    <nav aria-label="Pacta 主导航" className="nav-list">
      <SidebarNavGroup label="合同与业务">
        {renderDesktopNavItems(contractNavItems)}
      </SidebarNavGroup>
      <SidebarNavGroup label="订单与运输">
        {renderDesktopNavItems(fulfillmentNavItems)}
      </SidebarNavGroup>
      <SidebarNavGroup label="费用与票据">
        {renderDesktopNavItems(costNavItems)}
      </SidebarNavGroup>
      <SidebarFolioGroup label="Folio">
        {renderDesktopNavItems(folioNavItems)}
      </SidebarFolioGroup>
      <SidebarNavGroup label="设置与管理">
        {renderDesktopNavItems(systemNavItems)}
      </SidebarNavGroup>
      <button
        type="button"
        className={view === 'manual' ? 'nav-item nav-item--active' : 'nav-item'}
        aria-current={view === 'manual' ? 'page' : undefined}
        title="操作指南"
        {...getPreloadProps('manual')}
        onClick={() => navigate('manual')}
      >
        <BookOpen size={16} aria-hidden="true" />
        <span>操作指南</span>
      </button>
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
      <MobileMenuSection label="合同与业务">
        {renderMobileNavItems(contractNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="订单与运输">
        {renderMobileNavItems(fulfillmentNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="费用与票据">
        {renderMobileNavItems(costNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="Folio">
        {renderMobileNavItems(folioNavItems)}
      </MobileMenuSection>
      <MobileMenuSection label="设置与管理">
        {renderMobileNavItems(systemNavItems)}
      </MobileMenuSection>
      <button
        type="button"
        className={`mobile-menu__item${view === 'manual' ? ' mobile-menu__item--active' : ''}`}
        aria-current={view === 'manual' ? 'page' : undefined}
        onClick={() => navigate('manual')}
      >
        <BookOpen size={16} aria-hidden="true" />
        <span>操作指南</span>
      </button>
      <MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void handleLogout()} />
    </>
  )

  const activeFolioCatalog = FOLIO_CATALOG_MAP[view]
  if (activeFolioCatalog && activeFolioCatalog !== lastFolioCatalog) {
    setLastFolioCatalog(activeFolioCatalog)
  }
  const mountedFolioCatalog = activeFolioCatalog ?? lastFolioCatalog
  const accessibleManualViews = new Set<PactaManualTargetView>(
    [...contractNavItems, ...fulfillmentNavItems, ...costNavItems].map((item) => item.key as PactaManualTargetView),
  )
  const orderedNavKeys = [...contractNavItems, ...fulfillmentNavItems, ...costNavItems, ...folioNavItems, ...systemNavItems, { key: 'manual' as const }].map((item) => item.key)
  const activeTransitionIndex = Math.max(0, orderedNavKeys.indexOf(view))

  return renderShellHost(
    bootstrap.actor.authUserId,
    sessionExpired,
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
          <ContentRefreshTransition preserveScroll={false} transitionIndex={activeTransitionIndex} transitionKey={view}>
            {effectiveVisitedViews.has('contract-entry') ? (
              <div hidden={view !== 'contract-entry'} style={view === 'contract-entry' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <ContractEntryPage
                    apiBasePath={TRADA_API_BASE_PATHS.pacta}
                    sessionExpiredEventName={SESSION_EXPIRED_EVENT}
                    onNotify={(message, tone) => toast(message, tone === 'error' ? 'error' : tone === 'info' ? 'info' : 'success')}
                    onContractSaved={() => {
                      void import('../../../integrations/folioCatalog').then((m) => m.clearFolioCatalogWorkspaceCache())
                      setDataRefreshKey((k) => k + 1)
                      void loadBootstrap()
                    }}
                    onOpenExistingContract={(contractId) => openContractDetail(contractId)}
                  />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('contracts') ? (
              <div hidden={view !== 'contracts'} style={view === 'contracts' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <ContractsOrdersPage
                    actor={bootstrap.actor}
                    catalog={bootstrap.catalog}
                    kindFilter={kindFilter}
                    refreshKey={dataRefreshKey}
                    initialActiveContractId={activeContractTabId}
                    initialCustomerKey={view === 'contracts' ? deepLinkCustomerKey : null}
                    initialDealId={view === 'contracts' ? deepLinkDealId : null}
                    openContractRequest={openContractRequest}
                    onClearOpenContractRequest={() => setOpenContractRequest(null)}
                    onClearInitialDealId={() => setDeepLinkDealId(null)}
                    onActiveContractIdChange={setActiveContractTabId}
                    onKindFilterChange={setKindFilter}
                    onOpenOtherCostsForContract={(contractId, dealId) => {
                      setCostsTab('expenses')
                      setExpenseDeepLink({
                        kind: 'other',
                        openModal: true,
                        dealId: dealId ?? null,
                        contractId,
                        nonce: Date.now() + Math.random(),
                      })
                      setView('costs')
                    }}
                    onOpenDispatchBatch={openDispatchBatch}
                    onLaunchOrderEntry={launchOrderEntry}
                    onInvoiceSubmitted={() => void refreshReturnedInvoiceCount()}
                    onDataChanged={() => void loadBootstrap({ background: true })}
                  />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('business-lineage') ? (
              <div hidden={view !== 'business-lineage'} style={view === 'business-lineage' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载业务链路看板…" />}>
                  <CustomerBusinessLineageBoard
                    host="pacta"
                    api={pactaCustomerBusinessApi}
                    active={view === 'business-lineage'}
                    onOpenDispatchBatch={openDispatchBatch}
                  />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('allocation-matrix') ? (
              <div hidden={view !== 'allocation-matrix'} style={view === 'allocation-matrix' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <AllocationMatrixPage />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('draft') ? (
              <div className="pacta-draft-host" hidden={view !== 'draft'} style={view === 'draft' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <DocumentTabsBar
                    label="制单草稿"
                    options={draftTabs.map<WorkspaceTab<string>>((t) => ({
                      value: t.id,
                      label: t.label,
                      closable: draftTabs.length > 1,
                      dirty: t.dirty,
                    }))}
                    value={activeDraftTabId}
                    onChange={setActiveDraftTabId}
                    onCloseTab={handleCloseDraftTab}
                    onAddTab={handleAddDraftTab}
                    addTabLabel="新建制单草稿"
                  />
                  {draftTabs.map((tab) => {
                    const isTabActive = activeDraftTabId === tab.id
                    return (
                      <div key={tab.id} hidden={!isTabActive} style={isTabActive ? undefined : { display: 'none' }}>
                        <PactaDraftWorkbenchPage
                          bootstrap={bootstrap}
                          launch={tab.launch}
                          persistSession={tab.id === 'draft-1'}
                          onClearLaunch={() =>
                            setDraftTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, launch: null } : t)))
                          }
                          onDirtyChange={(dirty) =>
                            setDraftTabs((prev) =>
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
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('orders') ? (
              <div hidden={view !== 'orders'} style={view === 'orders' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <OrdersPage
                    actor={bootstrap.actor}
                    catalog={bootstrap.catalog}
                    refreshKey={dataRefreshKey}
                    onLaunchOrderEntry={launchOrderEntry}
                    onOpenDispatchBatch={openDispatchBatch}
                    onOpenVariances={(claim) => {
                      setCostsTab('claims')
                      setVarianceClaimDeepLink({
                        ...claim,
                        nonce: Date.now() + Math.random(),
                      })
                      setView('costs')
                    }}
                    onInvoiceSubmitted={() => void refreshReturnedInvoiceCount()}
                    onDataChanged={() => {
                      setDataRefreshKey((k) => k + 1)
                      void loadBootstrap({ background: true })
                    }}
                  />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('costs') ? (
              <div hidden={view !== 'costs'} style={view === 'costs' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                  <CostsVariancesPage
                    actor={bootstrap.actor}
                    catalog={bootstrap.catalog}
                    activeTab={costsTab}
                    onTabChange={setCostsTab}
                    expenseDeepLink={expenseDeepLink}
                    varianceClaimDeepLink={varianceClaimDeepLink}
                    onClearExpenseDeepLink={() => setExpenseDeepLink(null)}
                    onClearVarianceDeepLink={() => setVarianceClaimDeepLink(null)}
                    onInvoiceSubmitted={() => void refreshReturnedInvoiceCount()}
                    onDataChanged={() => {
                      setDataRefreshKey((k) => k + 1)
                      void loadBootstrap({ background: true })
                    }}
                  />
                </Suspense>
              </div>
            ) : null}

            {effectiveVisitedViews.has('invoices') ? (
              <div hidden={view !== 'invoices'} style={view === 'invoices' ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载发票提交…" />}>
                  <InvoiceSubmissionsPage
                    actor={bootstrap.actor}
                    refreshKey={dataRefreshKey}
                    onSubmissionsChanged={(items) =>
                      setReturnedInvoiceCount(items.filter((s) => s.status === 'returned').length)
                    }
                  />
                </Suspense>
              </div>
            ) : null}

            {mountedFolioCatalog ? (
              <div hidden={!activeFolioCatalog} style={activeFolioCatalog ? undefined : { display: 'none' }}>
                <Suspense fallback={<LoadingState variant="page" message="正在加载共同资料…" />}>
                  <FolioCatalogWorkspace
                    catalogKey={mountedFolioCatalog.catalogKey}
                    presetFilter={mountedFolioCatalog.presetFilter}
                    title={mountedFolioCatalog.title}
                    toastEventName={TOAST_EVENT}
                    onRecordMutated={() => void loadBootstrap({ background: true })}
                  />
                </Suspense>
              </div>
            ) : null}

            {view === 'preferences' ? (
              <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                <PreferencesPage
                  catalog={bootstrap.catalog}
                  preferences={bootstrap.preferences}
                  signatures={bootstrap.personalSignatures}
                  onUpdated={() => void loadBootstrap()}
                />
              </Suspense>
            ) : null}

            {view === 'settings' && isAdmin ? (
              <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
                <PactaSettingsPage
                  catalog={bootstrap.catalog}
                  onDataChanged={() => void loadBootstrap()}
                />
              </Suspense>
            ) : null}

            {view === 'manual' ? (
              <Suspense fallback={<LoadingState variant="page" message="正在加载操作指南…" />}>
                <PactaManualPage
                  activeTab={manualTab}
                  onTabChange={setManualTab}
                  accessibleViews={accessibleManualViews}
                  onNavigate={navigate}
                />
              </Suspense>
            ) : null}
          </ContentRefreshTransition>
        </AppShell>,
  )
}
