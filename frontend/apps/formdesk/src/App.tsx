import { AccountThemeProvider } from '../../../integrations/themePreference'
import { TableViewSyncProvider } from '../../../integrations/tableViewPreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { FOLIO_SESSION_EXPIRED_EVENT } from '../../../integrations/folioCatalog/api'
import type { FolioCatalogKey, FolioEntityPresetFilter } from '../../../integrations/folioCatalog'
import { MobileMenuSection, SidebarFolioGroup, SidebarNavGroup, SidebarUserMenu, SidebarUserMenuAction, MobileMenuAction, usePreviewChrome } from '@trada/ui/shell'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { displayRemark } from "@trada/ui/displayRemark"
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import { BookUser, Building2, Eye, FileText, LogOut, Package, ScrollText, Settings, SlidersHorizontal, Signature, Warehouse } from "lucide-react"
import { appBrandFor, appSwitchOptionsFor } from "@trada/ui/appSwitch"
import { getAppReleaseVersion } from "@trada/shared/releaseVersions"
import { TRADA_API_BASE_PATHS, TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology"
import { ContentRefreshTransition } from "@trada/ui/motion"
import { Button } from "@trada/ui/controls"
import { useConfirmDialog } from "@trada/ui/surfaces"
import { ErrorState, FullscreenState, LoadingState } from "@trada/ui/states"
import { DocumentTabsBar, type WorkspaceTab } from "@trada/ui/workspaceTabs"
import { AppShell, MobileMenuLogoutAction, PermissionDebugFloatingNotice as PermissionDebugNotice } from "@trada/ui/shell"
import { AccessDeniedScreen as SharedAccessDeniedScreen, PassAuthRedirectScreen as SharedPassAuthRedirectScreen, SessionExpiredDialog } from "@trada/ui/authScreens"
import { notifySessionRevoked, useIdleSessionGuard } from "@trada/ui/sessionGuard"
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import type { ToastTone } from "@trada/ui/toast"
import { createBlankDraftValues, createNextDraftValues } from "../shared/draftModel"
import { resolveDocument } from "../shared/documentResolver"
import { applyAutomaticSigningLayers, createEmptySignatureLayers } from "../shared/signingLayers"
import { clearCachedBootstrap, clearLegacyBridgeBootstrapHandoff, fetchBootstrapStatusWithCache, fetchBootstrapWithCache, readCachedBootstrapPayload, readFormDeskShellSessionSnapshot, requestErrorMessage, requestErrorStatus, requestJson, refreshPassAuthSession, revokePassAuthSession, SESSION_EXPIRED_EVENT } from "./api/client"
import { dispatchFormDeskToast } from "./components/toastEvents"
import type { BootstrapPayload, DraftFormValues, SignatureLayerState, UserRecord } from "../shared/types"
import { type ViewKey, type FormDeskPagePermissionKey, settingsPanelLabels, canAccessFormDeskPermission, canAccessFormDeskView } from "./workspaceModel"
import { MasterDataPreferencesProvider } from "./components/MasterDataPreferencesProvider"
import { LegacyUserPreviewNotice } from "./components/LegacyUserPreviewNotice"
import { LocalUserPreviewDialog } from "./components/LocalUserPreviewDialog"
import { previewUserId, setPreviewUserId } from "./api/userPreview"
const loadDraftWorkbench = () =>
  import('./features/draft/DraftWorkbench').then((mod) => ({ default: mod.DraftWorkbench }))
const DraftWorkbench = lazy(loadDraftWorkbench)
import {
  clearDraftSession,
  createEmptyDraftInputSession,
  draftSessionStorageKey,
  ensureDraftDispatchSessionId,
  loadDraftSession,
  saveDraftSession,
  type DraftInputSessionState,
} from "./features/draft/draftSessionStorage"
import type { PreferencesHubTab } from "./features/preferences/PreferencesHubWorkspace"
import { canAccessFormDeskSettings } from "./features/settings/formdeskSettingsAccess"
import { useLiveBootstrap } from './useLiveBootstrap'

const loadFolioCatalogWorkspace = () =>
  import('../../../integrations/folioCatalog').then((mod) => ({ default: mod.FolioCatalogWorkspace }))
const FolioCatalogWorkspace = lazy(loadFolioCatalogWorkspace)
const loadContractEditorModal = () =>
  import('../../../integrations/contractEntry').then((mod) => ({ default: mod.ContractEditorModal }))
const ContractEditorModal = lazy(loadContractEditorModal)
const loadFolioSigningAssetsWorkspace = () =>
  import('../../../integrations/folioCatalog').then((mod) => ({ default: mod.FolioSigningAssetsWorkspace }))
const FolioSigningAssetsWorkspace = lazy(loadFolioSigningAssetsWorkspace)
const loadPreferencesHubWorkspace = () =>
  import('./features/preferences/PreferencesHubWorkspace').then((mod) => ({ default: mod.PreferencesHubWorkspace }))
const PreferencesHubWorkspace = lazy(loadPreferencesHubWorkspace)
const loadFormDeskSettingsWorkspace = () =>
  import('./features/settings/FormDeskSettingsWorkspace').then((mod) => ({ default: mod.FormDeskSettingsWorkspace }))
const FormDeskSettingsWorkspace = lazy(loadFormDeskSettingsWorkspace)

type NavGroup = 'draft' | 'folio' | 'settings'
type NavItem = { id: ViewKey; label: string; icon: typeof FileText; permissionKey: FormDeskPagePermissionKey; group: NavGroup }

type LocationHashMode = 'push' | 'replace'

type FolioCatalogViewConfig = {
  catalogKey: FolioCatalogKey
  presetFilter?: FolioEntityPresetFilter
  title: string
}

const FOLIO_CATALOG_VIEWS: Partial<Record<ViewKey, FolioCatalogViewConfig>> = {
  customers: { catalogKey: 'entities', presetFilter: 'counterparty', title: '往来主体' },
  serviceCompanies: { catalogKey: 'entities', presetFilter: 'own', title: '我方主体' },
  products: { catalogKey: 'products', title: '产品' },
  warehouses: { catalogKey: 'locations', title: '仓库' },
  contracts: { catalogKey: 'contracts', title: '合同' },
}

const viewKeys: readonly ViewKey[] = [
  'draft',
  'customers',
  'upstreamCompanies',
  'serviceCompanies',
  'products',
  'contracts',
  'warehouses',
  'signingPresets',
  'settings',
  'accounts',
  'preferences',
]

const APP_BRAND = appBrandFor('formdesk')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('formdesk')

function userRoleLabel(user: UserRecord): string {
  if (user.role === 'admin') return '系统管理员'
  return '普通用户'
}

function canManageUserPreferences(user: UserRecord): boolean {
  return user.modulePermissions ? canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage') : user.role === 'admin'
}

function parseViewHash(hash: string): ViewKey | null {
  const value = decodeURIComponent(hash.replace(/^#/, '')).trim()

  return viewKeys.includes(value as ViewKey) ? (value as ViewKey) : null
}

function normalizeViewAndTab(raw: ViewKey | null): { view: ViewKey; preferencesTab?: PreferencesHubTab; redirected: boolean } {
  if (!raw) return { view: 'draft', redirected: false }
  if (raw === 'upstreamCompanies') return { view: 'customers', redirected: true }
  if (raw === 'accounts') return { view: 'preferences', preferencesTab: 'account', redirected: true }
  return { view: raw, redirected: false }
}

function getInitialRoute(): { view: ViewKey; preferencesTab?: PreferencesHubTab } {
  if (typeof window === 'undefined') {
    return { view: 'draft' }
  }

  const parsed = parseViewHash(window.location.hash)
  const normalized = normalizeViewAndTab(parsed)
  if (normalized.redirected) {
    writeActiveViewHash(normalized.view, 'replace')
  }
  return { view: normalized.view, preferencesTab: normalized.preferencesTab }
}

function writeActiveViewHash(view: ViewKey, mode: LocationHashMode = 'push') {
  if (typeof window === 'undefined') {
    return
  }

  const nextHash = `#${encodeURIComponent(view)}`
  const params = new URLSearchParams(window.location.search)
  const shouldClearTab = view !== 'preferences' && view !== 'settings' && params.has('tab')
  if (shouldClearTab) {
    params.delete('tab')
  }
  const nextSearch = params.toString() ? `?${params.toString()}` : ''

  if (window.location.hash === nextHash && !shouldClearTab) {
    return
  }

  if (mode === 'replace' || shouldClearTab) {
    window.history.replaceState(null, '', `${window.location.pathname}${nextSearch}${nextHash}`)
    return
  }

  window.location.hash = nextHash
}

function createDraftWithBootstrap(bootstrap: BootstrapPayload): DraftFormValues {
  return ensureDraftDispatchSessionId(createBlankDraftValues(bootstrap))
}

type InitialAppState = {
  bootstrap: BootstrapPayload | null
  draft: DraftFormValues | null
  draftInputSession: DraftInputSessionState
  signatureLayers: SignatureLayerState
  loading: boolean
}

function createInitialAppState(): InitialAppState {
  clearLegacyBridgeBootstrapHandoff()
  const cached = readCachedBootstrapPayload()
  if (cached) {
    const storageKey = draftSessionStorageKey(cached.currentUser.id, previewUserId())
    const restored = loadDraftSession(storageKey, cached)
    return {
      bootstrap: cached,
      draft: restored?.draft ?? createDraftWithBootstrap(cached),
      draftInputSession: restored
        ? {
            rawInputs: restored.rawInputs,
            vehicleRawInputs: restored.vehicleRawInputs,
            recognitionMode: restored.recognitionMode,
            isMultiLineMode: restored.isMultiLineMode,
          }
        : createEmptyDraftInputSession(),
      signatureLayers: restored?.signatureLayers ?? createEmptySignatureLayers(),
      loading: false,
    }
  }

  return {
    bootstrap: null,
    draft: null,
    draftInputSession: createEmptyDraftInputSession(),
    signatureLayers: createEmptySignatureLayers(),
    loading: true,
  }
}

function isFolioCatalogView(view: ViewKey): boolean {
  return Boolean(FOLIO_CATALOG_VIEWS[view])
}

function canOpenFormDeskView(user: UserRecord, view: ViewKey): boolean {
  if (view === 'settings') {
    return canAccessFormDeskView(user, 'settings') && canAccessFormDeskSettings(user)
  }
  return canAccessFormDeskView(user, view)
}

function createNavigationItems(user: UserRecord): NavItem[] {
  const items: NavItem[] = [
    { id: 'draft', label: '制单台', icon: FileText, permissionKey: 'formdesk.page.draft', group: 'draft' },
    { id: 'customers', label: '往来主体', icon: BookUser, permissionKey: 'formdesk.page.customers', group: 'folio' },
    { id: 'serviceCompanies', label: '我方主体', icon: Building2, permissionKey: 'formdesk.page.serviceCompanies', group: 'folio' },
    { id: 'products', label: '产品', icon: Package, permissionKey: 'formdesk.page.products', group: 'folio' },
    { id: 'warehouses', label: '仓库', icon: Warehouse, permissionKey: 'formdesk.page.warehouses', group: 'folio' },
    { id: 'contracts', label: '合同', icon: ScrollText, permissionKey: 'formdesk.page.contracts', group: 'folio' },
    { id: 'signingPresets', label: '印章与签名', icon: Signature, permissionKey: 'formdesk.page.signingPresets', group: 'folio' },
    { id: 'preferences', label: '偏好设置', icon: SlidersHorizontal, permissionKey: 'formdesk.page.accounts', group: 'settings' },
    ...(canAccessFormDeskSettings(user)
      ? [{ id: 'settings' as const, label: 'FormDesk 设置', icon: Settings, permissionKey: 'formdesk.page.settings' as const, group: 'settings' as const }]
      : []),
  ]

  return items.filter((item) => canAccessFormDeskPermission(user, item.permissionKey))
}

function firstAccessibleFormDeskView(user: UserRecord): ViewKey {
  return createNavigationItems(user)[0]?.id ?? 'draft'
}

function viewLabel(view: ViewKey): string {
  if (view === 'draft') return '制单台'
  if (view === 'customers' || view === 'upstreamCompanies') return '往来主体'
  if (view === 'preferences' || view === 'accounts') return '偏好设置'
  if (view === 'settings') return 'FormDesk 设置'
  return settingsPanelLabels[view]
}

function PassAuthRedirectScreen() {
  return <SharedPassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="formdesk" />
}

function AccessDeniedScreen({ message }: { message: string }) {
  return <SharedAccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading="尚未开通 FormDesk 访问权限" message={message} />
}

function formDeskPreloadItems(navItems: NavItem[], authUserId?: string | null): ChunkPreloadItem[] {
  const items: ChunkPreloadItem[] = []
  const hasFolioCatalog = navItems.some((item) => item.id in FOLIO_CATALOG_VIEWS)
  const prefetchFolio = () =>
    import('../../../integrations/folioCatalog/api').then((m) => m.prefetchFolioBootstrap(authUserId))
  for (const item of navItems) {
    if (item.id in FOLIO_CATALOG_VIEWS) {
      items.push({
        key: item.id,
        load: loadFolioCatalogWorkspace,
        dataKey: 'folio-bootstrap',
        prefetchData: prefetchFolio,
        priority: 1,
      })
    } else if (item.id === 'signingPresets') {
      items.push({ key: item.id, load: loadFolioSigningAssetsWorkspace, priority: 2 })
    } else if (item.id === 'preferences') {
      items.push({ key: item.id, load: loadPreferencesHubWorkspace, priority: 1 })
    } else if (item.id === 'settings') {
      items.push({ key: item.id, load: loadFormDeskSettingsWorkspace, priority: 2 })
    }
  }
  if (hasFolioCatalog || navItems.some((item) => item.id === 'draft')) {
    items.push({ key: '__contract-editor__', load: loadContractEditorModal, priority: 2 })
  }
  return items
}

function FormDeskSidebarNav({
  activeView,
  user,
  onNavigate,
  getPreloadProps,
}: {
  activeView: ViewKey
  user: UserRecord
  onNavigate: (view: ViewKey) => Promise<boolean>
  getPreloadProps?: (key: string) => { onMouseEnter: () => void; onMouseLeave?: () => void; onFocus: () => void }
}) {
  const navItems = createNavigationItems(user)
  const draftItems = navItems.filter((item) => item.group === 'draft')
  const folioItems = navItems.filter((item) => item.group === 'folio')
  const settingItems = navItems.filter((item) => item.group === 'settings')

  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const active = activeView === item.id

    return (
      <button
        key={item.id}
        aria-current={active ? 'page' : undefined}
        className={active ? 'nav-item nav-item--active' : 'nav-item'}
        {...(getPreloadProps ? getPreloadProps(item.id) : undefined)}
        onClick={() => void onNavigate(item.id)}
        type="button"
      >
        <Icon aria-hidden="true" size={16} />
        <span className="nav-item__label">{item.label}</span>
      </button>
    )
  }

  return (
    <nav aria-label="主导航" className="nav-list sidebar-main-nav">
      {draftItems.length > 0 ? (
        <SidebarNavGroup label="制单">
          {draftItems.map(renderItem)}
        </SidebarNavGroup>
      ) : null}
      {folioItems.length > 0 ? (
        <SidebarFolioGroup label="Folio">
          {folioItems.map(renderItem)}
        </SidebarFolioGroup>
      ) : null}
      {settingItems.length > 0 ? (
        <SidebarNavGroup label="设置与管理">
          {settingItems.map(renderItem)}
        </SidebarNavGroup>
      ) : null}
    </nav>
  )
}

function FormDeskMobileMenu({
  activeView,
  logoutDisabled,
  user,
  onLogout,
  onNavigate,
}: {
  activeView: ViewKey
  logoutDisabled: boolean
  user: UserRecord
  onLogout: () => void
  onNavigate: (view: ViewKey) => Promise<void>
}) {
  const navItems = createNavigationItems(user)
  const draftItems = navItems.filter((item) => item.group === 'draft')
  const folioItems = navItems.filter((item) => item.group === 'folio')
  const settingItems = navItems.filter((item) => item.group === 'settings')
  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const active = activeView === item.id
    return (
      <button key={item.id} aria-current={active ? 'page' : undefined}
        className={active ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
        onClick={() => void onNavigate(item.id)} type="button">
        <Icon aria-hidden="true" size={16} />
        <span>{item.label}</span>
      </button>
    )
  }

  return (
    <>
      {draftItems.map(renderItem)}
      {folioItems.length ? <MobileMenuSection label="Folio">{folioItems.map(renderItem)}</MobileMenuSection> : null}
      {settingItems.length ? <MobileMenuSection label="设置与管理">{settingItems.map(renderItem)}</MobileMenuSection> : null}
      <MobileMenuLogoutAction disabled={logoutDisabled} onLogout={onLogout} />
    </>
  )
}

function permissionDebugAccountLabel(account: { displayName: string; username: string }) {
  return account.displayName.trim() || account.username
}

function removePassAuthDebugQuery() {
  const url = new URL(window.location.href)

  if (!url.searchParams.has('passauthDebug')) {
    return
  }

  url.searchParams.delete('passauthDebug')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

function PermissionDebugFloatingNotice({
  permissionDebug,
  isExiting,
  onExit,
}: {
  permissionDebug: NonNullable<BootstrapPayload['permissionDebug']>
  isExiting: boolean
  onExit: () => void
}) {
  return (
    <PermissionDebugNotice
      title={`正在模拟：${permissionDebugAccountLabel(permissionDebug.target)}`}
      subtitle={`默认账号：${permissionDebugAccountLabel(permissionDebug.actor)}`}
      isExiting={isExiting}
      onExit={onExit}
    />
  )
}

function useSessionGuard(enabled: boolean) {
  return useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled,
    keepAlive: (signal) => requestJson('/api/me', { signal }),
    passAuthKeepAlive: refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })
}

export default function App() {
  const previewChrome = usePreviewChrome()
  const [localPreviewOpen, setLocalPreviewOpen] = useState(false)
  const [initialAppState] = useState(createInitialAppState)
  const [initialRoute] = useState(getInitialRoute)
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(initialAppState.bootstrap)
  const [draft, setDraft] = useState<DraftFormValues | null>(initialAppState.draft)
  const [draftInputSession, setDraftInputSession] = useState<DraftInputSessionState>(() => initialAppState.draftInputSession)
  const [folioWorkspaceDirty, setFolioWorkspaceDirty] = useState(false)
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => initialAppState.signatureLayers)
  const [activeView, setActiveView] = useState<ViewKey>(initialRoute.view)
  const [lastFolioCatalog, setLastFolioCatalog] = useState<(typeof FOLIO_CATALOG_VIEWS)[ViewKey]>(() => FOLIO_CATALOG_VIEWS[initialRoute.view])
  const [visitedSigningPresets, setVisitedSigningPresets] = useState(() => initialRoute.view === 'signingPresets')
  const [preferencesTab, setPreferencesTab] = useState<PreferencesHubTab | undefined>(initialRoute.preferencesTab)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [loading, setLoading] = useState(initialAppState.loading)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [permissionDebugExiting, setPermissionDebugExiting] = useState(false)
  const [previewSwitchBusy, setPreviewSwitchBusy] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const logoutInFlightRef = useRef(false)
  const logoutProgressRef = useRef({
    authenticatedUserId: null as string | null,
    draftExitConfirmed: false,
    passAuthRevoked: false,
    localRevoked: false,
  })
  const { confirm, confirmDialog } = useConfirmDialog()
  const sessionExpired = useSessionGuard(Boolean(bootstrap) && !needsLogin && !loggingOut)
  useLiveBootstrap(bootstrap, setBootstrap, !loading && !loggingOut && !sessionExpired && !needsLogin && !previewSwitchBusy)
  const preloadItems = useMemo(
    () => (bootstrap ? formDeskPreloadItems(createNavigationItems(bootstrap.currentUser), bootstrap.authUserId ?? undefined) : []),
    [bootstrap],
  )
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(bootstrap) && !loading,
    activeKey: activeView,
    items: preloadItems,
  })

  function pushToast(text: string, tone: ToastTone = 'info') {
    dispatchFormDeskToast(text, tone)
  }

  const refreshBootstrapCatalog = useCallback(async (): Promise<BootstrapPayload | null> => {
    clearCachedBootstrap()
    try {
      const payload = await fetchBootstrapWithCache()
      setBootstrap(payload)
      return payload
    } catch {
      // Non-blocking background refresh; live bootstrap polling will also pick up updates.
      return null
    }
  }, [])

  function restoreOrCreateDraftForUser(payload: BootstrapPayload) {
    const storageKey = draftSessionStorageKey(payload.currentUser.id, previewUserId())
    const restored = loadDraftSession(storageKey, payload)
    if (restored) {
      setDraft(restored.draft)
      setDraftInputSession({
        rawInputs: restored.rawInputs,
        vehicleRawInputs: restored.vehicleRawInputs,
        recognitionMode: restored.recognitionMode,
        isMultiLineMode: restored.isMultiLineMode,
      })
      setSignatureLayers(restored.signatureLayers)
      return
    }

    setDraft(createDraftWithBootstrap(payload))
    setDraftInputSession(createEmptyDraftInputSession())
    setSignatureLayers(createEmptySignatureLayers())
  }

  function replaceBootstrapForActiveUser(payload: BootstrapPayload) {
    setBootstrap(payload)
    restoreOrCreateDraftForUser(payload)
  }

  useLayoutEffect(() => {
    if (loading || !initialAppState.bootstrap) return
    let active = true
    void fetchBootstrapStatusWithCache()
      .then(({ payload, notModified }) => {
        if (!active || notModified) return
        setBootstrap((current) => (current && JSON.stringify(current) === JSON.stringify(payload) ? current : payload))
      })
      .catch((error) => {
        if (!active) return
        const status = requestErrorStatus(error)
        if (status === 401 || status === 403) {
          clearCachedBootstrap()
          setBootstrap(null)
          setDraft(null)
          setNeedsLogin(status === 401)
          setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, '尚未开通 FormDesk 访问权限'))
        }
      })
    return () => { active = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!loading) {
      return
    }

    async function loadBootstrap() {
      setLoading(true)
      try {
        const payload = await fetchBootstrapWithCache()
        setBootstrap(payload)
        restoreOrCreateDraftForUser(payload)
        setNeedsLogin(false)
        setAccessDeniedMessage('')
      } catch (error) {
        const status = requestErrorStatus(error)
        setBootstrap(null)
        setDraft(null)
        setNeedsLogin(status === 401)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, '尚未开通 FormDesk 访问权限'))
      } finally {
        setLoading(false)
      }
    }

    void loadBootstrap()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  useEffect(() => {
    function handleHashChange() {
      const parsed = parseViewHash(window.location.hash)
      const normalized = normalizeViewAndTab(parsed)
      if (normalized.preferencesTab) {
        setPreferencesTab(normalized.preferencesTab)
      }
      if (bootstrap && !canOpenFormDeskView(bootstrap.currentUser, normalized.view)) {
        const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
        setActiveView(fallbackView)
        writeActiveViewHash(fallbackView, 'replace')
        return
      }
      if (normalized.redirected) {
        writeActiveViewHash(normalized.view, 'replace')
      }
      setActiveView(normalized.view)
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [bootstrap])

  useEffect(() => {
    if (!bootstrap || canOpenFormDeskView(bootstrap.currentUser, activeView)) {
      return
    }

    const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
    setActiveView(fallbackView)
    writeActiveViewHash(fallbackView, 'replace')
  }, [activeView, bootstrap])

  const draftStorageKey = bootstrap
    ? draftSessionStorageKey(bootstrap.currentUser.id, previewUserId())
    : null

  useEffect(() => {
    if (!draftStorageKey || !draft || isReadOnlyPreviewActive() || Boolean(previewUserId())) {
      return
    }

    saveDraftSession(draftStorageKey, {
      draft,
      signatureLayers,
      ...draftInputSession,
    })
  }, [draft, draftInputSession, draftStorageKey, signatureLayers])

  const effectiveSignatureLayers = useMemo(() => {
    if (!bootstrap || !draft) {
      return signatureLayers
    }

    return applyAutomaticSigningLayers(bootstrap, draft, signatureLayers)
  }, [bootstrap, draft, signatureLayers])

  const resolved = useMemo(() => {
    if (!bootstrap || !draft) {
      return null
    }

    return resolveDocument(bootstrap, draft, effectiveSignatureLayers)
  }, [bootstrap, draft, effectiveSignatureLayers])

  async function confirmFolioCatalogExit(): Promise<boolean> {
    if (!folioWorkspaceDirty) {
      return true
    }

    return confirm({
      title: '放弃未保存修改',
      message: '当前共同资料修改尚未保存。继续操作会丢失这些修改。',
      confirmLabel: '放弃修改',
    })
  }

  async function confirmWorkspaceExit(): Promise<boolean> {
    return confirmFolioCatalogExit()
  }

  async function handleNavigate(view: ViewKey): Promise<boolean> {
    const normalized = normalizeViewAndTab(view)
    if (normalized.preferencesTab) {
      setPreferencesTab(normalized.preferencesTab)
    }
    const targetView = normalized.view
    if (targetView === activeView) {
      return true
    }

    if (!bootstrap || !canOpenFormDeskView(bootstrap.currentUser, targetView)) {
      return false
    }

    if (isFolioCatalogView(activeView) && !(await confirmFolioCatalogExit())) {
      return false
    }

    if (targetView !== 'preferences' && !normalized.preferencesTab) {
      setPreferencesTab(undefined)
    }
    if (typeof window !== 'undefined' && (targetView === 'preferences' || targetView === 'settings')) {
      const params = new URLSearchParams(window.location.search)
      if (params.has('tab')) {
        params.delete('tab')
        const search = params.toString()
        window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
      }
    }
    setActiveView(targetView)
    writeActiveViewHash(targetView)
    return true
  }

  async function handleMobileNavigate(view: ViewKey) {
    if (await handleNavigate(view)) {
      setMobileMenuOpen(false)
    }
  }

  function resetDraftWorkbench() {
    if (!bootstrap) {
      return
    }

    const nextDraft = ensureDraftDispatchSessionId(createNextDraftValues(bootstrap, draft))
    const emptyInputs = createEmptyDraftInputSession()
    const emptyLayers = createEmptySignatureLayers()

    setDraft(nextDraft)
    setDraftInputSession(emptyInputs)
    setSignatureLayers(emptyLayers)
    if (draftStorageKey && !isReadOnlyPreviewActive() && !previewUserId()) {
      saveDraftSession(draftStorageKey, {
        draft: nextDraft,
        signatureLayers: emptyLayers,
        ...emptyInputs,
      })
    }
  }

  async function handleLogout() {
    if (logoutInFlightRef.current) {
      return
    }

    logoutInFlightRef.current = true
    setLoggingOut(true)
    try {
      const authenticatedUserId = (bootstrap?.authenticatedUser ?? bootstrap?.currentUser)?.id ?? null
      if (logoutProgressRef.current.authenticatedUserId !== authenticatedUserId) {
        logoutProgressRef.current = {
          authenticatedUserId,
          draftExitConfirmed: false,
          passAuthRevoked: false,
          localRevoked: false,
        }
        setLogoutError('')
      }

      if (!logoutProgressRef.current.draftExitConfirmed) {
        if (!(await confirmWorkspaceExit())) {
          return
        }
        logoutProgressRef.current.draftExitConfirmed = true
      }

      if (!logoutProgressRef.current.passAuthRevoked) {
        try {
          await revokePassAuthSession()
          logoutProgressRef.current.passAuthRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'PassAuth 会话撤销请求失败')
          logoutProgressRef.current.draftExitConfirmed = false
          setLogoutError(`PassAuth 退出失败：${detail}。FormDesk 工作区仍保留，本地会话尚未撤销，请重试。`)
          return
        }
      }

      if (!logoutProgressRef.current.localRevoked) {
        try {
          await requestJson('/api/auth/logout', { method: 'POST' })
          logoutProgressRef.current.localRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'FormDesk 会话撤销请求失败')
          logoutProgressRef.current.draftExitConfirmed = false
          setLogoutError(`PassAuth 已退出，但 FormDesk 退出失败：${detail}。当前 FormDesk 会话仍可能有效，请重试完成退出。`)
          return
        }
      }

      if (draftStorageKey) {
        clearDraftSession(draftStorageKey)
      }
      clearCachedBootstrap()
      setPreviewUserId('')
      notifySessionRevoked()
      setBootstrap(null)
      setDraft(null)
      setDraftInputSession(createEmptyDraftInputSession())
      setSignatureLayers(createEmptySignatureLayers())
      setAccessDeniedMessage('')
      setNeedsLogin(true)
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }

  async function handlePermissionDebugExit() {
    if (!(await confirmWorkspaceExit())) {
      return
    }

    setPermissionDebugExiting(true)
    try {
      await requestJson('/api/auth/permission-debug', { method: 'DELETE' })
      clearCachedBootstrap()
      removePassAuthDebugQuery()
      const payload = await fetchBootstrapWithCache()
      replaceBootstrapForActiveUser(payload)
      setAccessDeniedMessage('')
      setNeedsLogin(false)
      pushToast('已回到默认账号。', 'success')
    } catch (error) {
      pushToast(requestErrorMessage(error, '退出模拟失败。'), 'error')
    } finally {
      setPermissionDebugExiting(false)
    }
  }

  async function changeUserPreview(id: string) {
    if (!(await confirmWorkspaceExit())) return
    const previousId = previewUserId()
    setPreviewSwitchBusy(true)
    setPreviewUserId(id)
    clearCachedBootstrap()
    try {
      const payload = await fetchBootstrapWithCache()
      replaceBootstrapForActiveUser(payload)
      setAccessDeniedMessage('')
    } catch (error) {
      setPreviewUserId(previousId)
      pushToast(requestErrorMessage(error, '用户预览切换失败，请重试。'), 'error')
    } finally {
      setPreviewSwitchBusy(false)
    }
  }

  useEffect(() => {
    void loadDraftWorkbench()
  }, [])

  if (loading || previewSwitchBusy) {
    const shellSnapshot = !previewSwitchBusy ? readFormDeskShellSessionSnapshot() : null
    if (shellSnapshot) {
      return (
        <AccountThemeProvider toastEventName="formdesk:toast" authUserId={shellSnapshot.authUserId}>
          <AppShell
            collapsed={sidebarCollapsed}
            onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
            brand={APP_BRAND}
            brandHiddenWhenCollapsed
            mainClassName="main-area"
            appSwitchOptions={APP_SWITCH_OPTIONS}
            version={getAppReleaseVersion('formdesk')}
            nav={<nav aria-label="主导航" className="nav-list" />}
            footer={
              <SidebarUserMenu
                userIdentity={{
                  displayName: shellSnapshot.displayName,
                  role: shellSnapshot.isPlatformAdmin ? '系统管理员' : '普通用户',
                }}
              >
                <SidebarUserMenuAction disabled icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" onClick={() => undefined} />
              </SidebarUserMenu>
            }
            mobile={{ menuOpen: false, onToggleMenu: () => undefined, subtitle: viewLabel(activeView), menu: null }}
          >
            <LoadingState variant="page" message="正在准备制单台。" />
          </AppShell>
        </AccountThemeProvider>
      )
    }
    return <FullscreenState loading><LoadingState message="正在准备制单台。" /></FullscreenState>
  }

  if (accessDeniedMessage) {
    if (previewUserId()) return <FullscreenState><ErrorState message={accessDeniedMessage} action={<Button onClick={() => {
      setPreviewUserId(''); clearCachedBootstrap(); setAccessDeniedMessage(''); setLoading(true)
    }}>退出预览</Button>} /></FullscreenState>
    return <AccessDeniedScreen message={accessDeniedMessage} />
  }

  if (needsLogin || !bootstrap || !draft || !resolved) {
    return <PassAuthRedirectScreen />
  }

  const userPreviewControl = previewUserId()
    ? <LegacyUserPreviewNotice currentName={bootstrap.currentUser.name || bootstrap.currentUser.username} onExit={() => changeUserPreview('')} />
    : null
  const previewActor = bootstrap.authenticatedUser ?? bootstrap.currentUser
  const localPreviewAvailable = !previewChrome?.onOpenPreview && !bootstrap.permissionDebug && !previewUserId()
    && !isReadOnlyPreviewActive() && previewActor.modulePermissions?.locked !== true && canManageUserPreferences(previewActor)
  const workspaceTools = <>{userPreviewControl}</>
  const activeFolioCatalog = FOLIO_CATALOG_VIEWS[activeView]
  if (activeFolioCatalog && activeFolioCatalog !== lastFolioCatalog) {
    setLastFolioCatalog(activeFolioCatalog)
  }
  if (activeView === 'signingPresets' && !visitedSigningPresets) {
    setVisitedSigningPresets(true)
  }
  const mountedFolioCatalog = activeFolioCatalog ?? lastFolioCatalog

  return (
    <AccountThemeProvider toastEventName="formdesk:toast" authUserId={bootstrap.authUserId ?? null} preview={Boolean(previewUserId())}><TableViewSyncProvider toastEventName="formdesk:toast" authUserId={bootstrap.authUserId ?? null} preview={Boolean(previewUserId())} userLabel={bootstrap.currentUser.name || bootstrap.currentUser.username}><MasterDataPreferencesProvider key={`${bootstrap.currentUser.id}:${previewUserId()}`} canManage={canManageUserPreferences(bootstrap.currentUser) && !previewUserId() && !bootstrap.permissionDebug}>
    <FeishuSettingsProvider key={(bootstrap.authenticatedUser ?? bootstrap.currentUser).id} disabled={sessionExpired}><AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
      brand={APP_BRAND}
      brandHiddenWhenCollapsed
      mainClassName="main-area"
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('formdesk')}
      nav={<FormDeskSidebarNav activeView={activeView} user={bootstrap.currentUser} onNavigate={handleNavigate} getPreloadProps={getPreloadProps} />}
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={(() => {
                const currentUser = bootstrap.authenticatedUser ?? bootstrap.currentUser
                const platformAdmin = currentUser.modulePermissions?.locked === true
                const effectiveRole = platformAdmin ? '系统管理员' : userRoleLabel(currentUser)
                const roleRemark = displayRemark(currentUser.roleLabel, [platformAdmin ? 'admin' : currentUser.role, effectiveRole, ...(platformAdmin ? ['平台管理员', '管理员'] : [])])

                return { displayName: currentUser.name, role: effectiveRole, note: roleRemark }
              })()}>
          {localPreviewAvailable ? <SidebarUserMenuAction label="只读模拟用户" icon={<Eye aria-hidden="true" size={16} />} onClick={() => setLocalPreviewOpen(true)} /> : null}
          <SidebarUserMenuAction
            disabled={loggingOut}
            icon={<LogOut aria-hidden="true" size={16} />}
            label="退出登录"
            onClick={() => void handleLogout()}
          />
        </SidebarUserMenu>
      }
      mobile={{ productActions: <FeishuSettingsMobileAction />,
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((current) => !current),
        subtitle: viewLabel(activeView),
        menu: (
          <>{localPreviewAvailable ? <MobileMenuAction label="只读模拟用户" icon={<Eye aria-hidden="true" size={16} />} onClick={() => { setMobileMenuOpen(false); setLocalPreviewOpen(true) }} /> : null}<FormDeskMobileMenu
            activeView={activeView}
            logoutDisabled={loggingOut}
            user={bootstrap.currentUser}
            onLogout={() => void handleLogout()}
            onNavigate={handleMobileNavigate}
          /></>
        ),
      }}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button disabled={loggingOut} onClick={() => void handleLogout()}>重试退出</Button>}
            />
          ) : null}
          {confirmDialog}
          <LocalUserPreviewDialog open={localPreviewAvailable && localPreviewOpen} onClose={() => setLocalPreviewOpen(false)} onChange={changeUserPreview} />
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.formdesk}`}
          />
        </>
      }
    >
      <>
        {bootstrap.permissionDebug ? (
          <PermissionDebugFloatingNotice
            isExiting={permissionDebugExiting}
            onExit={() => void handlePermissionDebugExit()}
            permissionDebug={bootstrap.permissionDebug}
          />
        ) : null}
        <ContentRefreshTransition
          preserveScroll={false}
          transitionIndex={Math.max(0, createNavigationItems(bootstrap.currentUser).findIndex((item) => item.id === activeView))}
          transitionKey={activeView}
        >
          {activeView === 'draft' ? (
            <Suspense fallback={<LoadingState variant="page" message="正在加载制单台…" />}>
              <FormDeskMultiDraftWorkspace
                bootstrap={bootstrap}
                notices={workspaceTools}
                primaryDraft={draft}
                primaryInputSession={draftInputSession}
                primaryResolved={resolved}
                primarySignatureLayers={effectiveSignatureLayers}
                draftStorageKey={draftStorageKey}
                onPrimaryDraftChange={setDraft}
                onPrimaryInputSessionChange={setDraftInputSession}
                onBootstrapChange={setBootstrap}
                onRefreshBootstrap={refreshBootstrapCatalog}
                onPrimaryDraftReset={resetDraftWorkbench}
                onPrimarySignatureLayersChange={setSignatureLayers}
                onToast={pushToast}
              />
            </Suspense>
          ) : null}
          {mountedFolioCatalog ? (
            <div hidden={!activeFolioCatalog} style={activeFolioCatalog ? undefined : { display: 'none' }}>
              <Suspense fallback={<LoadingState variant="page" message="正在加载共同资料…" />}>
                <FolioCatalogWorkspace
                  catalogKey={mountedFolioCatalog.catalogKey}
                  presetFilter={mountedFolioCatalog.presetFilter}
                  title={mountedFolioCatalog.title}
                  headerActions={workspaceTools}
                  toastEventName="formdesk:toast"
                  onDirtyChange={setFolioWorkspaceDirty}
                  onRecordMutated={() => void refreshBootstrapCatalog()}
                  renderContractModal={
                    mountedFolioCatalog.catalogKey === 'contracts'
                      ? (modalProps) => (
                          <Suspense fallback={null}>
                            <ContractEditorModal
                              apiBasePath={TRADA_API_BASE_PATHS.folio}
                              sessionExpiredEventName={FOLIO_SESSION_EXPIRED_EVENT}
                              {...modalProps}
                            />
                          </Suspense>
                        )
                      : undefined
                  }
                />
              </Suspense>
            </div>
          ) : null}
          {visitedSigningPresets ? (
            <div hidden={activeView !== 'signingPresets'} style={activeView === 'signingPresets' ? undefined : { display: 'none' }}>
              <Suspense fallback={<LoadingState variant="page" message="正在加载印章与签名…" />}>
                <FolioSigningAssetsWorkspace
                  title="印章与签名"
                  sourceApp="formdesk"
                  headerActions={workspaceTools}
                  toastEventName="formdesk:toast"
                  onAssetMutated={() => void refreshBootstrapCatalog()}
                />
              </Suspense>
            </div>
          ) : null}
          {activeView === 'preferences' ? (
            <Suspense fallback={<LoadingState variant="page" message="正在加载偏好设置…" />}>
              <PreferencesHubWorkspace
                bootstrap={bootstrap}
                initialTab={preferencesTab}
                onBootstrapChange={replaceBootstrapForActiveUser}
                onToast={pushToast}
              />
            </Suspense>
          ) : null}
          {activeView === 'settings' && canAccessFormDeskSettings(bootstrap.currentUser) ? (
            <Suspense fallback={<LoadingState variant="page" message="正在加载 FormDesk 设置…" />}>
              <FormDeskSettingsWorkspace
                bootstrap={bootstrap}
                onBootstrapChange={replaceBootstrapForActiveUser}
                onToast={pushToast}
              />
            </Suspense>
          ) : null}
        </ContentRefreshTransition>
        {userPreviewControl && activeView !== 'draft' && activeView !== 'signingPresets' && !isFolioCatalogView(activeView) ? (
          <div className="draft-delivery-dock draft-delivery-dock--workspace" role="group" aria-label="资料变更通知">
            <div className="draft-delivery-dock__left">
              <span className="draft-delivery-dock__status">当前处于用户视角只读模拟，页面修改不会写入数据</span>
            </div>
            <div className="draft-delivery-dock__right">{userPreviewControl}</div>
          </div>
        ) : null}
      </>
    </AppShell></FeishuSettingsProvider>
    </MasterDataPreferencesProvider></TableViewSyncProvider></AccountThemeProvider>
  )
}

function isFormDeskDraftDirty(draft: DraftFormValues | null, inputSession: DraftInputSessionState): boolean {
  if (!draft) return false
  if (inputSession.rawInputs.some((t) => t.trim().length > 0)) return true
  if (inputSession.vehicleRawInputs.some((t) => t.trim().length > 0)) return true
  return draft.lineItems.some(
    (item) =>
      Boolean(item.productId || item.pickupQuantity || item.deliveryQuantity || item.pickupTonnage || item.deliveryTonnage || item.vehicleNumber || item.receiverName),
  )
}

function FormDeskMultiDraftWorkspace({
  bootstrap,
  notices,
  primaryDraft,
  primaryInputSession,
  primaryResolved,
  primarySignatureLayers,
  draftStorageKey,
  onPrimaryDraftChange,
  onPrimaryInputSessionChange,
  onBootstrapChange,
  onRefreshBootstrap,
  onPrimaryDraftReset,
  onPrimarySignatureLayersChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  notices: React.ReactNode
  primaryDraft: DraftFormValues
  primaryInputSession: DraftInputSessionState
  primaryResolved: ReturnType<typeof resolveDocument>
  primarySignatureLayers: SignatureLayerState
  draftStorageKey: string | null
  onPrimaryDraftChange: React.Dispatch<React.SetStateAction<DraftFormValues | null>>
  onPrimaryInputSessionChange: React.Dispatch<React.SetStateAction<DraftInputSessionState>>
  onBootstrapChange: React.Dispatch<React.SetStateAction<BootstrapPayload | null>>
  onRefreshBootstrap: () => Promise<BootstrapPayload | null>
  onPrimaryDraftReset: () => void
  onPrimarySignatureLayersChange: React.Dispatch<React.SetStateAction<SignatureLayerState>>
  onToast: (message: string, tone?: ToastTone) => void
}) {
  type ExtraDraftTab = {
    id: string
    label: string
    draft: DraftFormValues
    inputSession: DraftInputSessionState
    signatureLayers: SignatureLayerState
  }
  const [extraTabs, setExtraTabs] = useState<ExtraDraftTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string>('primary')
  const seqRef = useRef(1)

  const handleAddTab = () => {
    seqRef.current += 1
    const id = `draft-${seqRef.current}`
    const freshDraft = ensureDraftDispatchSessionId(createDraftWithBootstrap(bootstrap))
    setExtraTabs((prev) => [
      ...prev,
      {
        id,
        label: `制单草稿 #${seqRef.current}`,
        draft: freshDraft,
        inputSession: createEmptyDraftInputSession(),
        signatureLayers: applyAutomaticSigningLayers(bootstrap, freshDraft, createEmptySignatureLayers()),
      },
    ])
    setActiveTabId(id)
  }

  const handleCloseTab = (tabId: string) => {
    const idx = extraTabs.findIndex((t) => t.id === tabId)
    const remaining = extraTabs.filter((t) => t.id !== tabId)
    setExtraTabs(remaining)
    if (activeTabId === tabId) {
      if (remaining.length > 0) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
        setActiveTabId(fallback.id)
      } else {
        setActiveTabId('primary')
      }
    }
  }

  const tabs: WorkspaceTab<string>[] = [
    {
      value: 'primary',
      label: '制单工作台',
      pinned: true,
      dirty: isFormDeskDraftDirty(primaryDraft, primaryInputSession),
    },
    ...extraTabs.map<WorkspaceTab<string>>((tab) => ({
      value: tab.id,
      label: tab.label,
      closable: true,
      dirty: isFormDeskDraftDirty(tab.draft, tab.inputSession),
    })),
  ]

  return (
    <>
      <DocumentTabsBar
        label="制单草稿"
        options={tabs}
        value={activeTabId}
        onChange={setActiveTabId}
        onCloseTab={handleCloseTab}
        onAddTab={handleAddTab}
        addTabLabel="新建制单草稿"
      />
      <div hidden={activeTabId !== 'primary'} style={activeTabId === 'primary' ? undefined : { display: 'none' }}>
        <DraftWorkbench
          key={draftStorageKey ?? 'draft'}
          notices={notices}
          bootstrap={bootstrap}
          draft={primaryDraft}
          draftInputSession={primaryInputSession}
          resolved={primaryResolved}
          signatureLayers={primarySignatureLayers}
          onDraftChange={onPrimaryDraftChange}
          onDraftInputSessionChange={onPrimaryInputSessionChange}
          onBootstrapChange={onBootstrapChange}
          onRefreshBootstrap={onRefreshBootstrap}
          onDraftReset={onPrimaryDraftReset}
          onSignatureLayersChange={onPrimarySignatureLayersChange}
          onToast={onToast}
        />
      </div>
      {extraTabs.map((tab) => {
        const isCurrent = activeTabId === tab.id
        const tabResolved = resolveDocument(bootstrap, tab.draft)
        const tabLayers = applyAutomaticSigningLayers(bootstrap, tab.draft, tab.signatureLayers)
        return (
          <div key={tab.id} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
            <DraftWorkbench
              notices={notices}
              bootstrap={bootstrap}
              draft={tab.draft}
              draftInputSession={tab.inputSession}
              resolved={tabResolved}
              signatureLayers={tabLayers}
              onDraftChange={(nextDraft) =>
                setExtraTabs((prev) =>
                  prev.map((entry) => (entry.id === tab.id ? { ...entry, draft: nextDraft } : entry)),
                )
              }
              onDraftInputSessionChange={(nextSession) =>
                setExtraTabs((prev) =>
                  prev.map((entry) => (entry.id === tab.id ? { ...entry, inputSession: nextSession } : entry)),
                )
              }
              onBootstrapChange={onBootstrapChange}
              onRefreshBootstrap={onRefreshBootstrap}
              onDraftReset={() => {
                const fresh = ensureDraftDispatchSessionId(createNextDraftValues(bootstrap, tab.draft))
                setExtraTabs((prev) =>
                  prev.map((entry) =>
                    entry.id === tab.id
                      ? {
                          ...entry,
                          draft: fresh,
                          inputSession: createEmptyDraftInputSession(),
                          signatureLayers: createEmptySignatureLayers(),
                        }
                      : entry,
                  ),
                )
              }}
              onSignatureLayersChange={(nextLayers) =>
                setExtraTabs((prev) =>
                  prev.map((entry) => (entry.id === tab.id ? { ...entry, signatureLayers: nextLayers } : entry)),
                )
              }
              onToast={onToast}
            />
          </div>
        )
      })}
    </>
  )
}
