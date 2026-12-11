import { requestErrorMessage } from './errorMessage'
import { ScrollArea } from '@trada/ui/scrollArea'
import { feishuIntegrationHref, notifyFeishuIntegrationNavigation } from '../../../integrations/feishuIdentity/navigation'
import { useFeishuIntegrationEmbed } from '../../../integrations/feishuIdentity/useFeishuIntegrationEmbed'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { TableViewSyncProvider } from './components/TableViewSyncProvider'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarNavGroup, SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import { BookOpen, CheckCircle2, Download, FileCheck2, FileJson, FileSearch, FileUp, FolderArchive, FolderCheck, History, Inbox, LogOut, Plus, ScanText, Save, Settings2, SlidersHorizontal, TriangleAlert } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { Field, FileInput, FormGrid, SelectField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { notifySessionRevoked, useIdleSessionGuard, useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { ManualDefaultTabKey } from '@trada/ui/visualManual'
import { createFeishuApprovalRevision, deleteCategory, downloadCurrentRules, downloadRuleBackup, fetchAudit, fetchPassAuthAccount, fetchRuleBackups, fetchState, importRules, isRuleWritePartialFailure, refreshPassAuthSession, revokePassAuthSession, saveCategory, SESSION_EXPIRED_EVENT, testRules, type AuditEntry, type HistorySubmissionSummary, type RuleBackupSummary, type RuleCategory, type RuleTestResponse, type StatePayload } from './api/client'
import type { RuleFocusRequest } from './components/RuleWorkspace'
import { formatDisplayDateTime } from './formatDisplayDateTime'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import { clearExpensesSessionCache, readCachedExpensesAudit, readCachedExpensesBootstrap, writeCachedExpensesAudit, writeCachedExpensesBootstrap } from './sessionDataCache'

const loadAuditLog = () => import('./components/AuditLog').then((mod) => ({ default: mod.AuditLog }))
const loadPdfExportSettingsPage = () => import('./components/PdfExportSettingsPage').then((mod) => ({ default: mod.PdfExportSettingsPage }))
const loadPreferencesPage = () => import('./components/PreferencesPage').then((mod) => ({ default: mod.PreferencesPage }))
const loadRuleWorkspace = () => import('./components/RuleWorkspace').then((mod) => ({ default: mod.RuleWorkspace }))
const loadWorkbench = () => import('./components/Workbench').then((mod) => ({ default: mod.Workbench }))
const loadFeishuIntegrationPage = () => import('./components/FeishuIntegrationPage').then((mod) => ({ default: mod.FeishuIntegrationPage }))
const loadFeishuIdentityMappingsPage = () => import('./components/FeishuIdentityMappingsPage').then((mod) => ({ default: mod.FeishuIdentityMappingsPage }))
const loadReimbursementHistoryPage = () => import('./components/ReimbursementHistoryPage').then((mod) => ({ default: mod.ReimbursementHistoryPage }))
const loadExpensesManualPage = () => import('./components/ExpensesManualPage').then((mod) => ({ default: mod.ExpensesManualPage }))

const AuditLog = lazy(loadAuditLog)
const PdfExportSettingsPage = lazy(loadPdfExportSettingsPage)
const PreferencesPage = lazy(loadPreferencesPage)
const RuleWorkspace = lazy(loadRuleWorkspace)
const Workbench = lazy(loadWorkbench)
const FeishuIntegrationPage = lazy(loadFeishuIntegrationPage)
const FeishuIdentityMappingsPage = lazy(loadFeishuIdentityMappingsPage)
const ReimbursementHistoryPage = lazy(loadReimbursementHistoryPage)
const ExpensesManualPage = lazy(loadExpensesManualPage)

type View = 'workbench' | 'history' | 'preferences' | 'rules' | 'test' | 'audit' | 'pdf-export-settings' | 'feishu' | 'feishu-identities' | 'manual'
type Editor = { category: RuleCategory | null; name: string; form: string; note: string }
const APP_BRAND = appBrandFor('expenses')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('expenses')
const NAV_GROUPS = ['报销处理', '设置与管理'] as const
const NAV = [
  { view: 'workbench' as const, label: '报销工作台', icon: Inbox, group: '报销处理' as const },
  { view: 'history' as const, label: '报销历史', icon: FolderArchive, group: '报销处理' as const },
  { view: 'preferences' as const, label: '偏好设置', icon: SlidersHorizontal, group: '设置与管理' as const },
  { view: 'rules' as const, label: '规则维护', icon: FileJson, group: '设置与管理' as const, adminOnly: true },
  { view: 'test' as const, label: '规则测试', icon: FileSearch, group: '设置与管理' as const, adminOnly: true },
  { view: 'audit' as const, label: '变更记录', icon: History, group: '设置与管理' as const, adminOnly: true },
  { view: 'pdf-export-settings' as const, label: 'Expenses 设置', icon: Settings2, group: '设置与管理' as const, adminOnly: true },
]
const FORM_OPTIONS = ['费用报销', '费用报销单', '付款申请', '自定义'].map((value) => ({ value, label: value }))
const ACTIVE_BATCH_STORAGE_KEY = 'expenses:active-batch-id'
const emptyEditor = (): Editor => ({ category: null, name: '', form: '费用报销', note: '' })
function viewTitle(view: View) {
  if (view === 'manual') return '操作指南'
  if (view === 'feishu-identities') return '账号绑定管理'
  if (view === 'feishu') return 'Expenses 飞书集成'
  return NAV.find((item) => item.view === view)?.label ?? '报销工作台'
}
function initialView(): View {
  if (new URLSearchParams(window.location.search).get('view') === 'feishu-inbox') return 'history'
  return readAllowedSearchParam('view', [...NAV.map((item) => item.view), 'feishu', 'feishu-identities', 'manual']) ?? 'workbench'
}
function initialManualTab(): ManualDefaultTabKey {
  return readAllowedSearchParam('manualTab', ['flow', 'anatomy', 'rules']) ?? 'flow'
}
function initialFeishuConnectionId(): string {
  return new URLSearchParams(window.location.search).get('connection') ?? ''
}
function initialActiveBatchId(): string | null {
  return new URLSearchParams(window.location.search).get('batch') || null
}
function writeViewToUrl(view: View, connectionId = '', batchId: string | null = null, manualTab: ManualDefaultTabKey = 'flow') {
  replaceSearchParams({ view, connection: (view === 'feishu-identities' || view === 'feishu') && connectionId ? connectionId : null, batch: view === 'workbench' && batchId ? batchId : null, manualTab: view === 'manual' ? manualTab : null })
}
function errorMessage(value: unknown, fallback: string) { return requestErrorMessage(value, fallback) }
function activeBatchStorageKey(authUserId: string) { return `${ACTIVE_BATCH_STORAGE_KEY}:${authUserId}` }
function savedActiveBatchId(authUserId: string) { try { return window.localStorage.getItem(activeBatchStorageKey(authUserId)) } catch { return null } }

export default function App() {
  const [shellSnapshot] = useState(() => readShellSessionSnapshot())
  const integrationEmbed = new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  const [initialCachedBootstrap] = useState(() => (integrationEmbed ? null : readCachedExpensesBootstrap(shellSnapshot?.authUserId)))
  const [view, setView] = useState<View>(initialView)
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(initialManualTab)
  const [initialBatchId] = useState<string | null>(initialActiveBatchId)
  const [activeBatchId, setActiveBatchId] = useState<string | null>(() => {
    if (initialBatchId) return initialBatchId
    return initialCachedBootstrap?.account.id ? savedActiveBatchId(initialCachedBootstrap.account.id) : null
  })
  const [authUserId, setAuthUserId] = useState<string | null>(() => initialCachedBootstrap?.account.id ?? shellSnapshot?.authUserId ?? null)
  const [currentUserName, setCurrentUserName] = useState(() => {
    if (!initialCachedBootstrap) return ''
    return initialCachedBootstrap.account.displayName?.trim() || initialCachedBootstrap.account.username?.trim() || '当前用户'
  })
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(() => initialCachedBootstrap?.account.isPlatformAdmin === true)
  const [state, setState] = useState<StatePayload | null>(() => initialCachedBootstrap?.state ?? null)
  const [audit, setAudit] = useState<AuditEntry[]>(() => readCachedExpensesAudit(initialCachedBootstrap?.account.id) ?? [])
  const [auditLoaded, setAuditLoaded] = useState(() => readCachedExpensesAudit(initialCachedBootstrap?.account.id) !== null)
  const auditLoadedRef = useRef(auditLoaded)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState('')
  const [workbenchMounted, setWorkbenchMounted] = useState(() => view === 'workbench')
  const [workbenchSyncNonce, setWorkbenchSyncNonce] = useState(0)
  const [loading, setLoading] = useState(() => initialCachedBootstrap === null)
  const [error, setError] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [editorError, setEditorError] = useState('')
  const [saving, setSaving] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [ruleTransferOpen, setRuleTransferOpen] = useState(false)
  const [ruleBackups, setRuleBackups] = useState<RuleBackupSummary[]>([])
  const [ruleBackupsLoading, setRuleBackupsLoading] = useState(false)
  const [ruleBackupsError, setRuleBackupsError] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [testFile, setTestFile] = useState<File | null>(null)
  const [testResponse, setTestResponse] = useState<RuleTestResponse | null>(null)
  const [testingRules, setTestingRules] = useState(false)
  const testRequestId = useRef(0)
  const [testError, setTestError] = useState('')
  const [ruleFocus, setRuleFocus] = useState<RuleFocusRequest | null>(null)
  const [ruleDraftDirty, setRuleDraftDirty] = useState(false)
  const [workbenchDraftDirty, setWorkbenchDraftDirty] = useState(false)
  const [historyFocusSubmissionId, setHistoryFocusSubmissionId] = useState<string | null>(null)
  const [revisingApprovalId, setRevisingApprovalId] = useState<string | null>(null)
  const [pdfSettingsDraftDirty, setPdfSettingsDraftDirty] = useState(false)
  const [preferencesDraftDirty, setPreferencesDraftDirty] = useState(false)
  const feishuLeaveGuardRef = useRef<(() => Promise<boolean>) | null>(null)
  const [preferredFeishuConnectionId, setPreferredFeishuConnectionId] = useState(initialFeishuConnectionId)
  const [ruleDiscardRequest, setRuleDiscardRequest] = useState(0)
  const { confirm, confirmDialog } = useConfirmDialog()

  const loadState = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const nextState = await fetchState()
      setState(nextState)
      setNeedsLogin(false)
      if (authUserId) {
        const cached = readCachedExpensesBootstrap(authUserId)
        if (cached) writeCachedExpensesBootstrap({ ...cached, state: nextState })
      }
    }
    catch (cause) { const message = errorMessage(cause, 'Expenses 加载失败'); setNeedsLogin(message.includes('登录 PassAuth')); setError(message.includes('登录 PassAuth') ? '' : message) }
    finally { setLoading(false) }
  }, [authUserId])
  const loadBootstrap = useCallback(async (background = false) => {
    if (!background) setLoading(true)
    setError('')
    try {
      const [nextState, session] = await Promise.all([fetchState(), fetchPassAuthAccount()])
      if (!session.account) {
        clearShellSessionSnapshot()
        clearExpensesSessionCache()
        setState(null); setAuthUserId(null); setCurrentUserName(''); setIsPlatformAdmin(false); setActiveBatchId(null); setNeedsLogin(true)
        return
      }
      setState((current) => (current && JSON.stringify(current) === JSON.stringify(nextState) ? current : nextState))
      setNeedsLogin(false)
      setAuthUserId(session.account.id)
      const resolvedDisplayName = session.account.displayName?.trim() || session.account.username?.trim() || '当前用户'
      setCurrentUserName(resolvedDisplayName)
      setIsPlatformAdmin(session.account.isPlatformAdmin === true)
      writeShellSessionSnapshot({
        authUserId: session.account.id,
        displayName: resolvedDisplayName,
        isPlatformAdmin: session.account.isPlatformAdmin === true,
      })
      writeCachedExpensesBootstrap({ state: nextState, account: session.account })
      setActiveBatchId((current) => current ?? initialBatchId ?? savedActiveBatchId(session.account!.id))
      try { window.localStorage.removeItem(ACTIVE_BATCH_STORAGE_KEY) } catch { /* Legacy shared batch selections are intentionally ignored. */ }
    } catch (cause) {
      const message = errorMessage(cause, 'Expenses 加载失败')
      const loginRequired = message.includes('登录 PassAuth')
      if (loginRequired) {
        clearShellSessionSnapshot()
        clearExpensesSessionCache()
      }
      if (!background || loginRequired) setNeedsLogin(loginRequired)
      if (!background || !loginRequired) setError(loginRequired ? '' : message)
    } finally { if (!background) setLoading(false) }
  }, [initialBatchId])
  const loadAudit = useCallback(async () => {
    const cachedAudit = readCachedExpensesAudit(authUserId)
    const hasExisting = Boolean(cachedAudit) || auditLoadedRef.current
    if (cachedAudit) {
      setAudit(cachedAudit)
      auditLoadedRef.current = true
      setAuditLoaded(true)
      setAuditLoading(false)
    } else if (!auditLoadedRef.current) {
      setAuditLoading(true)
    }
    setAuditError('')
    try {
      const nextAudit = (await fetchAudit()).audit
      setAudit(nextAudit)
      auditLoadedRef.current = true
      setAuditLoaded(true)
      if (authUserId) writeCachedExpensesAudit(authUserId, nextAudit)
    }
    catch (cause) { if (!hasExisting) { setAudit([]); setAuditError(errorMessage(cause, '变更记录加载失败')) } }
    finally { setAuditLoading(false) }
  }, [authUserId])
  useEffect(() => {
    if (view === 'workbench') setWorkbenchMounted(true)
  }, [view])
  useEffect(() => { void loadBootstrap(initialCachedBootstrap !== null) }, [initialCachedBootstrap, loadBootstrap])
  useEffect(() => { if (view === 'audit' && state && isPlatformAdmin) void loadAudit() }, [state, view, isPlatformAdmin, loadAudit])
  useEffect(() => {
    if (loading || !state || !isPlatformAdmin || !authUserId || needsLogin || view === 'audit') return
    if (readCachedExpensesAudit(authUserId)) return
    const timer = window.setTimeout(() => {
      void fetchAudit().then(({ audit: nextAudit }) => {
        writeCachedExpensesAudit(authUserId, nextAudit)
      }).catch(() => undefined)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [authUserId, isPlatformAdmin, loading, needsLogin, state, view])
  const currentViewDirty = (view === 'rules' && ruleDraftDirty) || (view === 'workbench' && workbenchDraftDirty) || (view === 'pdf-export-settings' && pdfSettingsDraftDirty) || (view === 'preferences' && preferencesDraftDirty)
  useUnsavedChangesGuard(currentViewDirty)
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: Boolean(state) && !needsLogin && !loggingOut, keepAlive: fetchState, passAuthKeepAlive: refreshPassAuthSession, sessionExpiredEventName: SESSION_EXPIRED_EVENT })
  const categories = useMemo(() => state?.categories ?? [], [state])
  const visibleNav = useMemo(() => NAV.filter((item) => !('adminOnly' in item) || !item.adminOnly || isPlatformAdmin), [isPlatformAdmin])
  const preloadItems = useMemo<ChunkPreloadItem[]>(() => {
    const items: ChunkPreloadItem[] = []
    for (const item of visibleNav) {
      if (item.view === 'workbench') items.push({ key: 'workbench', load: loadWorkbench, priority: 0 })
      else if (item.view === 'history') items.push({ key: 'history', load: loadReimbursementHistoryPage, priority: 0 })
      else if (item.view === 'preferences') items.push({ key: 'preferences', load: loadPreferencesPage, priority: 1 })
      else if (item.view === 'rules') items.push({ key: 'rules', load: loadRuleWorkspace, priority: 1 })
      else if (item.view === 'audit') items.push({ key: 'audit', load: loadAuditLog, priority: 2 })
      else if (item.view === 'pdf-export-settings') items.push({ key: 'pdf-export-settings', load: loadPdfExportSettingsPage, priority: 2 })
    }
    items.push({ key: 'manual', load: loadExpensesManualPage, priority: 2 })
    items.push({ key: 'feishu', load: loadFeishuIntegrationPage, priority: 2 })
    if (isPlatformAdmin) {
      items.push({ key: 'feishu-identities', load: loadFeishuIdentityMappingsPage, priority: 2 })
    }
    return items
  }, [isPlatformAdmin, visibleNav])
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: !loading && Boolean(state) && !needsLogin,
    activeKey: view,
    items: preloadItems,
  })
  useEffect(() => {
    const canOpenView = visibleNav.some((item) => item.view === view) || view === 'manual' || view === 'feishu' || (view === 'feishu-identities' && isPlatformAdmin)
    if (state && !canOpenView) {
      writeViewToUrl('workbench', preferredFeishuConnectionId, activeBatchId, manualTab)
      setView('workbench')
      return
    }
    writeViewToUrl(view, preferredFeishuConnectionId, activeBatchId, manualTab)
  }, [activeBatchId, isPlatformAdmin, manualTab, preferredFeishuConnectionId, state, view, visibleNav])
  const selectActiveBatch = useCallback((batchId: string | null) => {
    setActiveBatchId(batchId)
    if (!authUserId) return
    try {
      const storageKey = activeBatchStorageKey(authUserId)
      if (batchId) window.localStorage.setItem(storageKey, batchId)
      else window.localStorage.removeItem(storageKey)
    } catch { /* Batch selection is still kept for the current page session. */ }
  }, [authUserId])

  async function reviseApprovalInWorkbench(approval: Pick<HistorySubmissionSummary, 'id' | 'canRevise' | 'status'>) {
    if (revisingApprovalId || !approval.canRevise || approval.status !== 'returned') return
    setRevisingApprovalId(approval.id)
    setError('')
    try {
      const { batchId } = await createFeishuApprovalRevision(approval.id)
      setWorkbenchDraftDirty(false)
      selectActiveBatch(batchId)
      setWorkbenchSyncNonce((value) => value + 1)
      setView('workbench')
    } catch (cause) {
      setError(errorMessage(cause, '创建退回报销的修订草稿失败'))
    } finally {
      setRevisingApprovalId(null)
    }
  }

  function openEditor(category?: RuleCategory) { setEditorError(''); setEditor(category ? { category, name: category.name, form: category.form, note: category.note ?? '' } : emptyEditor()) }
  async function saveEditor() {
    if (!editor) return
    setSaving(true); setEditorError('')
    try { await saveCategory({ name: editor.name, ...(editor.category ? { original_name: editor.category.name } : {}), form: editor.form, note: editor.note }); setEditor(null); await loadState() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) { setEditor(null); await loadState(); setError(errorMessage(cause, '规则已保存，但自动重算尚未完成')) }
      else setEditorError(errorMessage(cause, '保存规则失败'))
    }
    finally { setSaving(false) }
  }
  async function removeCategory(category: RuleCategory) {
    if (!(await confirm({ title: '删除报销类目', message: `确定删除“${category.name}”吗？此操作不可恢复。`, confirmLabel: '删除', confirmMode: 'hold' }))) return
    try { await deleteCategory(category.name); await loadState() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) { await loadState(); setError('报销类目已删除并自动备份；待处理项目自动重算尚未完成，请稍后重试。') }
      else setError(errorMessage(cause, '删除报销类目失败'))
    }
  }
  async function openRuleTransfer() {
    setRuleTransferOpen(true)
    setRuleBackupsLoading(true)
    setRuleBackupsError('')
    try { setRuleBackups((await fetchRuleBackups()).backups) }
    catch (cause) { setRuleBackups([]); setRuleBackupsError(errorMessage(cause, '自动备份加载失败')) }
    finally { setRuleBackupsLoading(false) }
  }
  async function startImport() {
    if (!importFile || !(await confirm({ title: '导入规则备份', message: '导入将替换当前保存的规则调整。', impact: ['请确认备份文件内容无误。'], confirmLabel: '确认导入', confirmMode: 'hold' }))) return
    setSaving(true); setError('')
    try { await importRules(importFile); setImportFile(null); setRuleTransferOpen(false); await loadState() }
    catch (cause) {
      if (isRuleWritePartialFailure(cause)) { setImportFile(null); setRuleTransferOpen(false); await loadState() }
      setError(errorMessage(cause, '导入规则失败'))
    } finally { setSaving(false) }
  }
  function saveBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url)
  }
  async function exportCurrentRules() {
    try { saveBlob(await downloadCurrentRules(), '当前规则备份.json') } catch (cause) { setError(errorMessage(cause, '下载当前规则失败')) }
  }
  async function exportRuleBackup(backup: RuleBackupSummary) {
    try { saveBlob(await downloadRuleBackup(backup.id), `规则备份-${backup.createdAt.replace(/[:.]/gu, '-')}.json`) } catch (cause) { setError(errorMessage(cause, '下载规则备份失败')) }
  }
  async function runTest(nextFile?: File | null) {
    const file = nextFile === undefined ? testFile : nextFile
    if (!file) return
    const requestId = testRequestId.current + 1
    testRequestId.current = requestId
    setTestingRules(true); setTestError(''); setTestResponse(null)
    try {
      const response = await testRules(file)
      if (testRequestId.current !== requestId) return
      setTestResponse(response)
    } catch (cause) {
      if (testRequestId.current !== requestId) return
      setTestError(errorMessage(cause, '规则测试失败'))
    } finally {
      if (testRequestId.current === requestId) setTestingRules(false)
    }
  }
  function openRuleCategory(categoryName: string) {
    setRuleFocus({ categoryName, nonce: Date.now() })
    setView('rules')
  }
  const updateRuleDraftDirty = useCallback((dirty: boolean) => setRuleDraftDirty(dirty), [])
  const updateWorkbenchDraftDirty = useCallback((dirty: boolean) => setWorkbenchDraftDirty(dirty), [])
  const updatePdfSettingsDraftDirty = useCallback((dirty: boolean) => setPdfSettingsDraftDirty(dirty), [])
  const updatePreferencesDraftDirty = useCallback((dirty: boolean) => setPreferencesDraftDirty(dirty), [])
  function confirmCurrentDraftDiscard() {
    return confirm({
      title: view === 'workbench' ? '放弃未保存的发票信息？' : view === 'pdf-export-settings' ? '放弃未保存的导出单据信息栏修改？' : view === 'preferences' ? '放弃未保存的偏好设置？' : '放弃未保存的规则修改？',
      message: view === 'workbench' ? '当前发票的报销类目、金额、报销人或备注还有未保存修改。' : view === 'pdf-export-settings' ? '当前导出单据信息栏或统一分隔符还有未保存修改。' : view === 'preferences' ? '当前收款账户还有未保存修改。' : '当前规则还有未保存的修改，继续后这些内容会丢失。',
      confirmLabel: '放弃并继续',
    })
  }
  function navigateTo(target: View, closeMobileMenu = false) {
    if (target === view) {
      if (closeMobileMenu) setMobileMenuOpen(false)
      return
    }
    const completeNavigation = () => {
      setRuleDraftDirty(false)
      setWorkbenchDraftDirty(false)
      setPdfSettingsDraftDirty(false)
      setPreferencesDraftDirty(false)
      setRuleDiscardRequest((value) => value + 1)
      setView(target)
      if (closeMobileMenu) setMobileMenuOpen(false)
    }
    if (!currentViewDirty) {
      completeNavigation()
      return
    }
    void confirmCurrentDraftDiscard().then((confirmed) => {
      if (confirmed) completeNavigation()
    })
  }
  function afterRuleDraftDiscard(action: () => void) {
    const completeAction = () => {
      setRuleDraftDirty(false)
      setRuleDiscardRequest((value) => value + 1)
      action()
    }
    if (view !== 'rules' || !ruleDraftDirty) {
      completeAction()
      return
    }
    void confirmCurrentDraftDiscard().then((confirmed) => {
      if (confirmed) completeAction()
    })
  }
  async function logout() {
    if (currentViewDirty && !(await confirmCurrentDraftDiscard())) return
    setLoggingOut(true)
    setLogoutError('')
    try {
      await revokePassAuthSession()
      clearShellSessionSnapshot()
      clearExpensesSessionCache()
      notifySessionRevoked()
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.expenses}`)
    } catch (cause) {
      setLogoutError(`退出失败：${errorMessage(cause, '请重试。')}`)
    } finally {
      setLoggingOut(false)
    }
  }

  useEffect(() => {
    if ((view === 'feishu' || view === 'feishu-identities') && !integrationEmbed) window.location.replace(feishuIntegrationHref('expenses', preferredFeishuConnectionId, view === 'feishu-identities'))
  }, [integrationEmbed, preferredFeishuConnectionId, view])
  useFeishuIntegrationEmbed({ enabled: integrationEmbed, sessionExpired: sessionExpired || needsLogin, sessionExpiredEvent: SESSION_EXPIRED_EVENT, prepareLeave: () => feishuLeaveGuardRef.current?.() ?? Promise.resolve(true) })
  useEffect(() => { if (integrationEmbed && (view === 'feishu' || view === 'feishu-identities')) notifyFeishuIntegrationNavigation('expenses', preferredFeishuConnectionId, view === 'feishu-identities' ? 'identities' : 'settings') }, [integrationEmbed, preferredFeishuConnectionId, view])

  if (needsLogin && integrationEmbed) return <SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${encodeURIComponent(feishuIntegrationHref('expenses'))}`} />
  if (needsLogin) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="expenses" />
  if (loading && !shellSnapshot) return <FullscreenState loading><LoadingState message="正在加载 Expenses…" /></FullscreenState>
  if (!loading && !state) return <FullscreenState><ErrorState message={error || 'Expenses 加载失败'} action={<Button onClick={() => void loadBootstrap()}>重试</Button>} /></FullscreenState>
  if (!loading && (view === 'feishu' || view === 'feishu-identities') && !integrationEmbed) return <FullscreenState loading motif="sync"><LoadingState motif="sync" message="正在打开飞书集成…" /></FullscreenState>
  const activeAuthUserId = state ? authUserId : shellSnapshot!.authUserId
  const activeUserName = state ? currentUserName : shellSnapshot!.displayName
  const activeIsPlatformAdmin = state ? isPlatformAdmin : shellSnapshot!.isPlatformAdmin
  const integrationContent = !loading && (view === 'feishu' || view === 'feishu-identities') ? (
      <main className="expenses-integration-embed"><Page title="Expenses 飞书集成">
        <Suspense fallback={<LoadingState motif="sync" variant="page" message="正在加载飞书集成…" />}>
          {view === 'feishu' ? <FeishuIntegrationPage categories={categories.map((category) => category.name)} isPlatformAdmin={isPlatformAdmin} preferredConnectionId={preferredFeishuConnectionId} onConnectionChange={setPreferredFeishuConnectionId} onRegisterLeaveGuard={(guard) => { feishuLeaveGuardRef.current = guard }} onOpenIdentityMappings={(connectionId) => { setPreferredFeishuConnectionId(connectionId); navigateTo('feishu-identities') }} /> : isPlatformAdmin ? <FeishuIdentityMappingsPage preferredConnectionId={preferredFeishuConnectionId} onConnectionChange={setPreferredFeishuConnectionId} /> : <EmptyState message="仅系统管理员可以管理账号绑定。" />}
        </Suspense>
      </Page>{confirmDialog}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${encodeURIComponent(feishuIntegrationHref('expenses'))}`} /></main>
  ) : null
  const shellNav = loading
    ? NAV.filter((item) => !('adminOnly' in item) || !item.adminOnly || activeIsPlatformAdmin)
    : visibleNav
  return <AccountThemeProvider toastEventName="expenses:toast" authUserId={activeAuthUserId}><TableViewSyncProvider toastEventName="expenses:toast" authUserId={activeAuthUserId} userLabel={activeUserName}><SummaryPreferencesProvider appId="expenses" userId={activeAuthUserId}><FeishuSettingsProvider key={activeAuthUserId} disabled={loading || sessionExpired}>{integrationContent ?? <AppShell
    collapsed={sidebarCollapsed} onToggleCollapsed={() => setSidebarCollapsed((value) => !value)} brand={APP_BRAND} appSwitchOptions={APP_SWITCH_OPTIONS} version={getAppReleaseVersion('expenses')}
    nav={<nav aria-label="Expenses 主导航" className="nav-list">{NAV_GROUPS.map((group) => { const items = shellNav.filter((item) => item.group === group); return items.length ? <SidebarNavGroup key={group} label={group}>{items.map(({ view: target, label, icon: Icon }) => loading ? <div aria-hidden="true" className={view === target ? 'nav-item nav-item--active' : 'nav-item'} key={target}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{label}</span></div> : <button aria-current={view === target ? 'page' : undefined} className={view === target ? 'nav-item nav-item--active' : 'nav-item'} key={target} type="button" {...getPreloadProps(target)} onClick={() => void navigateTo(target)}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{label}</span></button>)}</SidebarNavGroup> : null })}{loading ? <div aria-hidden="true" className={view === 'manual' ? 'nav-item nav-item--active' : 'nav-item'}><BookOpen aria-hidden="true" size={16} /><span className="nav-item__label">操作指南</span></div> : <button aria-current={view === 'manual' ? 'page' : undefined} className={view === 'manual' ? 'nav-item nav-item--active' : 'nav-item'} type="button" {...getPreloadProps('manual')} onClick={() => void navigateTo('manual')}><BookOpen aria-hidden="true" size={16} /><span className="nav-item__label">操作指南</span></button>}</nav>}
    footer={<SidebarUserMenu productActions={loading ? undefined : <FeishuSettingsSidebarAction />} userIdentity={{ displayName: activeUserName, role: activeIsPlatformAdmin ? '系统管理员' : '普通用户' }}>
<SidebarUserMenuAction disabled={loading || loggingOut} icon={<LogOut size={15} />} label="退出登录" onClick={() => { if (!loading) void logout() }} />
</SidebarUserMenu>}
    mobile={{ productActions: loading ? undefined : <FeishuSettingsMobileAction />, menuOpen: loading ? false : mobileMenuOpen, onToggleMenu: () => { if (!loading) setMobileMenuOpen((value) => !value) }, subtitle: viewTitle(view), menu: loading ? null : <>{NAV_GROUPS.map((group) => { const items = visibleNav.filter((item) => item.group === group); return items.length ? <div className="mobile-menu__group" key={group}><span className="mobile-menu__group-label">{group}</span>{items.map(({ view: target, label, icon: Icon }) => <button aria-current={view === target ? 'page' : undefined} className={view === target ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'} key={target} type="button" onClick={() => void navigateTo(target, true)}><Icon aria-hidden="true" size={16} /><span>{label}</span></button>)}</div> : null })}<button aria-current={view === 'manual' ? 'page' : undefined} className={view === 'manual' ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'} type="button" onClick={() => void navigateTo('manual', true)}><BookOpen aria-hidden="true" size={16} /><span>操作指南</span></button><MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }}
    overlay={loading ? undefined : <>
      {logoutError && !sessionExpired ? (
        <ErrorState className="logout-error-banner" message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} />
      ) : null}
      {confirmDialog}
      <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.expenses}`} />
    </>}
  >
    {loading || !state ? <LoadingState variant="page" message="正在加载 Expenses…" /> : <ContentRefreshTransition
      preserveScroll={false}
      transitionIndex={view === 'manual' ? visibleNav.length : Math.max(0, visibleNav.findIndex((item) => item.view === view))}
      transitionKey={view}
    >
    <Suspense fallback={<LoadingState variant="page" message="正在加载页面…" />}>
      {workbenchMounted ? (
        <div
          aria-hidden={view !== 'workbench' || undefined}
          className="expenses-keepalive-workbench"
          hidden={view !== 'workbench'}
          inert={view !== 'workbench' || undefined}
        >
          <Page title={viewTitle('workbench')}>
            {error && view === 'workbench' ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
            <div className="expenses-view expenses-view--workbench">
              <Workbench
                activeBatchId={activeBatchId}
                authUserId={authUserId}
                categories={categories.map((category) => category.name)}
                currentUserName={currentUserName}
                isActive={view === 'workbench'}
                syncNonce={workbenchSyncNonce}
                onActiveBatchChange={selectActiveBatch}
                onDirtyChange={updateWorkbenchDraftDirty}
                onNavigateToHistory={(submissionId) => {
                  setHistoryFocusSubmissionId(submissionId ?? null)
                  navigateTo('history')
                }}
                onRefresh={loadState}
              />
            </div>
          </Page>
        </div>
      ) : null}
      {view === 'workbench' ? null : view === 'manual' ? <ExpensesManualPage activeTab={manualTab} isPlatformAdmin={isPlatformAdmin} onNavigateView={(target) => navigateTo(target)} onTabChange={setManualTab} /> : view === 'rules' && isPlatformAdmin ? <RuleWorkspace actions={<PageActions>{testFile ? <Button icon={<FileSearch size={15} />} onClick={() => navigateTo('test')}>返回规则测试</Button> : null}<Button icon={<FileJson size={15} />} onClick={() => afterRuleDraftDiscard(() => void openRuleTransfer())}>备份/导入</Button><Button icon={<Plus size={15} />} variant="primary" onClick={() => afterRuleDraftDiscard(() => openEditor())}>新建报销类目</Button></PageActions>} categories={categories} discardRequest={ruleDiscardRequest} focusRequest={ruleFocus} itemTypes={state.item_types} onDeleteCategory={(category) => void afterRuleDraftDiscard(() => void removeCategory(category))} onDirtyChange={updateRuleDraftDirty} onEditCategory={(category) => void afterRuleDraftDiscard(() => openEditor(category))} onRefresh={loadState} /> : <Page title={viewTitle(view)} >
        {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
        <div className={`expenses-view expenses-view--${view}`}>
        {view === 'history' ? <ReimbursementHistoryPage authUserId={authUserId} initialSubmissionId={historyFocusSubmissionId} openingId={revisingApprovalId} onInitialSubmissionHandled={() => setHistoryFocusSubmissionId(null)} onReviseApproval={reviseApprovalInWorkbench} /> : null}
        {view === 'preferences' ? <PreferencesPage authUserId={authUserId} onDirtyChange={updatePreferencesDraftDirty} /> : null}
        {view === 'test' && isPlatformAdmin ? <RuleTestWorkspace error={testError} file={testFile} response={testResponse} state={state} testing={testingRules} onEditRule={openRuleCategory} onFileSelect={(file) => { testRequestId.current += 1; setTestFile(file); setTestResponse(null); setTestError(''); if (file) void runTest(file); else setTestingRules(false) }} onRun={() => void runTest()} /> : null}
        {view === 'audit' && isPlatformAdmin ? <Panel title="变更记录" titleHint="最多显示最近 200 条。">{auditLoading && !auditLoaded ? <LoadingState message="正在加载变更记录…" /> : auditError ? <ErrorState message={auditError} action={<Button onClick={() => void loadAudit()}>重试</Button>} /> : <AuditLog entries={audit} onOpenCategory={openRuleCategory} />}</Panel> : null}
        {view === 'pdf-export-settings' && isPlatformAdmin ? <PdfExportSettingsPage authUserId={authUserId} onDirtyChange={updatePdfSettingsDraftDirty} /> : null}
        </div>
      </Page>}
    </Suspense>
    </ContentRefreshTransition>}
    <Modal className="rule-transfer-modal" mobilePresentation="sheet" open={ruleTransferOpen} title="规则备份与导入" onClose={() => { setRuleTransferOpen(false); setImportFile(null) }}>
      <div className="rule-transfer-sections">
        <section>
          <div><strong>自动备份</strong><span>每次规则保存、移动或删除后都会生成服务器备份；导入前会先备份当前规则，可随时下载恢复。</span></div>
          {ruleBackupsLoading ? <LoadingState message="正在加载自动备份…" /> : ruleBackupsError ? <ErrorState message={ruleBackupsError} action={<Button onClick={() => void openRuleTransfer()}>重试</Button>} /> : ruleBackups.length ? <ScrollArea className="rule-backup-list-scroll-area" viewportClassName="rule-backup-list" >{ruleBackups.map((backup) => <div key={backup.id}><span><strong>{backup.reason}</strong><small>{formatDisplayDateTime(backup.createdAt)}，{backup.actorDisplayName}</small></span><Button icon={<Download size={14} />} onClick={() => void exportRuleBackup(backup)}>下载</Button></div>)}</ScrollArea> : <EmptyState message="首次修改规则后会在这里生成自动备份。" />}
          <div className="rule-transfer-actions"><Button icon={<Download size={15} />} onClick={() => void exportCurrentRules()}>下载当前规则</Button></div>
        </section>
        <section>
          <div><strong>从备份导入</strong><span>导入会替换当前保存的规则调整；替换前会自动备份当前规则。</span></div>
          <FileInput accept="application/json,.json" file={importFile} formats={['JSON']} instruction="选择、拖拽或粘贴文件" label="规则文件" placeholder="未选择文件" onFileSelect={setImportFile} />
        </section>
      </div>
      <ModalActions align="end"><Button disabled={!importFile || saving} variant="primary" onClick={() => void startImport()} loading={saving}>确认导入</Button><Button onClick={() => { setRuleTransferOpen(false); setImportFile(null) }}>取消</Button></ModalActions>
    </Modal>
    <Modal className="rule-editor-modal" mobilePresentation="sheet" open={Boolean(editor)} title={editor?.category ? `编辑报销类目：${editor.category.name}` : '新建报销类目'} onClose={() => setEditor(null)}>
      {editor ? <>{editorError ? <ErrorState message={editorError} /> : null}<FormGrid variant="default"><Field id="rule-name" label="类目名称" readOnly={Boolean(editor.category && !editor.category.is_custom)} value={editor.name} onChange={(value) => setEditor({ ...editor, name: value })} /><SelectField ariaLabel="报销单据类型" label="报销单据类型" options={FORM_OPTIONS} sortOptions={false} value={editor.form} onChange={(value) => setEditor({ ...editor, form: value })} /><Field label="备注" value={editor.note} onChange={(value) => setEditor({ ...editor, note: value })} /></FormGrid><ModalActions align="end"><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveEditor()} loading={saving}>保存类目</Button><Button onClick={() => setEditor(null)}>取消</Button></ModalActions></> : null}
    </Modal>
  </AppShell>}</FeishuSettingsProvider></SummaryPreferencesProvider></TableViewSyncProvider></AccountThemeProvider>
}

