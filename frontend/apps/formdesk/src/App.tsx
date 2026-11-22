import { PersonalPreferences } from './components/PersonalPreferences'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { MobileMenuSection, SidebarUserMenu, SidebarUserMenuAction, MobileMenuAction, usePreviewChrome } from '@trada/ui/shell'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { displayRemark } from "@trada/ui/displayRemark"
import { useEffect, useMemo, useRef, useState } from "react"
import { BookUser, Building2, Eye, FileText, LogOut, Package, ScrollText, Settings, SlidersHorizontal, Signature, UserRound, Warehouse } from "lucide-react"
import { appSwitchOptionsFor } from "@trada/ui/appSwitch"
import { getAppReleaseVersion } from "@trada/shared/releaseVersions"
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology"
import { ContentRefreshTransition } from "@trada/ui/motion"
import { FloatingToolbar } from "@trada/ui/floating"
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from "@trada/ui/deletionNotices"
import { Button } from "@trada/ui/controls"
import { useConfirmDialog } from "@trada/ui/surfaces"
import { ErrorState, FullscreenState, LoadingState } from "@trada/ui/states"
import { AppShell, MobileMenuLogoutAction, PermissionDebugFloatingNotice as PermissionDebugNotice } from "@trada/ui/shell"
import { AccessDeniedScreen as SharedAccessDeniedScreen, PassAuthRedirectScreen as SharedPassAuthRedirectScreen, SessionExpiredDialog } from "@trada/ui/authScreens"
import { notifySessionRevoked, useIdleSessionGuard } from "@trada/ui/sessionGuard"
import type { ToastTone } from "@trada/ui/toast"
import { createBlankDraftValues, createNextDraftValues } from "../shared/draftModel"
import { resolveDocument } from "../shared/documentResolver"
import { applyAutomaticSigningLayers, createEmptySignatureLayers } from "../shared/signingLayers"
import { clearCachedBootstrap, clearLegacyBridgeBootstrapHandoff, fetchBootstrapWithCache, requestErrorMessage, requestErrorStatus, requestJson, refreshPassAuthSession, revokePassAuthSession, SESSION_EXPIRED_EVENT } from "./api/client"
import { dispatchFormDeskToast } from "./components/toastEvents"
import { AccountsWorkspace } from "./features/accounts/AccountsWorkspace"
import { AppSettingsWorkspace } from "./features/settings/AppSettingsWorkspace"
import type { BootstrapPayload, DraftFormValues, SignatureLayerState, UserRecord } from "../shared/types"
import { type ViewKey, type FormDeskPagePermissionKey, settingsPanelLabels, type SettingsPanel, canAccessFormDeskPermission, canAccessFormDeskView } from "./workspaceModel"
import { MasterDataPreferencesProvider } from "./components/MasterDataPreferencesProvider"
import { LegacyUserPreviewNotice } from "./components/LegacyUserPreviewNotice"
import { LocalUserPreviewDialog } from "./components/LocalUserPreviewDialog"
import { previewUserId, setPreviewUserId } from "./api/userPreview"
import { DraftWorkbench } from "./features/draft/DraftWorkbench"
import { SettingsWorkspace } from "./features/settings/SettingsWorkspace"
import { useLiveBootstrap } from './useLiveBootstrap'

type NavItem = { id: ViewKey; label: string; icon: typeof FileText; permissionKey: FormDeskPagePermissionKey }

type LocationHashMode = 'push' | 'replace'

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

const APP_NAME = 'FormDesk'

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('formdesk')

function userRoleLabel(user: UserRecord): string {
  if (user.role === 'admin') return '管理员'
  return '普通用户'
}

function canManageUserPreferences(user: UserRecord): boolean {
  return user.modulePermissions ? canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage') : user.role === 'admin'
}

