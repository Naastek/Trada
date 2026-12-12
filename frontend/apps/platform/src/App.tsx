import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { TableViewSyncProvider } from '../../../integrations/tableViewPreference'
import { displayRemark } from '@trada/ui/displayRemark'
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import {
  Activity,
  BookOpen,
  Briefcase,
  FileSignature,
  Home,
  LayoutGrid,
  Link2,
  LogOut,
  Network,
  PackageSearch,
  ReceiptText,
  TrendingUp,
  Truck,
  Users,
  Workflow,
} from 'lucide-react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import {
  TRADA_DEPLOY_BASE_PATHS,
  TRADA_LOGIN_PATH,
  TRADA_PUBLIC_ROOT_WITH_SLASH,
  tradaLoginRedirectPath,
} from '@trada/shared/runtimeTopology'
import { TRADA_APP_SWITCH_OPTIONS, appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Page, Panel } from '@trada/ui/surfaces'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import {
  AppShell,
  MobileMenuLogoutAction,
  MobileMenuSection,
  SidebarNavGroup,
  SidebarUserMenu,
  SidebarUserMenuAction,
  useOnlinePresence,
  usePreviewChrome,
} from '@trada/ui/shell'
import { ErrorState, FullscreenState, LoadingState, StatusBadge } from '@trada/ui/states'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { type ManualDefaultTabKey } from '@trada/ui/visualManual'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { clearAllSwrCaches } from '@trada/ui/sessionDataCache'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'

import { syncBrowserIdentity } from './browserIdentity'
import { requestErrorMessage, getCurrentAccount, logout, SESSION_EXPIRED_EVENT, type ChangeOwnPasswordResponse, type CurrentAccount } from './api'
import {
  platformCurrentAccountCache,
  prefetchAuditDiagnosticsData,
  prefetchMemberDirectoryData,
  prefetchOrgReportingData,
  prefetchRoleTemplatesData,
  prefetchSoftwareAccessData,
} from './dataCache'
import { TrustedDevicesPanel } from './components/TrustedDevicesPanel'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { PASSAUTH_DETAIL_NAVIGATION_EVENT } from './routes/IdManager'
import { pushPassAuthViewHistory } from './routes/passAuthHistory'
import { Login } from './routes/Login'
import { type DrawerTab } from './routes/MemberPermissionDrawer'
import {
  ALL_SANDBOX_MODULES,
  WORKFLOW_DATAFLOW_DISPLAY_NAME,
  WORKFLOW_DATAFLOW_ENGLISH_NAME,
  isNodeInWorkflow,
  isWorkflowDataflowSearch,
  legacyTopicToNodeId,
  normalizeFlowNodeId,
  normalizeSandboxSourceApp,
  normalizeWorkflowId,
  normalizeWorkflowRoleLens,
  resolveSandboxReturnTarget,
} from '../../../integrations/tradeLineage/sandboxLinks'
import {
  WORKFLOW_DEFINITIONS,
  WORKFLOW_NAV_GROUPS,
} from '../../../integrations/tradeLineage/workflowCatalog'
import type {
  FlowNodeId,
  SandboxModuleKey,
  SandboxSourceApp,
  WorkflowId,
  WorkflowRoleLens,
} from '../../../integrations/tradeLineage/types'
import {
  canonicalOverviewPath,
  isLegacyOverviewNextPath,
  isTradaRootNextPath,
  resolvePostLoginDestination,
  safeNextPath,
} from './routes/loginNextPath'

const loadMemberDirectory = () => import('./routes/MemberDirectory').then((m) => ({ default: m.MemberDirectory }))
const loadRoleTemplatesView = () => import('./routes/RoleTemplatesView').then((m) => ({ default: m.RoleTemplatesView }))
const loadSoftwareAccessView = () => import('./routes/SoftwareAccessView').then((m) => ({ default: m.SoftwareAccessView }))
const loadOrgReportingView = () => import('./routes/OrgReportingView').then((m) => ({ default: m.OrgReportingView }))
const loadAuditDiagnosticsView = () => import('./routes/AuditDiagnosticsView').then((m) => ({ default: m.AuditDiagnosticsView }))
const loadFeishuIntegration = () => import('./routes/FeishuIntegration').then((m) => ({ default: m.FeishuIntegration }))
const loadFeishuAccountPage = () => import('./routes/FeishuIntegration').then((m) => ({ default: m.FeishuAccountPage }))
const loadPassAuthManualPage = () => import('./routes/PassAuthManualPage').then((m) => ({ default: m.PassAuthManualPage }))
const MemberDirectory = lazy(loadMemberDirectory)
const RoleTemplatesView = lazy(loadRoleTemplatesView)
const SoftwareAccessView = lazy(loadSoftwareAccessView)
const OrgReportingView = lazy(loadOrgReportingView)
const AuditDiagnosticsView = lazy(loadAuditDiagnosticsView)
const FeishuIntegration = lazy(loadFeishuIntegration)
const FeishuAccountPage = lazy(loadFeishuAccountPage)
const PassAuthManualPage = lazy(loadPassAuthManualPage)
const loadTradaOverviewPage = () => import('./routes/TradaOverviewPage').then((m) => ({ default: m.TradaOverviewPage }))
const TradaOverviewPage = lazy(loadTradaOverviewPage)
const loadWorkflowDataflowPage = () =>
  import('../../../integrations/tradeLineage').then((m) => ({ default: m.WorkflowDataflowPage }))
const WorkflowDataflowPage = lazy(loadWorkflowDataflowPage)

type PassAuthView = 'account' | 'feishu-account' | 'feishu' | 'overview' | 'users' | 'roles' | 'apps' | 'org' | 'audit' | 'manual'

const ADMIN_VIEWS = new Set<PassAuthView>(['users', 'roles', 'apps', 'org', 'audit', 'feishu'])

function parseManualTab(raw: string | null): ManualDefaultTabKey {
  if (raw === 'anatomy' || raw === 'rules') return raw
  return 'flow'
}

function initialManualTab(): ManualDefaultTabKey {
  return parseManualTab(new URLSearchParams(window.location.search).get('manualTab'))
}