const ITEM_TYPE_RULE_COLUMNS: readonly DataTableColumn<StatePayload['item_types'][number]>[] = [
  { key: 'key', title: '项目类型', width: 'identity', render: (itemType) => itemType.key },
  { key: 'category', title: '默认分类', width: 'content', render: (itemType) => itemType.default_category },
  { key: 'keywords', title: '识别关键词', width: 'wide-content', render: (itemType) => itemType.keywords.join('、') || '-' },
  { key: 'context', title: '业务用途调整', width: 'content', render: (itemType) => itemType.context_sensitive ? '会根据出差、接待等用途调整' : '不调整' },
]

const CONTEXT_RESOLVER_COLUMNS: readonly DataTableColumn<StatePayload['context_resolvers'][number]>[] = [
  { key: 'keywords', title: '用途关键词', width: 'wide-content', render: (rule) => rule.keywords.join('、') },
  { key: 'category', title: '调整到分类', width: 'content', render: (rule) => rule.category },
]

function ReferenceTables({ state }: { state: StatePayload }) {
  return (
    <details className="advanced-rule-details">
      <summary>查看系统识别规则</summary>
      <div className="reference-tables">
        <section className="reference-tables__section" aria-label="开票项目识别规则">
          <h4>开票项目识别规则</h4>
          <DataTable
            ariaLabel="开票项目识别规则"
            columns={ITEM_TYPE_RULE_COLUMNS}
            rowKey={(itemType) => itemType.key}
            rows={state.item_types}
            stickyFirstColumn
            tableId="expenses.item_type_rules"
            viewMode="compact"
          />
        </section>
        <section className="reference-tables__section" aria-label="业务用途关键词">
          <h4>业务用途关键词</h4>
          <DataTable
            ariaLabel="业务用途关键词"
            columns={CONTEXT_RESOLVER_COLUMNS}
            rowKey={(rule) => rule.category}
            rows={state.context_resolvers}
            stickyFirstColumn
            tableId="expenses.context_resolvers"
            viewMode="compact"
          />
        </section>
      </div>
    </details>
  )
}