function parseViewHash(hash: string): ViewKey | null {
  const value = decodeURIComponent(hash.replace(/^#/, '')).trim()

  return viewKeys.includes(value as ViewKey) ? (value as ViewKey) : null
}

function getInitialActiveView(): ViewKey {
  if (typeof window === 'undefined') {
    return 'draft'
  }

  return parseViewHash(window.location.hash) ?? 'draft'
}

function writeActiveViewHash(view: ViewKey, mode: LocationHashMode = 'push') {
  if (typeof window === 'undefined') {
    return
  }

  const nextHash = `#${encodeURIComponent(view)}`

  if (window.location.hash === nextHash) {
    return
  }

  if (mode === 'replace') {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`)
    return
  }

  window.location.hash = nextHash
}

function createDraftWithBootstrap(bootstrap: BootstrapPayload): DraftFormValues {
  return createBlankDraftValues(bootstrap)
}

function serializeDraftState(draft: DraftFormValues | null): string {
  return draft ? JSON.stringify(draft) : ''
}

type InitialAppState = {
  bootstrap: BootstrapPayload | null
  cleanDraftSnapshot: string
  draft: DraftFormValues | null
  loading: boolean
}

function createInitialAppState(): InitialAppState {
  clearLegacyBridgeBootstrapHandoff()

  return {
    bootstrap: null,
    cleanDraftSnapshot: '',
    draft: null,
    loading: true,
  }
}

function hasManualSignatureLayers(layers: SignatureLayerState): boolean {
  return layers.pickup.length > 0 || layers.delivery.length > 0
}

const settingsNavItems: NavItem[] = [
  { id: 'customers', label: settingsPanelLabels.customers, icon: BookUser, permissionKey: 'formdesk.page.customers' },
  { id: 'serviceCompanies', label: settingsPanelLabels.serviceCompanies, icon: Building2, permissionKey: 'formdesk.page.serviceCompanies' },
  { id: 'upstreamCompanies', label: settingsPanelLabels.upstreamCompanies, icon: BookUser, permissionKey: 'formdesk.page.upstreamCompanies' },
  { id: 'products', label: settingsPanelLabels.products, icon: Package, permissionKey: 'formdesk.page.products' },
  { id: 'contracts', label: settingsPanelLabels.contracts, icon: ScrollText, permissionKey: 'formdesk.page.contracts' },
  { id: 'warehouses', label: settingsPanelLabels.warehouses, icon: Warehouse, permissionKey: 'formdesk.page.warehouses' },
  { id: 'signingPresets', label: settingsPanelLabels.signingPresets, icon: Signature, permissionKey: 'formdesk.page.signingPresets' },
]

function isSettingsPanel(view: ViewKey): view is SettingsPanel {
  return view !== 'draft' && view !== 'settings' && view !== 'accounts' && view !== 'preferences'
}

function firstAccessibleFormDeskView(user: UserRecord): ViewKey {
  return createNavigationItems(user)[0]?.id ?? 'draft'
}

function createNavigationItems(user: UserRecord): NavItem[] {
  const items: NavItem[] = [
    { id: 'draft', label: '制单台', icon: FileText, permissionKey: 'formdesk.page.draft' },
    ...settingsNavItems,
    { id: 'settings', label: '设置', icon: Settings, permissionKey: 'formdesk.page.settings' },
    { id: 'preferences', label: '个人偏好', icon: SlidersHorizontal, permissionKey: 'formdesk.page.accounts' },
    { id: 'accounts', label: '账号', icon: UserRound, permissionKey: 'formdesk.page.accounts' },
  ]

  const visible = items.filter((item) => canAccessFormDeskPermission(user, item.permissionKey))
  const counterparty = visible.find((item) => item.id === 'customers' || item.id === 'upstreamCompanies')
  return visible.filter((item) => !isCounterpartyView(item.id) || item === counterparty)
    .map((item) => item === counterparty ? { ...item, label: '往来主体', icon: BookUser } : item)
}

function isCounterpartyView(view: ViewKey): boolean {
  return view === 'customers' || view === 'upstreamCompanies'
}

function isNavigationActive(view: ViewKey, target: ViewKey): boolean {
  return view === target || (isCounterpartyView(view) && isCounterpartyView(target))
}

function viewLabel(view: ViewKey): string {
  if (isCounterpartyView(view)) return '往来主体'
  if (view === 'draft') return '制单台'
  if (view === 'settings') return '设置'
  if (view === 'preferences') return '个人偏好'
  if (view === 'accounts') return '账号'
  return settingsPanelLabels[view]
}

function PassAuthRedirectScreen() {
  return <SharedPassAuthRedirectScreen eyebrow={`${APP_NAME} 1.0`} module="formdesk" />
}

function AccessDeniedScreen({ message }: { message: string }) {
  return <SharedAccessDeniedScreen eyebrow={`${APP_NAME} 1.0`} heading="暂无 FormDesk 访问权限" message={message} />
}

function FormDeskSidebarNav({
  activeView,
  user,
  onNavigate,
}: {
  activeView: ViewKey
  user: UserRecord
  onNavigate: (view: ViewKey) => Promise<boolean>
}) {
  const navItems = createNavigationItems(user)
  const mainNavItems = navItems.filter((item) => item.id !== 'accounts')
  const accountItem = navItems.find((item) => item.id === 'accounts')
  const renderItem = (item: NavItem) => {
    const Icon = item.icon

    return (
      <button
        key={item.id}
        aria-current={isNavigationActive(activeView, item.id) ? 'page' : undefined}
        className={isNavigationActive(activeView, item.id) ? 'nav-item nav-item--active' : 'nav-item'}
        onClick={() => void onNavigate(isNavigationActive(activeView, item.id) ? activeView : item.id)}
        type="button"
      >
        <Icon aria-hidden="true" size={16} />
        <span className="nav-item__label">{item.label}</span>
      </button>
    )
  }

  return (
    <>
      <nav aria-label="主导航" className="nav-list sidebar-main-nav">
        {mainNavItems[0] ? renderItem(mainNavItems[0]) : null}
        {mainNavItems.length > 1 ? <div aria-hidden="true" className="nav-separator" /> : null}
        {mainNavItems.slice(1).map(renderItem)}
      </nav>
      {accountItem ? (
        <nav aria-label="账号导航" className="nav-list sidebar-account-nav">
          {renderItem(accountItem)}
        </nav>
      ) : null}
    </>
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
  const accountViews = new Set<ViewKey>(['settings', 'preferences', 'accounts'])
  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const active = isNavigationActive(activeView, item.id)
    return (
      <button key={item.id} aria-current={active ? 'page' : undefined}
        className={active ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
        onClick={() => void onNavigate(active ? activeView : item.id)} type="button">
        <Icon aria-hidden="true" size={16} />
        <span>{item.label}</span>
      </button>
    )
  }
  const accountItems = navItems.filter(item => accountViews.has(item.id))

  return (
    <>
      {navItems.filter(item => !accountViews.has(item.id)).map(renderItem)}
      {accountItems.length ? <MobileMenuSection label="设置与账号">{accountItems.map(renderItem)}</MobileMenuSection> : null}
      <MobileMenuSection label="切换软件">{APP_SWITCH_OPTIONS.map((option) => (
        <a
          aria-current={option.current ? 'page' : undefined}
          aria-label={`${option.label} ${option.description}`}
          className="mobile-menu__item"
          href={option.href}
          key={option.label}
          onClick={option.current ? (event) => event.preventDefault() : undefined}
        >
          <span>{option.label}</span>
          <strong>{option.description}</strong>
        </a>
      ))}</MobileMenuSection>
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

/**
 * 会话守卫：
 * - 用户在页面上有真实操作（点击、键盘、滚动、触摸）时，定期向服务端发心跳，
 *   让共享登录会话按"最近操作时间"滑动续期；无操作则不续期，服务端按空闲超时自动过期。
 * - 任何请求返回 401（notifySessionExpired 派发 SESSION_EXPIRED_EVENT）即标记会话过期。
 */
function useSessionGuard(enabled: boolean) {
  return useIdleSessionGuard({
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
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(initialAppState.bootstrap)
  const [draft, setDraft] = useState<DraftFormValues | null>(initialAppState.draft)
  const [cleanDraftSnapshot, setCleanDraftSnapshot] = useState(initialAppState.cleanDraftSnapshot)
  const [rawInputDirty, setRawInputDirty] = useState(false)
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [activeView, setActiveView] = useState<ViewKey>(() => getInitialActiveView())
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
  const deletionNoticeAdapter = useMemo<DeletionNoticeAdapter>(() => ({
    load: (signal) => requestJson('/trada/folio/api/deletion-notices?app=formdesk', { signal }),
    markRead: (id) => requestJson(`/trada/folio/api/deletion-notices/${encodeURIComponent(id)}/read?app=formdesk`, { method: 'POST', body: JSON.stringify({}) }),
    restore: (id, version) => requestJson(`/trada/folio/api/deletions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ version }) }),
    bindRestore: (id, version, externalId) => requestJson(`/trada/folio/api/deletions/${encodeURIComponent(id)}/restore-binding`, { method: 'POST', body: JSON.stringify({ version, externalId, confirmed: true }) }),
  }), [])

  function pushToast(text: string, tone: ToastTone = 'info') {
    dispatchFormDeskToast(text, tone)
  }

  function replaceBootstrapForActiveUser(payload: BootstrapPayload) {
    const nextDraft = createDraftWithBootstrap(payload)

    setBootstrap(payload)
    setDraft(nextDraft)
    setCleanDraftSnapshot(serializeDraftState(nextDraft))
    setRawInputDirty(false)
    setSignatureLayers(createEmptySignatureLayers())
  }

  useEffect(() => {
    if (!loading) {
      return
    }

    async function loadBootstrap() {
      setLoading(true)
      try {
        const payload = await fetchBootstrapWithCache()
        setBootstrap(payload)
        setDraft((current) => {
          if (current) {
            return current
          }

          const nextDraft = createDraftWithBootstrap(payload)
          setCleanDraftSnapshot(serializeDraftState(nextDraft))
          return nextDraft
        })
        setNeedsLogin(false)
        setAccessDeniedMessage('')
      } catch (error) {
        const status = requestErrorStatus(error)
        setBootstrap(null)
        setDraft(null)
        setNeedsLogin(status === 401)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, '暂无 FormDesk 访问权限'))
      } finally {
        setLoading(false)
      }
    }

      void loadBootstrap()
  }, [loading])

  useEffect(() => {
    function handleHashChange() {
      const requestedView = parseViewHash(window.location.hash) ?? 'draft'
      if (bootstrap && !canAccessFormDeskView(bootstrap.currentUser, requestedView)) {
        const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
        setActiveView(fallbackView)
        writeActiveViewHash(fallbackView, 'replace')
        return
      }
      setActiveView(requestedView)
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [bootstrap])

  useEffect(() => {
    if (!bootstrap || canAccessFormDeskView(bootstrap.currentUser, activeView)) {
      return
    }

    const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
    setActiveView(fallbackView)
    writeActiveViewHash(fallbackView, 'replace')
  }, [activeView, bootstrap])

  const hasUnsavedDraftWork =
    Boolean(draft && cleanDraftSnapshot && serializeDraftState(draft) !== cleanDraftSnapshot) ||
    rawInputDirty ||
    hasManualSignatureLayers(signatureLayers)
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

  useEffect(() => {
    if (!hasUnsavedDraftWork) {
      return undefined
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = '你确认要离开吗？'
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasUnsavedDraftWork])

  async function confirmDraftExit(): Promise<boolean> {
    if (!hasUnsavedDraftWork) {
      return true
    }

    return confirm({
      title: '放弃未保存的制单内容？',
      message: '当前制单内容尚未保存。继续操作会丢失这些修改。',
      confirmLabel: '放弃并继续',
    })
  }

  async function handleNavigate(view: ViewKey): Promise<boolean> {
    if (view === activeView) {
      return true
    }

    if (!bootstrap || !canAccessFormDeskView(bootstrap.currentUser, view)) {
      return false
    }

    if (activeView === 'draft' && !(await confirmDraftExit())) {
      return false
    }

    setActiveView(view)
    writeActiveViewHash(view)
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

    const nextDraft = createNextDraftValues(bootstrap, draft)

    setDraft(nextDraft)
    setCleanDraftSnapshot(serializeDraftState(nextDraft))
    setRawInputDirty(false)
    setSignatureLayers(createEmptySignatureLayers())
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
        if (!(await confirmDraftExit())) {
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

      clearCachedBootstrap()
      setPreviewUserId('')
      notifySessionRevoked()
      setBootstrap(null)
      setDraft(null)
      setCleanDraftSnapshot('')
      setRawInputDirty(false)
      setSignatureLayers(createEmptySignatureLayers())
      setAccessDeniedMessage('')
      setNeedsLogin(true)
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }

  async function handlePermissionDebugExit() {
    if (!(await confirmDraftExit())) {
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
    if (!(await confirmDraftExit())) return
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

  if (loading || previewSwitchBusy) {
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
  const workspaceTools = <>{userPreviewControl}{!previewUserId() && !isReadOnlyPreviewActive() ? <DeletionNoticeCenter identityKey={bootstrap.currentUser.id} adapter={deletionNoticeAdapter} /> : null}</>

  return (
    <AccountThemeProvider toastEventName="formdesk:toast" authUserId={bootstrap.authUserId ?? null} preview={Boolean(previewUserId())}><MasterDataPreferencesProvider key={`${bootstrap.currentUser.id}:${previewUserId()}`} canManage={canManageUserPreferences(bootstrap.currentUser) && !previewUserId() && !bootstrap.permissionDebug}>
    <FeishuSettingsProvider key={(bootstrap.authenticatedUser ?? bootstrap.currentUser).id} disabled={sessionExpired}><AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
      brand={{ title: APP_NAME, subtitle: '制单' }}
      brandHiddenWhenCollapsed
      collapseLabel="折叠菜单"
      expandLabel="展开菜单"
      mainClassName="main-area"
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('formdesk')}
      nav={<FormDeskSidebarNav activeView={activeView} user={bootstrap.currentUser} onNavigate={handleNavigate} />}
      footer={
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={(() => {
                const currentUser = bootstrap.authenticatedUser ?? bootstrap.currentUser
                const platformAdmin = currentUser.modulePermissions?.locked === true
                const effectiveRole = platformAdmin ? '管理员' : userRoleLabel(currentUser)
                const roleRemark = displayRemark(currentUser.roleLabel, [platformAdmin ? 'admin' : currentUser.role, effectiveRole, ...(platformAdmin ? ['平台管理员'] : [])])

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
        {activeView !== 'draft' && !isSettingsPanel(activeView) ? <FloatingToolbar bare label="资料变更通知">{workspaceTools}</FloatingToolbar> : null}
        <ContentRefreshTransition preserveScroll={false} transitionKey={activeView}>
          {activeView === 'draft' ? (
            <DraftWorkbench
              notices={workspaceTools}
              bootstrap={bootstrap}
              draft={draft}
              resolved={resolved}
              signatureLayers={effectiveSignatureLayers}
              onDraftChange={setDraft}
              onBootstrapChange={setBootstrap}
              onDraftReset={resetDraftWorkbench}
              onRawInputDirtyChange={setRawInputDirty}
              onSignatureLayersChange={setSignatureLayers}
              onToast={pushToast}
            />
          ) : null}
          {isSettingsPanel(activeView) ? (
            <SettingsWorkspace
              actions={workspaceTools}
              activePanel={activeView}
              onNavigate={handleNavigate}
              bootstrap={bootstrap}
              onBootstrapChange={setBootstrap}
              onToast={pushToast}
            />
          ) : null}
          {activeView === 'settings' ? (
            <AppSettingsWorkspace
              bootstrap={bootstrap}
              onToast={pushToast}
            />
          ) : null}
          {activeView === 'preferences' ? <PersonalPreferences key={bootstrap.currentUser.id} bootstrap={bootstrap} onBootstrapChange={replaceBootstrapForActiveUser} /> : null}
          {activeView === 'accounts' ? (
            <AccountsWorkspace
              bootstrap={bootstrap}
              onBootstrapChange={replaceBootstrapForActiveUser}
              onToast={pushToast}
            />
          ) : null}
        </ContentRefreshTransition>
      </>
    </AppShell></FeishuSettingsProvider>
    </MasterDataPreferencesProvider></AccountThemeProvider>
  )
}