function parsePassAuthView(raw: string | null, integration: string | null = null): PassAuthView {
  if (raw === 'permissions' || raw === 'users') return 'users'
  if (raw === 'roles') return 'roles'
  if (raw === 'apps') return 'apps'
  if (raw === 'org') return 'org'
  if (raw === 'permission-debug' || raw === 'audit') return 'audit'
  if (raw === 'feishu-account') return 'feishu-account'
  if (raw === 'feishu') {
    if (integration === 'personal' || integration === 'stoka') return 'feishu-account'
    return 'feishu'
  }
  if (raw === 'manual') return 'manual'
  if (raw === 'overview') return 'overview'
  return 'account'
}

function parsePassAuthViewForLocation(location: Pick<Location, 'pathname' | 'search'>): PassAuthView {
  if (isTradaRootNextPath(location.pathname)) return 'overview'
  const params = new URLSearchParams(location.search)
  return parsePassAuthView(params.get('view'), params.get('integration'))
}

function initialPassAuthView(): PassAuthView {
  return parsePassAuthViewForLocation(window.location)
}

function initialWorkflowPageActive(): boolean {
  return isWorkflowDataflowSearch(window.location.search)
}

function initialWorkflowFlow(): WorkflowId {
  const params = new URLSearchParams(window.location.search)
  return normalizeWorkflowId(params.get('flow'), params.get('stream'))
}

function initialWorkflowLens(): WorkflowRoleLens {
  return normalizeWorkflowRoleLens(new URLSearchParams(window.location.search).get('lens'))
}

function initialWorkflowNode(flowId: WorkflowId = initialWorkflowFlow()): FlowNodeId | null {
  const params = new URLSearchParams(window.location.search)
  return (
    normalizeFlowNodeId(params.get('node'), flowId) ??
    normalizeFlowNodeId(legacyTopicToNodeId(params.get('topic')), flowId)
  )
}

function initialWorkflowFrom(): SandboxSourceApp | null {
  return normalizeSandboxSourceApp(new URLSearchParams(window.location.search).get('from'))
}

function initialSoftwareApp(): 'matrix' | ModuleKey {
  const value = new URLSearchParams(window.location.search).get('app')
  return (value ? parseModuleKey(value) : null) ?? 'matrix'
}

function initialDrawerAccount(): string | null {
  return new URLSearchParams(window.location.search).get('account') || null
}

function initialDrawerTabFromUrl(): DrawerTab {
  const section = new URLSearchParams(window.location.search).get('section')
  if (section === 'profile') return 'profile'
  if (section === 'audit') return 'audit'
  return 'apps'
}

function writePassAuthViewToUrl(
  view: PassAuthView,
  workflowActive = false,
  manualTab: ManualDefaultTabKey = 'flow',
) {
  const url = new URL(window.location.href)
  if (view === 'overview') {
    url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
    url.searchParams.delete('account')
    url.searchParams.delete('section')
    url.searchParams.delete('app')
    url.searchParams.delete('next')
    url.searchParams.delete('manualTab')
    if (workflowActive) {
      const canonical = canonicalOverviewPath(`${url.pathname}${url.search}${url.hash}`)
      window.history.replaceState(window.history.state, '', canonical)
      return
    }
    url.searchParams.delete('flow')
    url.searchParams.delete('view')
    url.searchParams.delete('mode')
    url.searchParams.delete('topic')
    url.searchParams.delete('lens')
    url.searchParams.delete('stream')
    url.searchParams.delete('node')
    url.searchParams.delete('from')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    return
  }
  if (isTradaRootNextPath(url.pathname) || url.pathname === TRADA_LOGIN_PATH) {
    url.pathname = TRADA_DEPLOY_BASE_PATHS.passauth
  }
  url.searchParams.set('view', view)
  if (view === 'manual') {
    url.searchParams.set('manualTab', manualTab)
  } else {
    url.searchParams.delete('manualTab')
  }
  url.searchParams.delete('next')
  url.searchParams.delete('flow')
  url.searchParams.delete('mode')
  url.searchParams.delete('topic')
  url.searchParams.delete('lens')
  url.searchParams.delete('stream')
  url.searchParams.delete('node')
  url.searchParams.delete('from')
  if (view !== 'feishu') {
    url.searchParams.delete('integration')
    url.searchParams.delete('connection')
    url.searchParams.delete('integrationPage')
  }
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
}

const MODULES: Array<{ key: ModuleKey; label: string; href: string }> = MODULE_KEYS.map((key) => {
  const app = getTradaApp(key)
  return { key, label: app.label, href: app.publicBasePath }
})

const PLATFORM_BRAND = appBrandFor('passauth')
const PLATFORM_SWITCH_OPTIONS = appSwitchOptionsFor('passauth')
const WORKFLOW_BRAND = { title: WORKFLOW_DATAFLOW_ENGLISH_NAME, subtitle: WORKFLOW_DATAFLOW_DISPLAY_NAME }
const WORKFLOW_SWITCH_OPTIONS = TRADA_APP_SWITCH_OPTIONS.map((option) => ({
  ...option,
  current: false,
}))
const WORKFLOW_NAV_ICON_BY_ID: Record<WorkflowId, typeof Workflow> = {
  global: Workflow,
  plan_supply: PackageSearch,
  contract_alloc: FileSignature,
  dispatch_receipt: Truck,
  cost_alloc: ReceiptText,
  invoice_settle_margin: TrendingUp,
}

function accountStatusLabel(status: CurrentAccount['status']) {
  return status === 'active' ? '启用' : '停用'
}

