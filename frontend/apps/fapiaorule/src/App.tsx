import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, FileJson, FileSearch, History, Inbox, LogOut, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { Field, FileInput, FormActions, FormGrid, NativeSelectField, TextAreaField } from '@trada/ui/form'
import { AppShell } from '@trada/ui/shell'
import { useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { deleteCategory, downloadRules, fetchAudit, fetchPassAuthAccount, fetchState, importRules, refreshPassAuthSession, resetBuiltInOverride, revokePassAuthSession, saveCategory, SESSION_EXPIRED_EVENT, testRules, type AuditEntry, type RuleCategory, type StatePayload, type TestResult } from './api/client'
import { ItemTypeBoard } from './components/ItemTypeBoard'
import { Workbench } from './components/Workbench'

type View = 'workbench' | 'rules' | 'test' | 'audit'
type Editor = { category: RuleCategory | null; name: string; form: string; note: string }
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('fapiaorule')
const NAV = [{ view: 'workbench' as const, label: '报销工作台', icon: Inbox }, { view: 'rules' as const, label: '规则维护', icon: FileJson }, { view: 'test' as const, label: '规则测试', icon: FileSearch }, { view: 'audit' as const, label: '变更记录', icon: History }]
const FORM_OPTIONS = ['费用报销', '费用报销单', '付款申请', '自定义'].map((value) => ({ value, label: value }))
const ACTIVE_BATCH_STORAGE_KEY = 'fapiaorule:active-batch-id'
const emptyEditor = (): Editor => ({ category: null, name: '', form: '费用报销', note: '' })
function viewTitle(view: View) { return NAV.find((item) => item.view === view)?.label ?? '报销工作台' }
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }
function formatTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format(date) }
function noteSummary(value?: string) { return value?.trim() || '-' }
function activeBatchStorageKey(authUserId: string) { return `${ACTIVE_BATCH_STORAGE_KEY}:${authUserId}` }
function savedActiveBatchId(authUserId: string) { try { return window.localStorage.getItem(activeBatchStorageKey(authUserId)) } catch { return null } }

