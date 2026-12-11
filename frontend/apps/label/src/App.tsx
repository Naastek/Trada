import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarUserMenu, SidebarUserMenuAction, AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { BookOpen, LogOut, Tag } from 'lucide-react'
import { type ManualDefaultTabKey } from '@trada/ui/visualManual'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard, useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { FOLIO_SESSION_EXPIRED_EVENT } from '../../../integrations/folioCatalog/api'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { api, ApiError, SESSION_EXPIRED_EVENT, takeLatestLabelEtags, toast } from './api'
import { LabelWorkspaceContent, type LabelFolioEditorState } from './LabelWorkspaceContent'
import { LabelManualPage } from './LabelManualPage'
import { contentDateError, labelContents, makeTemplate, templatePlan, type Catalog, type Kind, type LabelContent, type LabelField, type Template } from './model'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import { clearLabelSessionCache, readCachedLabelBootstrap, writeCachedLabelBootstrap } from './sessionDataCache'

const loginHref = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/label/')}`
const APP_BRAND = appBrandFor('label')
const switches = appSwitchOptionsFor('label')
const emptyCatalog: Catalog = { entities: [], contacts: [] }
type LabelView = 'editor' | 'manual'

function parseLabelView(raw: string | null): LabelView {
  return raw === 'manual' ? 'manual' : 'editor'
}

function parseManualTab(raw: string | null): ManualDefaultTabKey {
  if (raw === 'anatomy' || raw === 'rules') return raw
  return 'flow'
}

function viewFromLocation(): LabelView {
  return parseLabelView(new URLSearchParams(window.location.search).get('view'))
}

function manualTabFromLocation(): ManualDefaultTabKey {
  return parseManualTab(new URLSearchParams(window.location.search).get('manualTab'))
}

function syncLabelUrl(nextView: LabelView, nextManualTab: ManualDefaultTabKey) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', nextView)
  if (nextView === 'manual') params.set('manualTab', nextManualTab)
  else params.delete('manualTab')
  const nextUrl = `${window.location.pathname}?${params}${window.location.hash}`
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (nextUrl !== currentUrl) window.history.replaceState(window.history.state, '', nextUrl)
}

function sampleIndexFromLocation() {
  const value = Number(new URLSearchParams(window.location.search).get('sample') ?? '1')
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value - 1 : 0
}