function accountRoleLabel(account: CurrentAccount) {
  return account.isPlatformAdmin ? '系统管理员' : '普通用户'
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

function moduleGrantEnabled(account: CurrentAccount, moduleKey: ModuleKey) {
  if (account.isPlatformAdmin) return account.status === 'active'
  return account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
}

function ModuleAccessCard({ account }: { account: CurrentAccount }) {
  return (
    <Panel title="平台开通状态" titleHint="显示共享 App 开通开关。实际能否进入还取决于账号状态、密码修改要求和模块资料状态。">
      <div className="account-module-grid">
        {MODULES.map((module) => {
          const enabled = moduleGrantEnabled(account, module.key)

          return (
            <div className="account-module-row" key={module.key}>
              <span>{module.label}</span>
              <Checkbox ariaLabel={enabled ? `${module.label} 已开通` : `${module.label} 未开通`} checked={enabled} readOnly size="compact" />
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

interface MyAccountDashboardProps {
  account: CurrentAccount
  onOpenUsers: () => void
  onPasswordChanged: (result?: ChangeOwnPasswordResponse) => void
}

function MyAccountDashboard({
  account,
  onOpenUsers,
  onPasswordChanged,
}: MyAccountDashboardProps) {
  return (
    <Page
      className="account-dashboard"
      title="我的账号"
      action={account.isPlatformAdmin ? (
        <Button icon={<Users aria-hidden="true" size={16} />} variant="primary" onClick={onOpenUsers}>
          <span>管理所有账号</span>
        </Button>
      ) : null}
    >
      <div className="account-summary-grid">
        <Panel title="账号状态">
          <dl className="field-list compact-field-list">
            <div>
              <dt>显示名</dt>
              <dd>{accountDisplayName(account)}</dd>
            </div>
            <div>
              <dt>用户名</dt>
              <dd>{account.username}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>
                <StatusBadge tone={account.status === 'active' ? 'ok' : 'neutral'}>{accountStatusLabel(account.status)}</StatusBadge>
              </dd>
            </div>
            <div>
              <dt>身份</dt>
              <dd>{accountRoleLabel(account)}</dd>
            </div>
            {account.platformRoleLabel?.trim() ? (
              <div><dt>显示备注</dt><dd>{account.platformRoleLabel.trim()}</dd></div>
            ) : null}
          </dl>
        </Panel>

        <ModuleAccessCard account={account} />

        {!account.readonlyPreview ? <ChangeOwnPasswordPanel username={account.username} onPasswordChanged={onPasswordChanged} /> : null}
        {!account.readonlyPreview ? <TrustedDevicesPanel key={account.id} onCurrentDeviceRemoved={() => onPasswordChanged()} /> : null}
      </div>
    </Page>
  )
}

function RequiredPasswordChange({
  account,
  initialTrustDevice = false,
  onPasswordChanged,
}: {
  account: CurrentAccount
  initialTrustDevice?: boolean
  onPasswordChanged: (result: ChangeOwnPasswordResponse) => void
}) {
  useOnlinePresence({ enabled: true })

  return (
    <main className="login-shell">
      <div className="login-panel">
        <p className="eyebrow">PASSAUTH</p>
        <h1>请先修改临时密码</h1>
        <p className="summary-copy">修改完成后将自动进入所选软件，无需重新登录。</p>
        <ChangeOwnPasswordPanel
          defaultTrustDevice={initialTrustDevice}
          description="为保护账号安全，一次性重置密码不能用于访问任何 Trada 软件。"
          showTrustDeviceOption
          title="修改密码"
          username={account.username}
          onPasswordChanged={onPasswordChanged}
        />
      </div>
    </main>
  )
}

interface PassAuthWorkspaceProps {
  account: CurrentAccount
  loggingOut: boolean
  logoutError: string
  onAccountChange: (account: CurrentAccount) => void
  onLogout: () => void
  onPasswordChanged: (result?: ChangeOwnPasswordResponse) => void
  sessionExpired: boolean
}

const VIEW_LABELS: Record<PassAuthView, string> = {
  account: '我的账号',
  'feishu-account': '飞书账号',
  feishu: '飞书集成',
  overview: '所有应用',
  users: '成员目录',
  roles: '人员角色',
  apps: '软件授权',
  org: '组织汇报',
  audit: '登录与诊断',
  manual: '操作指南',
}

function PassAuthWorkspace({
  account,
  loggingOut,
  logoutError,
  onAccountChange,
  onLogout,
  onPasswordChanged,
  sessionExpired,
}: PassAuthWorkspaceProps) {
  const [view, setView] = useState<PassAuthView>(initialPassAuthView)
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(initialManualTab)
  const [workflowPageActive, setWorkflowPageActive] = useState<boolean>(initialWorkflowPageActive)
  const [workflowFlow, setWorkflowFlow] = useState<WorkflowId>(initialWorkflowFlow)
  const [workflowLens, setWorkflowLens] = useState<WorkflowRoleLens>(initialWorkflowLens)
  const [workflowNode, setWorkflowNode] = useState<FlowNodeId | null>(() =>
    initialWorkflowNode(initialWorkflowFlow()),
  )
  const [workflowFrom, setWorkflowFrom] = useState<SandboxSourceApp | null>(initialWorkflowFrom)
  const [softwareApp, setSoftwareApp] = useState<'matrix' | ModuleKey>(initialSoftwareApp)
  const preloadItems = useMemo<ChunkPreloadItem[]>(() => {
    const items: ChunkPreloadItem[] = [
      { key: 'feishu-account', load: loadFeishuAccountPage, priority: 1 },
      { key: 'overview', load: loadTradaOverviewPage, priority: 2 },
      { key: 'manual', load: loadPassAuthManualPage, priority: 2 },
    ]
    if (account.isPlatformAdmin) {
      items.push(
        {
          key: 'users',
          load: loadMemberDirectory,
          prefetchData: () => prefetchMemberDirectoryData(account.id),
          priority: 1,
        },
        {
          key: 'roles',
          load: loadRoleTemplatesView,
          prefetchData: () => prefetchRoleTemplatesData(account.id),
          priority: 1,
        },
        {
          key: 'apps',
          load: loadSoftwareAccessView,
          prefetchData: () => prefetchSoftwareAccessData(softwareApp, account.id),
          priority: 1,
        },
        {
          key: 'org',
          load: loadOrgReportingView,
          prefetchData: () => prefetchOrgReportingData(account.id),
          priority: 2,
        },
        {
          key: 'audit',
          load: loadAuditDiagnosticsView,
          prefetchData: () => prefetchAuditDiagnosticsData(account.id),
          priority: 2,
        },
        { key: 'feishu', load: loadFeishuIntegration, priority: 2 },
      )
    }
    return items
  }, [account.id, account.isPlatformAdmin, softwareApp])
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: view !== 'overview',
    activeKey: view,
    items: preloadItems,
  })
  const [drawerAccountId, setDrawerAccountId] = useState<string | null>(initialDrawerAccount)
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(initialDrawerTabFromUrl)
  const [drawerExpandedApp, setDrawerExpandedApp] = useState<ModuleKey | null>(null)
  const feishuLeaveGuardRef = useRef<(() => Promise<boolean>) | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const activeViewLabel = VIEW_LABELS[view]
  const isOverviewPortalView = view === 'overview' && !workflowPageActive
  useOnlinePresence({ enabled: isOverviewPortalView })

  useEffect(() => {
    if (!account.isPlatformAdmin && ADMIN_VIEWS.has(view)) {
      setView(view === 'feishu' ? 'feishu-account' : 'account')
      return
    }
    writePassAuthViewToUrl(view, workflowPageActive, manualTab)
    syncBrowserIdentity(
      view === 'overview'
        ? workflowPageActive
          ? 'workflow'
          : 'overview'
        : 'passauth',
    )
  }, [account.isPlatformAdmin, manualTab, view, workflowPageActive])

  useEffect(() => {
    setMobileMenuOpen(false)
  }, [view])

  useEffect(() => {
    const syncView = () => {
      const requested = parsePassAuthViewForLocation(window.location)
      setView(
        account.isPlatformAdmin || !ADMIN_VIEWS.has(requested)
          ? requested
          : requested === 'feishu'
            ? 'feishu-account'
            : 'account',
      )
      setWorkflowPageActive(initialWorkflowPageActive())
      const nextFlow = initialWorkflowFlow()
      setWorkflowFlow(nextFlow)
      setWorkflowLens(initialWorkflowLens())
      setWorkflowNode(initialWorkflowNode(nextFlow))
      setWorkflowFrom(initialWorkflowFrom())
      setManualTab(initialManualTab())
      setSoftwareApp(initialSoftwareApp())
      setDrawerAccountId(initialDrawerAccount())
      setDrawerTab(initialDrawerTabFromUrl())
    }
    const onHistory = () => {
      if (view === 'feishu' && new URLSearchParams(window.location.search).get('view') === 'feishu') return
      if (view === 'feishu' && feishuLeaveGuardRef.current) {
        void feishuLeaveGuardRef.current().then((allowed) => {
          if (allowed) syncView()
        })
      } else {
        syncView()
      }
    }
    window.addEventListener('popstate', onHistory)
    window.addEventListener(PASSAUTH_DETAIL_NAVIGATION_EVENT, syncView)
    return () => {
      window.removeEventListener('popstate', onHistory)
      window.removeEventListener(PASSAUTH_DETAIL_NAVIGATION_EVENT, syncView)
    }
  }, [account.isPlatformAdmin, view])

  async function changeView(nextView: PassAuthView) {
    if (nextView === view) return
    if (view === 'feishu' && feishuLeaveGuardRef.current && !(await feishuLeaveGuardRef.current())) return
    const url = new URL(window.location.href)
    if (nextView === 'overview') {
      url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
      url.searchParams.delete('view')
      url.searchParams.delete('account')
      url.searchParams.delete('section')
      url.searchParams.delete('app')
      url.searchParams.delete('next')
      url.searchParams.delete('manualTab')
      setDrawerAccountId(null)
      setDrawerExpandedApp(null)
    } else {
      if (isTradaRootNextPath(url.pathname) || url.pathname === TRADA_LOGIN_PATH) {
        url.pathname = TRADA_DEPLOY_BASE_PATHS.passauth
      }
      url.searchParams.set('view', nextView)
      if (nextView === 'manual') {
        url.searchParams.set('manualTab', manualTab)
      } else {
        url.searchParams.delete('manualTab')
      }
      url.searchParams.delete('next')
      if (nextView !== 'users') {
        url.searchParams.delete('account')
        url.searchParams.delete('section')
        setDrawerAccountId(null)
        setDrawerExpandedApp(null)
      }
      if (nextView !== 'apps') {
        url.searchParams.delete('app')
      }
      if (nextView !== 'feishu') {
        url.searchParams.delete('integration')
        url.searchParams.delete('connection')
        url.searchParams.delete('integrationPage')
      }
      url.searchParams.delete('flow')
      url.searchParams.delete('mode')
      url.searchParams.delete('topic')
      url.searchParams.delete('lens')
      url.searchParams.delete('stream')
      url.searchParams.delete('node')
      url.searchParams.delete('from')
      setWorkflowPageActive(false)
    }
    pushPassAuthViewHistory(url)
    setView(nextView)
  }

  function openMemberDrawerFromAnyView(accountId: string, expandedApp: ModuleKey | null = null) {
    const url = new URL(window.location.href)
    if (isTradaRootNextPath(url.pathname) || url.pathname === TRADA_LOGIN_PATH) {
      url.pathname = TRADA_DEPLOY_BASE_PATHS.passauth
    }
    url.searchParams.set('view', 'users')
    url.searchParams.set('account', accountId)
    url.searchParams.delete('section')
    url.searchParams.delete('flow')
    url.searchParams.delete('mode')
    url.searchParams.delete('topic')
    url.searchParams.delete('lens')
    url.searchParams.delete('stream')
    url.searchParams.delete('node')
    url.searchParams.delete('from')
    url.searchParams.delete('next')
    url.searchParams.delete('manualTab')
    pushPassAuthViewHistory(url)
    setWorkflowPageActive(false)
    setDrawerAccountId(accountId)
    setDrawerTab('apps')
    setDrawerExpandedApp(expandedApp)
    setView('users')
  }

  function openWorkflowPage(nextFlow: WorkflowId = 'global') {
    const url = new URL(window.location.href)
    url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
    url.search = ''
    url.searchParams.set('view', 'workflow')
    if (nextFlow !== 'global') url.searchParams.set('flow', nextFlow)
    pushPassAuthViewHistory(url)
    setView('overview')
    setWorkflowFrom(null)
    setWorkflowFlow(nextFlow)
    setWorkflowLens('all')
    setWorkflowNode(null)
    setWorkflowPageActive(true)
  }

  function handleManualTabChange(nextTab: ManualDefaultTabKey) {
    setManualTab(nextTab)
    const url = new URL(window.location.href)
    if (isTradaRootNextPath(url.pathname) || url.pathname === TRADA_LOGIN_PATH) {
      url.pathname = TRADA_DEPLOY_BASE_PATHS.passauth
    }
    url.searchParams.set('view', 'manual')
    url.searchParams.set('manualTab', nextTab)
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }

  function selectWorkflowFlow(nextFlow: WorkflowId) {
    setMobileMenuOpen(false)
    if (nextFlow === workflowFlow) return
    const nextNode = workflowNode && isNodeInWorkflow(nextFlow, workflowNode) ? workflowNode : null
    setWorkflowFlow(nextFlow)
    setWorkflowNode(nextNode)
    const url = new URL(window.location.href)
    url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
    url.search = ''
    url.searchParams.set('view', 'workflow')
    if (nextFlow !== 'global') url.searchParams.set('flow', nextFlow)
    if (workflowLens !== 'all') url.searchParams.set('lens', workflowLens)
    if (nextNode) url.searchParams.set('node', nextNode)
    if (workflowFrom && workflowFrom !== 'overview') {
      url.searchParams.set('from', workflowFrom)
    }
    pushPassAuthViewHistory(url)
  }

  function syncWorkflowUrlState(next: {
    flow: WorkflowId
    lens: WorkflowRoleLens
    node: FlowNodeId | null
  }) {
    setWorkflowFlow(next.flow)
    setWorkflowLens(next.lens)
    setWorkflowNode(next.node)
    if (!workflowPageActive) return
    const url = new URL(window.location.href)
    url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
    url.search = ''
    url.searchParams.set('view', 'workflow')
    if (next.flow !== 'global') url.searchParams.set('flow', next.flow)
    if (next.lens !== 'all') url.searchParams.set('lens', next.lens)
    if (next.node) url.searchParams.set('node', next.node)
    if (workflowFrom && workflowFrom !== 'overview') {
      url.searchParams.set('from', workflowFrom)
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }

  function exitWorkflowPage() {
    const target = resolveSandboxReturnTarget(workflowFrom)
    if (target.isExternalApp) {
      window.location.assign(target.href)
      return
    }
    const url = new URL(window.location.href)
    url.pathname = TRADA_PUBLIC_ROOT_WITH_SLASH
    url.search = ''
    pushPassAuthViewHistory(url)
    setWorkflowFrom(null)
    setWorkflowFlow('global')
    setWorkflowLens('all')
    setWorkflowNode(null)
    setWorkflowPageActive(false)
  }

  async function requestLogout() {
    if (view === 'feishu' && feishuLeaveGuardRef.current && !(await feishuLeaveGuardRef.current())) return
    onLogout()
  }

  async function openPersonalFeishu() {
    if (view === 'feishu' && feishuLeaveGuardRef.current && !(await feishuLeaveGuardRef.current())) return
    const url = new URL(window.location.href)
    if (isTradaRootNextPath(url.pathname) || url.pathname === TRADA_LOGIN_PATH) {
      url.pathname = TRADA_DEPLOY_BASE_PATHS.passauth
    }
    url.searchParams.set('view', 'feishu-account')
    for (const key of ['account', 'section', 'integration', 'connection', 'integrationPage', 'next', 'flow', 'mode', 'topic', 'lens', 'stream', 'node', 'from', 'manualTab']) url.searchParams.delete(key)
    if (url.href !== window.location.href) pushPassAuthViewHistory(url)
    setWorkflowPageActive(false)
    setView('feishu-account')
    setMobileMenuOpen(false)
  }

  const authorizedSandboxApps = useMemo<ReadonlySet<SandboxModuleKey>>(() => {
    const set = new Set<SandboxModuleKey>()
    if (account.status !== 'active') return set
    if (account.isPlatformAdmin) {
      for (const key of ALL_SANDBOX_MODULES) set.add(key)
      return set
    }
    for (const grant of account.grants) {
      if (grant.enabled && (ALL_SANDBOX_MODULES as readonly string[]).includes(grant.moduleKey)) {
        set.add(grant.moduleKey as SandboxModuleKey)
      }
    }
    return set
  }, [account])

  const currentOverviewLoginNext = useMemo(() => {
    const params = new URLSearchParams()
    if (workflowPageActive) {
      params.set('view', 'workflow')
      if (workflowFlow !== 'global') params.set('flow', workflowFlow)
      if (workflowLens !== 'all') params.set('lens', workflowLens)
      if (workflowNode) params.set('node', workflowNode)
      if (workflowFrom && workflowFrom !== 'overview') {
        params.set('from', workflowFrom)
      }
    }
    const search = params.toString()
    return canonicalOverviewPath(`${TRADA_PUBLIC_ROOT_WITH_SLASH}${search ? `?${search}` : ''}`)
  }, [workflowFlow, workflowFrom, workflowLens, workflowNode, workflowPageActive])

  return (
    <AccountThemeProvider authUserId={account.id} toastEventName={PASSAUTH_TOAST_EVENT}><TableViewSyncProvider authUserId={account.id} toastEventName={PASSAUTH_TOAST_EVENT} userLabel={account.displayName || account.username}><FeishuSettingsProvider key={account.id} disabled={sessionExpired} onOpenPage={() => { void openPersonalFeishu() }}><SummaryPreferencesProvider appId="passauth" userId={account.id}>
      {view === 'overview' && workflowPageActive ? (
        <AppShell
          appSwitchOptions={WORKFLOW_SWITCH_OPTIONS}
          brand={WORKFLOW_BRAND}
          brandHiddenWhenCollapsed
          collapsed={sidebarCollapsed}
          footer={
            <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{
              displayName: accountDisplayName(account),
              username: account.username,
              role: account.isPlatformAdmin ? '系统管理员' : '普通用户',
              note: displayRemark(account.platformRoleLabel, [accountRoleLabel(account), ...(account.isPlatformAdmin ? ['admin', 'platform_admin', '管理员', '平台管理员', '系统管理员'] : ['standard', '普通账号', '普通用户'])]),
            }}>
              <SidebarUserMenuAction disabled={loggingOut} icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" onClick={() => void requestLogout()} />
            </SidebarUserMenu>
          }
          mobile={{
            menuOpen: mobileMenuOpen,
            onToggleMenu: () => setMobileMenuOpen((value) => !value),
            subtitle: WORKFLOW_DEFINITIONS[workflowFlow].navLabel,
            productActions: <FeishuSettingsMobileAction />,
            menu: (
              <>
                {WORKFLOW_NAV_GROUPS.map((group) => (
                  <MobileMenuSection key={group.id} label={group.label}>
                    {group.flowIds.map((flowId) => {
                      const def = WORKFLOW_DEFINITIONS[flowId]
                      const Icon = WORKFLOW_NAV_ICON_BY_ID[flowId]
                      const active = workflowFlow === flowId
                      return (
                        <button
                          key={flowId}
                          aria-current={active ? 'page' : undefined}
                          className={`mobile-menu__item${active ? ' mobile-menu__item--active' : ''}`}
                          type="button"
                          onClick={() => selectWorkflowFlow(flowId)}
                        >
                          <Icon aria-hidden="true" size={16} />
                          <span>{def.navLabel}</span>
                        </button>
                      )
                    })}
                  </MobileMenuSection>
                ))}
                <MobileMenuLogoutAction disabled={loggingOut} label="退出登录" onLogout={() => void requestLogout()} />
              </>
            ),
          }}
          nav={
            <nav aria-label="Flow 导航" className="nav-list wf-sidebar-nav">
              {WORKFLOW_NAV_GROUPS.map((group) => (
                <SidebarNavGroup key={group.id} label={group.label}>
                  {group.flowIds.map((flowId) => {
                    const def = WORKFLOW_DEFINITIONS[flowId]
                    const Icon = WORKFLOW_NAV_ICON_BY_ID[flowId]
                    const active = workflowFlow === flowId
                    return (
                      <button
                        key={flowId}
                        aria-current={active ? 'page' : undefined}
                        aria-label={def.navLabel}
                        className={`nav-item${active ? ' nav-item--active' : ''}`}
                        title={def.navLabel}
                        type="button"
                        onClick={() => selectWorkflowFlow(flowId)}
                      >
                        <Icon aria-hidden="true" size={16} />
                        <span>{def.navLabel}</span>
                      </button>
                    )
                  })}
                </SidebarNavGroup>
              ))}
            </nav>
          }
          onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
          overlay={
            <>
              {logoutError && !sessionExpired ? (
                <ErrorState
                  className="logout-error-banner"
                  message={logoutError}
                  action={<Button disabled={loggingOut} onClick={onLogout}>重试退出</Button>}
                />
              ) : null}
              <SessionExpiredDialog
                open={sessionExpired}
                loginHref={tradaLoginRedirectPath(currentOverviewLoginNext)}
              />
            </>
          }
          sidebarLabel="Flow 侧边栏"
          version={getAppReleaseVersion('passauth')}
        >
          <Suspense fallback={<FullscreenState loading><LoadingState message="正在加载工作流…" /></FullscreenState>}>
            <WorkflowDataflowPage
              flowId={workflowFlow}
              initialRoleLens={workflowLens}
              initialNodeId={workflowNode}
              fromSource={workflowFrom}
              authorizedApps={authorizedSandboxApps}
              onStateSync={syncWorkflowUrlState}
              onReturn={exitWorkflowPage}
            />
          </Suspense>
        </AppShell>
      ) : view === 'overview' ? (
        <>
          <Suspense fallback={<FullscreenState loading><LoadingState message="正在加载所有应用…" /></FullscreenState>}>
            <TradaOverviewPage
              account={account}
              loggingOut={loggingOut}
              onOpenWorkflowPage={openWorkflowPage}
              onOpenAccountCenter={() => void changeView('account')}
              onLogout={() => void requestLogout()}
            />
          </Suspense>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button disabled={loggingOut} onClick={onLogout}>重试退出</Button>}
            />
          ) : null}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={tradaLoginRedirectPath(currentOverviewLoginNext)}
          />
        </>
      ) : (
        <AppShell
          appSwitchOptions={PLATFORM_SWITCH_OPTIONS}
          brand={PLATFORM_BRAND}
          brandHiddenWhenCollapsed
          collapsed={sidebarCollapsed}
          footer={
            <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{
              displayName: accountDisplayName(account),
              username: account.username,
              role: account.isPlatformAdmin ? '系统管理员' : '普通用户',
              note: displayRemark(account.platformRoleLabel, [accountRoleLabel(account), ...(account.isPlatformAdmin ? ['admin', 'platform_admin', '管理员', '平台管理员', '系统管理员'] : ['standard', '普通账号', '普通用户'])]),
            }}>
              <SidebarUserMenuAction disabled={loggingOut} icon={<LogOut aria-hidden="true" size={16} />} label="退出登录" onClick={() => void requestLogout()} />
            </SidebarUserMenu>
          }
          mobile={{
            menuOpen: mobileMenuOpen,
            onToggleMenu: () => setMobileMenuOpen((value) => !value),
            subtitle: activeViewLabel,
            productActions: <FeishuSettingsMobileAction />,
            menu: (
              <>
                <button
                  className={view === 'account' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                  onClick={() => void changeView('account')}
                  type="button"
                >
                  <Home aria-hidden="true" size={16} />
                  <span>我的账号</span>
                </button>
                <button
                  className={view === 'feishu-account' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                  onClick={() => void changeView('feishu-account')}
                  type="button"
                >
                  <Link2 aria-hidden="true" size={16} />
                  <span>飞书账号</span>
                </button>
                {account.isPlatformAdmin ? (
                  <>
                    <button
                      className={view === 'users' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('users')}
                      type="button"
                    >
                      <Users aria-hidden="true" size={16} />
                      <span>成员目录</span>
                    </button>
                    <button
                      className={view === 'roles' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('roles')}
                      type="button"
                    >
                      <Briefcase aria-hidden="true" size={16} />
                      <span>人员角色</span>
                    </button>
                    <button
                      className={view === 'apps' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('apps')}
                      type="button"
                    >
                      <LayoutGrid aria-hidden="true" size={16} />
                      <span>软件授权</span>
                    </button>
                    <button
                      className={view === 'org' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('org')}
                      type="button"
                    >
                      <Network aria-hidden="true" size={16} />
                      <span>组织汇报</span>
                    </button>
                    <button
                      className={view === 'audit' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('audit')}
                      type="button"
                    >
                      <Activity aria-hidden="true" size={16} />
                      <span>登录与诊断</span>
                    </button>
                    <button
                      className={view === 'feishu' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                      onClick={() => void changeView('feishu')}
                      type="button"
                    >
                      <Link2 aria-hidden="true" size={16} />
                      <span>飞书集成</span>
                    </button>
                  </>
                ) : null}
                <button
                  aria-current={view === 'manual' ? 'page' : undefined}
                  className={view === 'manual' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                  onClick={() => void changeView('manual')}
                  type="button"
                >
                  <BookOpen aria-hidden="true" size={16} />
                  <span>操作指南</span>
                </button>
                <MobileMenuLogoutAction disabled={loggingOut} label="退出登录" onLogout={() => void requestLogout()} />
              </>
            ),
          }}
          nav={
            <nav aria-label="PassAuth 导航" className="nav-list passauth-sidebar-nav">
              <SidebarNavGroup label="个人中心">
                <button
                  className={`nav-item passauth-nav-item ${view === 'account' ? 'nav-item--active' : ''}`}
                  type="button"
                  onClick={() => void changeView('account')}
                >
                  <Home aria-hidden="true" size={16} />
                  <span className="passauth-nav-label">我的账号</span>
                </button>
                <button
                  className={`nav-item passauth-nav-item ${view === 'feishu-account' ? 'nav-item--active' : ''}`}
                  type="button"
                  {...getPreloadProps('feishu-account')}
                  onClick={() => void changeView('feishu-account')}
                >
                  <Link2 aria-hidden="true" size={16} />
                  <span className="passauth-nav-label">飞书账号</span>
                </button>
              </SidebarNavGroup>
              {account.isPlatformAdmin ? (
                <SidebarNavGroup label="权限与组织">
                  <button
                    className={`nav-item passauth-nav-item ${view === 'users' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('users')}
                    onClick={() => void changeView('users')}
                  >
                    <Users aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">成员目录</span>
                  </button>
                  <button
                    className={`nav-item passauth-nav-item ${view === 'roles' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('roles')}
                    onClick={() => void changeView('roles')}
                  >
                    <Briefcase aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">人员角色</span>
                  </button>
                  <button
                    className={`nav-item passauth-nav-item ${view === 'apps' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('apps')}
                    onClick={() => void changeView('apps')}
                  >
                    <LayoutGrid aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">软件授权</span>
                  </button>
                  <button
                    className={`nav-item passauth-nav-item ${view === 'org' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('org')}
                    onClick={() => void changeView('org')}
                  >
                    <Network aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">组织汇报</span>
                  </button>
                  <button
                    className={`nav-item passauth-nav-item ${view === 'audit' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('audit')}
                    onClick={() => void changeView('audit')}
                  >
                    <Activity aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">登录与诊断</span>
                  </button>
                  <button
                    className={`nav-item passauth-nav-item ${view === 'feishu' ? 'nav-item--active' : ''}`}
                    type="button"
                    {...getPreloadProps('feishu')}
                    onClick={() => void changeView('feishu')}
                  >
                    <Link2 aria-hidden="true" size={16} />
                    <span className="passauth-nav-label">飞书集成</span>
                  </button>
                </SidebarNavGroup>
              ) : null}
              <button
                aria-current={view === 'manual' ? 'page' : undefined}
                aria-label="操作指南"
                className={`nav-item passauth-nav-item ${view === 'manual' ? 'nav-item--active' : ''}`}
                title="操作指南"
                type="button"
                {...getPreloadProps('manual')}
                onClick={() => void changeView('manual')}
              >
                <BookOpen aria-hidden="true" size={16} />
                <span className="passauth-nav-label">操作指南</span>
              </button>
            </nav>
          }
          onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
          overlay={
            <>
              {logoutError && !sessionExpired ? (
                <ErrorState
                  className="logout-error-banner"
                  message={logoutError}
                  action={<Button disabled={loggingOut} onClick={onLogout}>重试退出</Button>}
                />
              ) : null}
              <SessionExpiredDialog
                open={sessionExpired}
                loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`}
              />
            </>
          }
          sidebarLabel="PassAuth 侧边栏"
          version={getAppReleaseVersion('passauth')}
        >
          <ContentRefreshTransition
            preserveScroll={false}
            transitionIndex={Math.max(0, ['account', 'feishu-account', 'users', 'roles', 'apps', 'org', 'audit', 'feishu', 'manual'].indexOf(view))}
            transitionKey={view}
          >
            <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
              {view === 'users' && account.isPlatformAdmin ? (
                <MemberDirectory
                  currentAccount={account}
                  initialAccountId={drawerAccountId}
                  initialDrawerTab={drawerTab}
                  initialExpandedApp={drawerExpandedApp}
                  onCurrentAccountChange={onAccountChange}
                  onDrawerAccountChange={(nextId) => {
                    setDrawerAccountId(nextId)
                    const url = new URL(window.location.href)
                    if (nextId) url.searchParams.set('account', nextId)
                    else {
                      url.searchParams.delete('account')
                      url.searchParams.delete('section')
                    }
                    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
                  }}
                />
              ) : view === 'roles' && account.isPlatformAdmin ? (
                <RoleTemplatesView onOpenMemberDrawer={(id) => openMemberDrawerFromAnyView(id)} />
              ) : view === 'apps' && account.isPlatformAdmin ? (
                <SoftwareAccessView
                  initialApp={softwareApp}
                  onTabChange={(nextTab) => {
                    setSoftwareApp(nextTab)
                    const url = new URL(window.location.href)
                    if (nextTab === 'matrix') url.searchParams.delete('app')
                    else url.searchParams.set('app', nextTab)
                    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
                  }}
                  onOpenMemberDrawer={(id, mod) => openMemberDrawerFromAnyView(id, mod ?? null)}
                />
              ) : view === 'org' && account.isPlatformAdmin ? (
                <OrgReportingView onOpenMemberDrawer={(id) => openMemberDrawerFromAnyView(id)} />
              ) : view === 'audit' && account.isPlatformAdmin ? (
                <AuditDiagnosticsView />
              ) : view === 'feishu' && account.isPlatformAdmin ? (
                <FeishuIntegration account={account} onRegisterLeaveGuard={(guard) => { feishuLeaveGuardRef.current = guard }} />
              ) : view === 'feishu-account' ? (
                <FeishuAccountPage />
              ) : view === 'manual' ? (
                <PassAuthManualPage
                  activeTab={manualTab}
                  isPlatformAdmin={account.isPlatformAdmin}
                  onTabChange={handleManualTabChange}
                  onNavigateView={(target) => void changeView(target)}
                  onOpenWorkflow={() => openWorkflowPage('global')}
                />
              ) : (
                <MyAccountDashboard
                  account={account}
                  onOpenUsers={() => void changeView('users')}
                  onPasswordChanged={onPasswordChanged}
                />
              )}
            </Suspense>
          </ContentRefreshTransition>
        </AppShell>
      )}
    </SummaryPreferencesProvider></FeishuSettingsProvider></TableViewSyncProvider></AccountThemeProvider>
  )
}

export function App() {
  const previewChrome = usePreviewChrome()
  const [initialCachedAccount] = useState<CurrentAccount | null>(() => {
    if (typeof window === 'undefined' || window.location.pathname === TRADA_LOGIN_PATH) return null
    const cached = platformCurrentAccountCache.read()
    return cached && !cached.mustChangePassword ? cached : null
  })
  const [account, setAccount] = useState<CurrentAccount | null>(() => initialCachedAccount)
  const [pendingTrustDevice, setPendingTrustDevice] = useState(false)
  const [isLoading, setIsLoading] = useState(() => initialCachedAccount === null)
  const [isRedirecting, setIsRedirecting] = useState(false)
  const [error, setError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const logoutInFlightRef = useRef(false)
  const sessionExpired = useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled: Boolean(account) && !loggingOut,
    keepAlive: async () => {
      const response = await getCurrentAccount()

      if (!response.account) {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      }
    },
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })

  function completeAuthenticatedNavigation(nextAccount: CurrentAccount, refreshPreview: boolean) {
    if (nextAccount.mustChangePassword) {
      setAccount(nextAccount)
      return
    }

    if (refreshPreview) {
      void previewChrome?.refreshIdentity?.()
    }

    const currentNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
    const resolution = resolvePostLoginDestination(nextAccount, currentNextPath, window.location)

    if (resolution.kind === 'external') {
      setIsRedirecting(true)
      window.location.assign(resolution.url)
      return
    }

    window.history.replaceState(window.history.state, '', resolution.url)
    setAccount(nextAccount)
  }

  useEffect(() => {
    const currentLocationPath = `${window.location.pathname}${window.location.search}${window.location.hash}`
    const isLoginEntry = window.location.pathname === TRADA_LOGIN_PATH
    const isOverviewEntry = isTradaRootNextPath(window.location.pathname) || isLegacyOverviewNextPath(currentLocationPath)

    if (!isLoginEntry && isOverviewEntry) {
      void loadTradaOverviewPage()
    }

    async function loadSession() {
      if (!initialCachedAccount) setIsLoading(true)
      setError('')

      try {
        const response = await getCurrentAccount()

        if (!response.account) {
          platformCurrentAccountCache.clear()
          if (isOverviewEntry) {
            window.history.replaceState(
              null,
              '',
              tradaLoginRedirectPath(canonicalOverviewPath(currentLocationPath)),
            )
          }
          setAccount(null)
          return
        }

        if (response.account.mustChangePassword) {
          platformCurrentAccountCache.clear()
          setAccount(response.account)
          return
        }

        platformCurrentAccountCache.write(response.account, response.account.id)

        const currentNextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))
        if (isLoginEntry || currentNextPath) {
          const resolution = resolvePostLoginDestination(response.account, currentNextPath, window.location)
          if (resolution.kind === 'external') {
            setIsRedirecting(true)
            window.location.assign(resolution.url)
            return
          }
          window.history.replaceState(window.history.state, '', resolution.url)
        }

        setAccount(response.account)
      } catch (requestError) {
        setError(requestErrorMessage(requestError, '无法加载 PassAuth 会话'))
      } finally {
        setIsLoading(false)
      }
    }

    void loadSession()
  }, [])

  useEffect(() => {
    if (isLoading || error) return
    if (!account || account.mustChangePassword) {
      syncBrowserIdentity('login')
    }
  }, [account, error, isLoading])

  async function handleLogout() {
    if (logoutInFlightRef.current) return
    logoutInFlightRef.current = true
    setLoggingOut(true)
    setLogoutError('')
    try {
      await logout()
      clearAllSwrCaches()
      notifySessionRevoked()
      const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`
      if (isTradaRootNextPath(window.location.pathname) || isLegacyOverviewNextPath(currentPath)) {
        window.history.replaceState(null, '', tradaLoginRedirectPath(TRADA_PUBLIC_ROOT_WITH_SLASH))
      }
      setAccount(null)
    } catch (requestError) {
      const detail = requestErrorMessage(requestError, '')
      setLogoutError(detail ? `退出失败：${detail}。请重试。` : '退出失败，请重试。')
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }

  if (isLoading) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在加载 PassAuth…" />
      </FullscreenState>
    )
  }

  if (isRedirecting) {
    return (
      <FullscreenState loading>
        <LoadingState message="正在打开登录目标…" />
      </FullscreenState>
    )
  }

  if (error) {
    return (
      <FullscreenState>
        <ErrorState title="PassAuth 暂不可用" message={error} />
      </FullscreenState>
    )
  }

  if (!account) {
    return (
      <>
        <Login
          onAuthenticated={(nextAccount, options) => {
            setPendingTrustDevice(Boolean(options?.trustDevice))
            completeAuthenticatedNavigation(nextAccount, true)
          }}
        />
        <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.passauth}`} />
      </>
    )
  }

  if (account.mustChangePassword) {
    return (
      <RequiredPasswordChange
        account={account}
        initialTrustDevice={pendingTrustDevice}
        onPasswordChanged={(result) => {
          setPendingTrustDevice(false)
          if (result.account) {
            platformCurrentAccountCache.write(result.account, result.account.id)
            completeAuthenticatedNavigation(result.account, true)
            return
          }
          notifySessionRevoked()
          setAccount(null)
        }}
      />
    )
  }

  return (
    <PassAuthWorkspace
      account={account}
      loggingOut={loggingOut}
      logoutError={logoutError}
      onAccountChange={setAccount}
      onLogout={() => void handleLogout()}
      onPasswordChanged={(result) => {
        if (result?.account) {
          platformCurrentAccountCache.write(result.account, result.account.id)
          setAccount(result.account)
          return
        }
        notifySessionRevoked()
        setAccount(null)
      }}
      sessionExpired={sessionExpired}
    />
  )
}