export default function App() {
  const [view, setView] = useState<View>('workbench')
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null)
  const [authUserId, setAuthUserId] = useState<string | null>(null)
  const [state, setState] = useState<StatePayload | null>(null)
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [editorError, setEditorError] = useState('')
  const [saving, setSaving] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [filename, setFilename] = useState('')
  const [testText, setTestText] = useState('')
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [testError, setTestError] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()

  const loadState = useCallback(async () => {
    setLoading(true); setError('')
    try { setState(await fetchState()); setNeedsLogin(false) }
    catch (cause) { const message = errorMessage(cause, 'Fapiao 加载失败'); setNeedsLogin(message.includes('登录 PassAuth')); setError(message.includes('登录 PassAuth') ? '' : message) }
    finally { setLoading(false) }
  }, [])
  const loadBootstrap = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const [nextState, session] = await Promise.all([fetchState(), fetchPassAuthAccount()])
      if (!session.account) {
        setState(null); setAuthUserId(null); setActiveBatchId(null); setNeedsLogin(true)
        return
      }
      setState(nextState)
      setNeedsLogin(false)
      setAuthUserId(session.account.id)
      setActiveBatchId(savedActiveBatchId(session.account.id))
      try { window.localStorage.removeItem(ACTIVE_BATCH_STORAGE_KEY) } catch { /* Legacy shared batch selections are intentionally ignored. */ }
    } catch (cause) {
      const message = errorMessage(cause, 'Fapiao 加载失败')
      setNeedsLogin(message.includes('登录 PassAuth'))
      setError(message.includes('登录 PassAuth') ? '' : message)
    } finally { setLoading(false) }
  }, [])
  const loadAudit = useCallback(async () => {
    setAuditLoading(true); setAuditError('')
    try { setAudit((await fetchAudit()).audit) }
    catch (cause) { setAudit([]); setAuditError(errorMessage(cause, '变更记录加载失败')) }
    finally { setAuditLoading(false) }
  }, [])
  useEffect(() => { void loadBootstrap() }, [loadBootstrap])
  useEffect(() => { if (view === 'audit' && state) void loadAudit() }, [state, view, loadAudit])
  const sessionExpired = useIdleSessionGuard({ enabled: Boolean(state) && !needsLogin && !loggingOut, keepAlive: fetchState, passAuthKeepAlive: refreshPassAuthSession, sessionExpiredEventName: SESSION_EXPIRED_EVENT })
  const categories = useMemo(() => state?.categories ?? [], [state])
  const selectActiveBatch = useCallback((batchId: string | null) => {
    setActiveBatchId(batchId)
    if (!authUserId) return
    try {
      const storageKey = activeBatchStorageKey(authUserId)
      if (batchId) window.localStorage.setItem(storageKey, batchId)
      else window.localStorage.removeItem(storageKey)
    } catch { /* Batch selection is still kept for the current page session. */ }
  }, [authUserId])

  function openEditor(category?: RuleCategory) { setEditorError(''); setEditor(category ? { category, name: category.name, form: category.form, note: category.note ?? '' } : emptyEditor()) }
  async function saveEditor() {
    if (!editor) return
    setSaving(true); setEditorError('')
    try { await saveCategory({ name: editor.name, ...(editor.category ? { original_name: editor.category.name } : {}), form: editor.form, note: editor.note }); setEditor(null); await loadState() }
    catch (cause) { setEditorError(errorMessage(cause, '保存规则失败')) }
    finally { setSaving(false) }
  }
  async function removeCategory(category: RuleCategory) {
    if (!(await confirm({ title: '删除自定义分类', message: `确定删除“${category.name}”吗？此操作不可恢复。`, confirmLabel: '删除' }))) return
    try { await deleteCategory(category.name); await loadState() } catch (cause) { setError(errorMessage(cause, '删除规则失败')) }
  }
  async function resetCategoryOverride(category: RuleCategory) {
    if (!(await confirm({ title: '恢复制度默认', message: `确定恢复“${category.name}”的制度默认规则吗？当前覆盖内容将被清除。`, confirmLabel: '恢复默认', confirmVariant: 'primary' }))) return
    try { await resetBuiltInOverride(category.name); await loadState() } catch (cause) { setError(errorMessage(cause, '恢复制度默认失败')) }
  }
  async function startImport() {
    if (!importFile || !(await confirm({ title: '导入自定义规则', message: '导入将替换当前全部自定义规则；制度基础规则不会被修改。', impact: ['请确认文件来源和内容无误。'], confirmLabel: '确认导入' }))) return
    setSaving(true); setError('')
    try { await importRules(importFile); setImportFile(null); await loadState() } catch (cause) { setError(errorMessage(cause, '导入规则失败')) } finally { setSaving(false) }
  }
  async function exportRules(kind: 'custom' | 'effective') {
    try { const blob = await downloadRules(kind); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = kind === 'custom' ? '自定义规则.json' : '当前有效规则.json'; link.click(); URL.revokeObjectURL(url) } catch (cause) { setError(errorMessage(cause, '导出规则失败')) }
  }
  async function runTest() { setTestError(''); setTestResult(null); try { setTestResult((await testRules({ filename, text: testText })).result) } catch (cause) { setTestError(errorMessage(cause, '规则测试失败')) } }
  async function logout() { setLoggingOut(true); setLogoutError(''); try { await revokePassAuthSession(); window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.fapiaorule}`) } catch (cause) { setLogoutError(`退出失败：${errorMessage(cause, '请重试。')}`) } finally { setLoggingOut(false) } }

  if (needsLogin) return <PassAuthRedirectScreen eyebrow="发票" module="fapiaorule" />
  if (loading) return <main className="loading-screen"><LoadingState message="Fapiao 正在加载..." /></main>
  if (!state) return <main className="loading-screen"><ErrorState message={error || 'Fapiao 加载失败'} action={<Button onClick={() => void loadBootstrap()}>重试</Button>} /></main>
  return <AppShell
    collapsed={sidebarCollapsed} onToggleCollapsed={() => setSidebarCollapsed((value) => !value)} brand={{ title: 'Fapiao', subtitle: '发票' }} appSwitchOptions={APP_SWITCH_OPTIONS}
    nav={<nav aria-label="Fapiao 主导航" className="nav-list">{NAV.map(({ view: target, label, icon: Icon }) => <button aria-current={view === target ? 'page' : undefined} className={view === target ? 'nav-item nav-item--active' : 'nav-item'} key={target} type="button" onClick={() => setView(target)}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{label}</span></button>)}</nav>}
    footer={<><div><strong>已登录账号</strong><span>共享工具</span></div><IconButton disabled={loggingOut} icon={<LogOut size={15} />} label="退出到登录页" light={false} onClick={() => void logout()} /></>}
    mobile={{ menuOpen: mobileMenuOpen, onToggleMenu: () => setMobileMenuOpen((value) => !value), subtitle: viewTitle(view), menu: <>{NAV.map(({ view: target, label, icon: Icon }) => <button aria-current={view === target ? 'page' : undefined} className={view === target ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'} key={target} type="button" onClick={() => { setView(target); setMobileMenuOpen(false) }}><Icon aria-hidden="true" size={16} /><span>{label}</span></button>)}{APP_SWITCH_OPTIONS.map((option) => <a aria-current={option.current ? 'page' : undefined} aria-label={`${option.label} ${option.description}`} className="mobile-menu__item" href={option.href} key={option.key} onClick={option.current ? (event) => event.preventDefault() : undefined}><span>{option.label}</span><strong>{option.description}</strong></a>)}</> }}
    overlay={<>
      {logoutError && !sessionExpired ? (
        <ErrorState className="logout-error-banner" message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} />
      ) : null}
      {confirmDialog}
      <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.fapiaorule}`} />
    </>}
  >
    <Page title={viewTitle(view)} action={view === 'rules' ? <div className="rule-toolbar"><Button icon={<Download size={15} />} onClick={() => void exportRules('custom')}>导出自定义规则</Button><Button icon={<Download size={15} />} onClick={() => void exportRules('effective')}>导出当前有效规则</Button><FileInput accept="application/json,.json" buttonLabel="选择规则文件" file={importFile} label="导入自定义规则" placeholder="尚未选择 JSON 文件" onFileSelect={setImportFile} /><Button disabled={!importFile || saving} onClick={() => void startImport()}>确认导入</Button><Button icon={<Plus size={15} />} variant="primary" onClick={() => openEditor()}>新建自定义分类</Button></div> : undefined}>
      {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      {view === 'workbench' ? <Workbench activeBatchId={activeBatchId} categories={categories.map((category) => category.name)} onActiveBatchChange={selectActiveBatch} onRefresh={loadState} /> : null}
      {view === 'rules' ? <div className="stack"><Panel title="当前有效分类" hint={`共 ${categories.length} 项`}><div className="table-wrap"><table><thead><tr><th>名称</th><th>来源</th><th>报销单据 form</th><th>备注摘要</th><th aria-label="操作" /></tr></thead><tbody>{categories.map((category) => <tr key={category.name}><td><button className="row-link" type="button" onClick={() => openEditor(category)}>{category.name}</button></td><td><span className={category.is_custom ? 'badge badge--custom' : 'badge'}>{category.is_custom ? '自定义' : '制度'}</span></td><td>{category.form}</td><td>{noteSummary(category.note)}</td><td><div className="row-actions"><TextAction icon={<Pencil size={14} />} onClick={() => openEditor(category)}>编辑</TextAction>{!category.is_custom && category.overridden ? <TextAction icon={<RotateCcw size={14} />} onClick={() => void resetCategoryOverride(category)}>恢复制度默认</TextAction> : null}{category.is_custom ? <TextAction danger icon={<Trash2 size={14} />} onClick={() => void removeCategory(category)}>删除</TextAction> : null}</div></td></tr>)}</tbody></table></div>{categories.length === 0 ? <EmptyState message="暂无可用规则。" /> : null}</Panel><Panel title="默认规则看板" hint={`共 ${state.item_types.length} 个开票项目`}><ItemTypeBoard categories={categories} itemTypes={state.item_types} onItemTypesChange={(update) => setState((current) => current ? { ...current, item_types: typeof update === 'function' ? update(current.item_types) : update } : current)} onRefresh={loadState} /></Panel></div> : null}
      {view === 'test' ? <div className="stack"><Panel title="规则测试"><FormGrid variant="default"><Field label="文件名（可选）" value={filename} onChange={setFilename} placeholder="例如：出租车发票.pdf" /><TextAreaField label="发票文本" value={testText} onChange={setTestText} rows={7} placeholder="粘贴 OCR 或发票文本" /></FormGrid><FormActions><Button icon={<FileSearch size={15} />} variant="primary" onClick={() => void runTest()}>开始测试</Button></FormActions>{testError ? <ErrorState message={testError} /> : null}</Panel>{testResult ? <Panel title="分类结果"><dl className="result-grid"><div><dt>分类结果</dt><dd>{testResult.category}</dd></div><div><dt>状态</dt><dd>{testResult.status}</dd></div><div><dt>置信度</dt><dd>{testResult.confidence}</dd></div><div><dt>命中关键词</dt><dd>{testResult.matched_keywords.join('、') || '-'}</dd></div><div><dt>候选分类</dt><dd>{testResult.candidates.join('、') || '-'}</dd></div><div><dt>原因</dt><dd>{testResult.reason}</dd></div></dl></Panel> : null}<Panel title="高级规则详情"><ReferenceTables state={state} /></Panel></div> : null}
      {view === 'audit' ? <Panel title="变更记录" hint="最多显示最近 200 条">{auditLoading ? <LoadingState message="变更记录正在加载..." /> : auditError ? <ErrorState message={auditError} action={<Button onClick={() => void loadAudit()}>重试</Button>} /> : <><div className="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>分类</th><th>摘要</th></tr></thead><tbody>{audit.map((entry) => <tr key={entry.id}><td>{formatTime(entry.when)}</td><td>{entry.who.displayName || entry.who.authUserId}</td><td>{entry.action}</td><td>{entry.categoryName ?? '-'}</td><td>{entry.summary}</td></tr>)}</tbody></table></div>{audit.length === 0 ? <EmptyState message="暂无变更记录。" /> : null}</>}</Panel> : null}
    </Page>
    <Modal className="rule-editor-modal" open={Boolean(editor)} title={editor?.category ? `编辑规则：${editor.category.name}` : '新建自定义分类'} onClose={() => setEditor(null)}>
      {editor ? <>{editorError ? <ErrorState message={editorError} /> : null}<FormGrid variant="default"><Field id="rule-name" label="分类名称" readOnly={Boolean(editor.category && !editor.category.is_custom)} value={editor.name} onChange={(value) => setEditor({ ...editor, name: value })} /><NativeSelectField label="报销单据 form" options={FORM_OPTIONS} value={editor.form} onChange={(value) => setEditor({ ...editor, form: value })} /><Field label="备注" value={editor.note} onChange={(value) => setEditor({ ...editor, note: value })} /></FormGrid><ModalActions align="end"><Button disabled={saving} icon={<Save size={15} />} variant="primary" onClick={() => void saveEditor()}>保存规则</Button><Button onClick={() => setEditor(null)}>取消</Button></ModalActions></> : null}
    </Modal>
  </AppShell>
}

function ReferenceTables({ state }: { state: StatePayload }) { return <details className="advanced-rule-details"><summary>查看项目类型和上下文规则</summary><div className="reference-tables"><table><caption>item_types</caption><thead><tr><th>项目类型</th><th>默认分类</th><th>关键词</th><th>上下文判断</th></tr></thead><tbody>{state.item_types.map((itemType) => <tr key={itemType.key}><td>{itemType.key}</td><td>{itemType.default_category}</td><td>{itemType.keywords.join('、') || '-'}</td><td>{itemType.context_sensitive ? '需要' : '不需要'}</td></tr>)}</tbody></table><table><caption>context_resolvers</caption><thead><tr><th>关键词</th><th>分类</th></tr></thead><tbody>{state.context_resolvers.map((rule) => <tr key={rule.category}><td>{rule.keywords.join('、')}</td><td>{rule.category}</td></tr>)}</tbody></table></div></details> }