function RuleTestWorkspace({ state, file, response, error, testing, onFileSelect, onRun, onEditRule }: { state: StatePayload; file: File | null; response: RuleTestResponse | null; error: string; testing: boolean; onFileSelect: (file: File | null) => void; onRun: () => void; onEditRule: (categoryName: string) => void }) {
  const method = response?.extraction.method === 'pdf_text' ? 'PDF 原文' : response?.extraction.method === 'ocr' ? 'OCR 识别' : '未识别到文字'
  const needsReview = Boolean(response && (response.extraction.truncated || response.result.category === '待人工确认' || response.result.category === '无法读取-待处理' || response.result.status.includes('待')))
  const editableCategory = response ? state.categories.some((category) => category.name === response.result.category) : false
  return <div className="rule-test-workspace">
    <Panel title="用真实发票验证分类结果">
      <div className="rule-test-entry">
        <section className="rule-test-upload" aria-labelledby="rule-test-upload-title">
          <div className="rule-test-section-heading"><span className="rule-test-section-icon"><FileUp aria-hidden="true" size={18} /></span><div><h3 id="rule-test-upload-title">上传测试发票</h3><p>支持文字型或扫描型 PDF，单个文件最大 15 MiB。</p></div></div>
          <FileInput accept="application/pdf,.pdf" className="rule-test-file-input" file={file} instruction="选择、拖拽或粘贴 PDF" label="PDF 发票" placeholder="尚未选择测试发票" onFileSelect={onFileSelect} />
          <div className="rule-test-upload-footer"><span>{testing ? '正在识别票面' : file ? <>已选择 <strong>{file.name}</strong></> : '尚未选择文件'}</span>{file && !testing && error && !response ? <Button icon={<FileSearch size={15} />} onClick={onRun}>重新识别</Button> : null}</div>
        </section>

        <aside className="rule-test-guidance" aria-label="测试说明"><h3>本次测试会检查</h3><ul><li><ScanText aria-hidden="true" size={16} /><span><strong>票面文字</strong><small>优先读取 PDF 原文，无有效文字时自动 OCR</small></span></li><li><FolderCheck aria-hidden="true" size={16} /><span><strong>当前分类规则</strong><small>按当前保存的分类文件夹和开票项目匹配</small></span></li><li><FileCheck2 aria-hidden="true" size={16} /><span><strong>分类依据</strong><small>展示命中关键词、置信度和候选分类</small></span></li></ul><p>文件名仅用于展示，不参与分类判断。</p></aside>
      </div>
    </Panel>

    {error ? <ErrorState message={error} /> : null}
    {testing ? <div className="rule-test-processing" aria-live="polite"><ScanText aria-hidden="true" size={18} /><div><strong>正在读取票面并匹配规则</strong><span>文字型 PDF 通常很快；扫描件需要更多识别时间。</span></div></div> : null}

    {response ? <article className={needsReview ? 'rule-test-result rule-test-result--attention' : 'rule-test-result'}>
      <header aria-live="polite" role="status"><span className="rule-test-result-icon">{needsReview ? <TriangleAlert aria-hidden="true" size={20} /> : <CheckCircle2 aria-hidden="true" size={20} />}</span><div><span>{needsReview ? '需要人工核对' : '建议归类'}</span><h3>{response.result.category}</h3><p>{response.result.reason}</p></div><div className="rule-test-result-status"><strong>{response.result.status}</strong><span>{response.result.confidence}置信度</span></div></header>
      <div className="rule-test-result-body">
        <section><h4>识别依据</h4><dl className="rule-test-facts"><div><dt>命中关键词</dt><dd>{response.result.matched_keywords.join('、') || '未命中'}</dd></div><div><dt>候选分类</dt><dd>{response.result.candidates.join('、') || '无'}</dd></div><div><dt>识别方式</dt><dd>{method}</dd></div><div><dt>识别范围</dt><dd>{response.extraction.pages_processed}/{response.extraction.pages_total} 页，{response.extraction.text_chars} 字{response.extraction.truncated ? '（仅处理前 3 页）' : ''}</dd></div></dl></section>
        <section className="rule-test-source"><div><h4>票面文字预览</h4><span>{method}</span></div><ScrollArea viewportClassName="trada-pre-viewport"><pre>{response.extracted_text_preview || '未识别到票面文字'}</pre></ScrollArea></section>
      </div>
      <footer className="rule-test-result-actions"><Button disabled={testing} onClick={onRun}>{testing ? '正在重新测试' : '使用当前文件重新测试'}</Button>{editableCategory ? <Button variant="primary" onClick={() => onEditRule(response.result.category)}>调整此分类规则</Button> : null}</footer>
    </article> : null}

    <section className="rule-test-reference"><div><h3>想确认具体规则？</h3><p>仅在需要排查关键词或用途调整时展开，不影响上方测试。</p></div><ReferenceTables state={state} /></section>
  </div>
}