export default function App() {
  const [shellSnapshot] = useState(() => readShellSessionSnapshot())
  const [initialCached] = useState(() => readCachedLabelBootstrap(shellSnapshot?.authUserId))
  const [authUserId, setAuthUserId] = useState<string | null>(() => initialCached?.actor.authUserId ?? shellSnapshot?.authUserId ?? null)
  const [template, setTemplate] = useState<Template>(() => initialCached?.template ?? makeTemplate())
  const [version, setVersion] = useState(() => initialCached?.version ?? 0)
  const catalogRequest = useRef({ value: 0 })
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [catalogLoaded, setCatalogLoaded] = useState(() => Boolean(initialCached?.catalog))
  const [catalog, setCatalog] = useState<Catalog>(() => initialCached?.catalog ?? emptyCatalog)
  const [catalogError, setCatalogError] = useState('')
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(() => initialCached?.actor.isPlatformAdmin === true)
  const [actor, setActor] = useState(() => initialCached?.actor.displayName ?? '')
  const [loading, setLoading] = useState(() => initialCached === null)
  const [authStatus, setAuthStatus] = useState(0)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const [collapsed, setCollapsed] = useState(true), [menuOpen, setMenuOpen] = useState(false), [loggingOut, setLoggingOut] = useState(false)
  const [view, setView] = useState<LabelView>(viewFromLocation)
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(manualTabFromLocation)
  const editRevision = useRef(0)
  const [printing, setPrinting] = useState(false)
  const [printAuthorized, setPrintAuthorized] = useState(false)
  const printAuthorizationRef = useRef(false)
  const printAttempt = useRef(0), printSessionAllowed = useRef(false)
  const [printRequestError, setPrintRequestError] = useState('')
  const [logoutError, setLogoutError] = useState('')
  const [addKind, setAddKind] = useState<Kind>('custom'), [overflow, setOverflow] = useState(false)
  const [activeIndex, setActiveIndex] = useState(sampleIndexFromLocation), [outputOpen, setOutputOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [mobilePane, setMobilePane] = useState<'split' | 'edit' | 'preview'>('split')
  const [folioEditor, setFolioEditor] = useState<LabelFolioEditorState | null>(null)
  const skipNextCloseRefresh = useRef(false)
  const [copyCount, setCopyCount] = useState('7')
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: !loading && Boolean(actor) && !loggingOut, passAuthKeepAlive: api.refreshPassAuthSession, sessionExpiredEventName: SESSION_EXPIRED_EVENT })
  useEffect(() => {
    const forwardFolioSessionExpired = () => { window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)) }
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
    return () => window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
  }, [])
  useLayoutEffect(() => { printSessionAllowed.current = Boolean(actor) && !sessionExpired && !loggingOut; return () => { printSessionAllowed.current = false } }, [actor, sessionExpired, loggingOut])
  useEffect(() => () => { printAttempt.current += 1 }, [])
  useEffect(() => {
    syncLabelUrl(view, manualTab)
  }, [view, manualTab])
  useEffect(() => {
    let active = true
    void api.bootstrap().then(async data => {
      if (!active) return
      setAuthUserId(data.actor.authUserId)
      setActor(data.actor.displayName)
      setIsPlatformAdmin(data.actor.isPlatformAdmin === true)
      writeShellSessionSnapshot({ authUserId: data.actor.authUserId, displayName: data.actor.displayName, isPlatformAdmin: data.actor.isPlatformAdmin === true })
      const saved = await api.template()
      if (!active) return
      const nextTemplate = saved.template
        ? { ...saved.template, fields: saved.template.fields.map(f => f.kind === 'title' && f.label === '标题' ? { ...f, label: '样品名称' } : f) }
        : null
      if (nextTemplate) setTemplate(nextTemplate)
      setVersion(saved.version)
      writeCachedLabelBootstrap(
        { actor: data.actor, template: nextTemplate, version: saved.version },
        takeLatestLabelEtags(),
      )
    }).catch((cause: unknown) => {
      if (!active) return
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        clearShellSessionSnapshot()
        clearLabelSessionCache()
        setAuthStatus(cause.status)
      } else if (!initialCached) setError((cause instanceof ApiError && cause.message) || '加载失败')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [initialCached])
  useEffect(() => {
    const sequence = catalogRequest.current
    const request = ++sequence.value
    if (!actor) return
    setCatalogBusy(true)
    void api.catalog().then(next => { if (request === sequence.value) { setCatalog(next); setCatalogError(''); setCatalogLoaded(true) } })
      .catch((error: unknown) => { if (request === sequence.value) { setCatalogError((error instanceof ApiError && error.message) || '资料加载失败'); setCatalogLoaded(true) } })
      .finally(() => { if (request === sequence.value) setCatalogBusy(false) })
    return () => { sequence.value++ }
  }, [actor])
  useUnsavedChangesGuard(dirty)
  useEffect(() => {
    const beforePrint = () => { if (!printAuthorizationRef.current) setPrintAuthorized(false) }
    const afterPrint = () => { printAuthorizationRef.current = false; setPrintAuthorized(false) }
    window.addEventListener('beforeprint', beforePrint)
    window.addEventListener('afterprint', afterPrint)
    return () => { window.removeEventListener('beforeprint', beforePrint); window.removeEventListener('afterprint', afterPrint) }
  }, [])
  const change = (next: Template) => { editRevision.current += 1; setTemplate(next); setDirty(true) }
  const allContents = [template, ...(template.additionalLabels ?? [])]
  useEffect(() => {
    if (loading) return
    const nextIndex = template.contentMode === 'different' && activeIndex < allContents.length ? activeIndex : 0
    if (nextIndex !== activeIndex) setActiveIndex(nextIndex)
    const params = new URLSearchParams(window.location.search)
    if (nextIndex === 0) params.delete('sample')
    else params.set('sample', String(nextIndex + 1))
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
  }, [loading, activeIndex, allContents.length, template.contentMode])
  useEffect(() => {
    const restore = () => {
      setView(viewFromLocation())
      setManualTab(manualTabFromLocation())
      setActiveIndex(sampleIndexFromLocation())
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  const current = allContents[activeIndex] ?? template
  const printedContents = labelContents(template)
  const printedFields = printedContents.flatMap(c => c.fields)
  const changeCurrent = (next: LabelContent) => {
    if (activeIndex === 0) change({ ...template, fields: next.fields, expiry: next.expiry })
    else change({ ...template, additionalLabels: template.additionalLabels?.map((c, i) => i === activeIndex - 1 ? { ...c, fields: next.fields, expiry: next.expiry } : c) })
  }
  const updateField = (id: string, patch: Partial<LabelField>) => changeCurrent({ ...current, fields: current.fields.map(f => f.id === id ? { ...f, ...patch } : f) })
  const plan = templatePlan(template)
  const dateError = printedContents.map(contentDateError).find(Boolean) ?? ''
  const saveDateError = allContents.some(c => contentDateError(c))
  const sourceError = catalogLoaded && !catalogBusy && printedFields.some(f => f.sourceId && !(f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId)) ? '已选资料不再可用或未能加载，请重新选择后打印。' : ''
  const staleSource = printedFields.some(f => f.sourceId && (f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId && r.version !== f.sourceVersion))
  const quantityError = !Number.isInteger(template.layout.copies) || template.layout.copies < 1 || template.layout.copies > 500 ? '打印数量须为 1–500 的整数。' : ''
  const printError = printedContents.some(c => !c.fields.length) ? '每份样品至少需要一个字段。' : quantityError || (template.layout.cropMarks && (template.layout.gap < 3 || template.layout.margin < 3) ? '显示裁切标记时，标签间距和四边留白均须至少 3 mm。' : '') || (!plan.valid ? '当前排版无法放入 A4，请减少行列或间距。' : dateError || sourceError || (staleSource ? '所选 Folio 资料已更新，请点击「更新所选资料」后重新打印。' : '') || (overflow ? '有标签文字超出边框，请在 A4 版式中减少行列、调小文字或精简内容。' : ''))
  function addSample(copy: boolean, count = 1) {
    if (!Number.isInteger(count) || count < 1 || allContents.length + count > 50) return
    const copies = Array.from({ length: count }, () => ({
      id: crypto.randomUUID(),
      fields: current.fields.map(f => copy ? { ...f } : { ...f, value: '', sourceId: undefined, sourceVersion: undefined }),
      expiry: copy ? { ...current.expiry } : makeTemplate().expiry,
    }))
    change({ ...template, additionalLabels: [...(template.additionalLabels ?? []), ...copies] })
    setActiveIndex(allContents.length)
  }
  function removeSample() {
    if (activeIndex === 0) {
      const [first, ...rest] = template.additionalLabels ?? []
      if (!first) return
      change({ ...template, fields: first.fields, expiry: first.expiry, additionalLabels: rest })
    } else change({ ...template, additionalLabels: template.additionalLabels?.filter((_, i) => i !== activeIndex - 1) })
    setActiveIndex(Math.max(0, activeIndex - 1)); setRemoveOpen(false)
  }
  function closeOutput() {
    printAttempt.current += 1
    printAuthorizationRef.current = false
    setPrintAuthorized(false); setPrinting(false); setOutputOpen(false); setPrintRequestError('')
  }
  async function printLabels() {
    if (printError || printing || !printSessionAllowed.current) return
    const attempt = ++printAttempt.current
    const revision = editRevision.current
    printAuthorizationRef.current = false; setPrintAuthorized(false); setPrinting(true); setPrintRequestError('')
    try {
      const latest = await api.catalog()
      if (attempt !== printAttempt.current) return
      flushSync(() => setCatalog(latest))
      if (!printSessionAllowed.current) { setPrintRequestError('登录已失效，请重新登录后打印。'); return }
      if (revision !== editRevision.current) { setPrintRequestError('内容已修改，请重新打印。'); return }
      const invalid = printedFields.some(f => f.sourceId && !(f.kind === 'contact' ? latest.contacts : latest.entities).some(r => r.id === f.sourceId && r.version === f.sourceVersion))
      if (invalid) { setPrintRequestError('所选 Folio 资料已更新，请点击「更新所选资料」后重新打印。'); return }
      await api.authorizePrint()
      if (!printSessionAllowed.current || attempt !== printAttempt.current || revision !== editRevision.current) return
      printAuthorizationRef.current = true
      flushSync(() => setPrintAuthorized(true))
      if (!printSessionAllowed.current || attempt !== printAttempt.current) return
      window.print()
    } catch (cause) { if (attempt === printAttempt.current) setPrintRequestError((cause instanceof ApiError && cause.message) || '打印检查失败，请重试。') }
    finally { if (attempt === printAttempt.current) { printAuthorizationRef.current = false; setPrintAuthorized(false); setPrinting(false) } }
  }
  async function save() { const revision = editRevision.current; setBusy(true); setError(''); try { const result = await api.save(template, version); setVersion(result.version); if (revision === editRevision.current) setDirty(false); if (authUserId) writeCachedLabelBootstrap({ actor: { authUserId, displayName: actor, isPlatformAdmin }, template, version: result.version, catalog }, { templateEtag: null }); toast('标签内容已保存', 'success') } catch (e) { setError((e instanceof ApiError && e.message) || '保存失败') } finally { setBusy(false) } }
  async function logout() {
    if (loggingOut) return
    setLoggingOut(true)
    setLogoutError('')
    try { await api.logout(); clearShellSessionSnapshot(); clearLabelSessionCache(); notifySessionRevoked(); window.location.assign(loginHref) }
    catch { setLogoutError('退出失败，请重试。') }
    finally { setLoggingOut(false) }
  }
  async function refreshCatalog(): Promise<Catalog | null> {
    const sequence = catalogRequest.current
    const request = ++sequence.value
    setCatalogBusy(true)
    try { const next = await api.catalog(); if (request === sequence.value) { setCatalog(next); setCatalogError(''); return next } return null }
    catch (error) { if (request === sequence.value) setCatalogError((error instanceof ApiError && error.message) || '资料加载失败'); return null }
    finally { if (request === sequence.value) setCatalogBusy(false) }
  }
  function move(index: number, direction: number) { const fields = [...current.fields]; [fields[index], fields[index + direction]] = [fields[index + direction], fields[index]]; changeCurrent({ ...current, fields }) }
  function selectSource(field: LabelField, sourceId: string) { const record = (field.kind === 'contact' ? catalog.contacts : catalog.entities).find(r => r.id === sourceId); updateField(field.id, { sourceId: record?.id, sourceVersion: record?.version, value: record ? 'phone' in record ? `${record.name} ${record.phone}`.trim() : record.name : '' }) }
  if (loading && !shellSnapshot) return <FullscreenState loading><LoadingState message="正在加载 Label…" /></FullscreenState>
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading="尚未开通 Label 访问权限" message="请联系系统管理员在 PassAuth（账号）开通 Label（标签）访问权限。" />
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="label" />
  if (!loading && !actor) return <FullscreenState><ErrorState message={error || 'Label 加载失败'} action={<Button onClick={() => window.location.reload()}>刷新页面</Button>} /></FullscreenState>
  const shellDisplayName = actor || shellSnapshot?.displayName || ''
  const shellAdmin = actor ? isPlatformAdmin : shellSnapshot?.isPlatformAdmin === true
  const shellAuthUserId = authUserId ?? shellSnapshot?.authUserId ?? null
  function selectView(nextView: LabelView) {
    setMenuOpen(false)
    setView(nextView)
    syncLabelUrl(nextView, manualTab)
  }
  function handleManualTabChange(nextTab: ManualDefaultTabKey) {
    setManualTab(nextTab)
    syncLabelUrl('manual', nextTab)
  }
  const navItems = (mobile = false) => (
    <>
      <button
        type="button"
        className={mobile
          ? `mobile-menu__item${view === 'editor' ? ' mobile-menu__item--active' : ''}`
          : `nav-item${view === 'editor' ? ' nav-item--active' : ''}`}
        aria-label="标签"
        title="标签"
        aria-current={view === 'editor' ? 'page' : undefined}
        onClick={() => selectView('editor')}
      >
        <Tag aria-hidden="true" size={16} />
        <span>标签</span>
      </button>
      <button
        type="button"
        className={mobile
          ? `mobile-menu__item${view === 'manual' ? ' mobile-menu__item--active' : ''}`
          : `nav-item${view === 'manual' ? ' nav-item--active' : ''}`}
        aria-label="操作指南"
        title="操作指南"
        aria-current={view === 'manual' ? 'page' : undefined}
        onClick={() => selectView('manual')}
      >
        <BookOpen aria-hidden="true" size={16} />
        <span>操作指南</span>
      </button>
    </>
  )
  return <AccountThemeProvider toastEventName="label:toast" authUserId={shellAuthUserId}><FeishuSettingsProvider key={shellDisplayName} disabled={loading || sessionExpired}><AppShell brand={APP_BRAND} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)} appSwitchOptions={switches} version={getAppReleaseVersion('label')} nav={<nav aria-label="Label 主导航" className="nav-list">{navItems()}</nav>} footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: shellDisplayName, role: shellAdmin ? '系统管理员' : '普通用户' }}>
<SidebarUserMenuAction label="退出登录" icon={<LogOut size={15} />} onClick={() => void logout()} disabled={loggingOut} />
</SidebarUserMenu>} mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen(!menuOpen), menu: <>{navItems(true)}
  <MobileMenuLogoutAction onLogout={() => void logout()} disabled={loggingOut} /></> }} overlay={<>{logoutError && !sessionExpired ? <ErrorState className="logout-error-banner" message={logoutError} action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>} /> : null}<SessionExpiredDialog open={sessionExpired} loginHref={loginHref} /></>}>
    {loading ? (
      <LoadingState variant="page" message="正在加载 Label…" />
    ) : (
      <>
        <div
          hidden={view !== 'editor'}
          aria-hidden={view !== 'editor' || undefined}
          style={view !== 'editor' ? { display: 'none' } : undefined}
        >
          <ContentRefreshTransition preserveScroll={false} transitionKey="editor">
            <LabelWorkspaceContent
              busy={busy}
              dirty={dirty}
              printing={printing}
              sessionExpired={sessionExpired}
              error={error}
              printError={printError}
              printRequestError={printRequestError}
              catalogBusy={catalogBusy}
              catalogError={catalogError}
              catalog={catalog}
              template={template}
              current={current}
              allContents={allContents}
              activeIndex={activeIndex}
              plan={plan}
              quantityError={quantityError}
              saveDateError={saveDateError}
              mobilePane={mobilePane}
              addKind={addKind}
              copyCount={copyCount}
              outputOpen={outputOpen}
              removeOpen={removeOpen}
              printAuthorized={printAuthorized}
              folioEditor={folioEditor}
              onSave={() => void save()}
              onOpenOutput={() => setOutputOpen(true)}
              onCloseOutput={closeOutput}
              onPrintLabels={() => void printLabels()}
              onSetMobilePane={setMobilePane}
              onSetOverflow={setOverflow}
              onSetActiveIndex={setActiveIndex}
              onChangeTemplate={change}
              onChangeCurrent={changeCurrent}
              onUpdateField={updateField}
              onMoveField={move}
              onSelectSource={selectSource}
              onAddSample={addSample}
              onRemoveSample={removeSample}
              onSetRemoveOpen={setRemoveOpen}
              onSetAddKind={setAddKind}
              onSetCopyCount={setCopyCount}
              onRefreshCatalog={refreshCatalog}
              onSetFolioEditor={setFolioEditor}
              onFolioEditorClose={() => {
                setFolioEditor(null)
                if (skipNextCloseRefresh.current) {
                  skipNextCloseRefresh.current = false
                  return
                }
                void refreshCatalog()
              }}
              onFolioEditorSaved={(record) => {
                skipNextCloseRefresh.current = true
                const targetFieldId = folioEditor?.targetFieldId
                const isCreate = !folioEditor?.recordId
                void refreshCatalog().then((latest) => {
                  if (!latest || !targetFieldId || !isCreate) return
                  const created = latest.entities.find((item) => item.id === record.id)
                  if (!created) return
                  const targetField = current.fields.find((field) => field.id === targetFieldId)
                  if (!targetField) return
                  if (targetField.kind === 'company' && !created.usage.includes('我方主体')) return
                  updateField(targetField.id, {
                    sourceId: created.id,
                    sourceVersion: created.version,
                    value: created.name,
                  })
                })
              }}
            />
          </ContentRefreshTransition>
        </div>
        {view === 'manual' ? (
          <ContentRefreshTransition preserveScroll={false} transitionKey="manual">
            <LabelManualPage
              activeTab={manualTab}
              onTabChange={handleManualTabChange}
              onNavigateEditor={() => selectView('editor')}
            />
          </ContentRefreshTransition>
        ) : null}
      </>
    )}
  </AppShell></FeishuSettingsProvider></AccountThemeProvider>
}
