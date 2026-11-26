import { ScrollArea } from '@trada/ui/scrollArea'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Copy, LogOut, Plus, Printer, Save, Tag, Trash2 } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { CheckboxField, Field, FormGrid, NumericField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import { ErrorState, FullscreenState, InlineStatus, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard, useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { FOLIO_SESSION_EXPIRED_EVENT, FolioRecordEditorModal } from '../../../integrations/folioCatalog'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { api, ApiError, SESSION_EXPIRED_EVENT, TOAST_EVENT, toast } from './api'
import { contentDateError, fieldText, kindNames, labelContents, makeField, makeTemplate, templatePlan, type Catalog, type Kind, type LabelContent, type LabelField, type Template } from './model'
import { LabelPreview } from './LabelPreview'
import { FieldActions } from './FieldActions'
import { SourceField } from './SourceField'
const loginHref = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/label/')}`
const APP_BRAND = appBrandFor('label')
const switches = appSwitchOptionsFor('label')
const borderOptions = [['solid','实线框'],['dashed','虚线框'],['dotted','点线框'],['double','双线框'],['none','无边框']] as const
const emptyCatalog: Catalog = { entities: [], contacts: [] }
function sampleIndexFromLocation() {
  const value = Number(new URLSearchParams(window.location.search).get('sample') ?? '1')
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value - 1 : 0
}

export default function App() {
  const [authUserId, setAuthUserId] = useState<string | null>(null)
  const [template, setTemplate] = useState<Template>(makeTemplate), [version, setVersion] = useState(0)
  const catalogRequest = useRef({ value: 0 })
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog), [catalogError, setCatalogError] = useState('')
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false)
  const [actor, setActor] = useState(''), [loading, setLoading] = useState(true), [authStatus, setAuthStatus] = useState(0)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const [collapsed, setCollapsed] = useState(true), [menuOpen, setMenuOpen] = useState(false), [loggingOut, setLoggingOut] = useState(false)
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
  const [folioEditor, setFolioEditor] = useState<{
    recordId: string | null
    initialFields?: Record<string, unknown>
    initialTab?: 'details' | 'contacts' | 'history'
    targetFieldId?: string
  } | null>(null)
  const skipNextCloseRefresh = useRef(false)
  const [copyCount, setCopyCount] = useState('7')
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: Boolean(actor) && !loggingOut, passAuthKeepAlive: api.refreshPassAuthSession, sessionExpiredEventName: SESSION_EXPIRED_EVENT })
  useEffect(() => {
    const forwardFolioSessionExpired = () => { window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)) }
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
    return () => window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
  }, [])
  useLayoutEffect(() => { printSessionAllowed.current = Boolean(actor) && !sessionExpired && !loggingOut; return () => { printSessionAllowed.current = false } }, [actor, sessionExpired, loggingOut])
  useEffect(() => () => { printAttempt.current += 1 }, [])
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('view') !== 'editor') { params.set('view', 'editor'); window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`) }
    let active = true
    void api.bootstrap().then(async data => { if (!active) return; setAuthUserId(data.actor.authUserId); setActor(data.actor.displayName); setIsPlatformAdmin(data.actor.isPlatformAdmin === true); const saved = await api.template(); if (!active) return; if (saved.template) setTemplate({...saved.template, fields:saved.template.fields.map(f => f.kind === 'title' && f.label === '标题' ? {...f,label:'样品名称'} : f)}); setVersion(saved.version) }).catch((cause: unknown) => { if (!active) return; if (cause instanceof ApiError && [401,403].includes(cause.status)) setAuthStatus(cause.status); else setError((cause instanceof ApiError && cause.message) || '加载失败') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    const sequence = catalogRequest.current
    const request = ++sequence.value
    if (!actor) return
    setCatalogBusy(true)
    void api.catalog().then(next => { if (request === sequence.value) { setCatalog(next); setCatalogError('') } })
      .catch((error: unknown) => { if (request === sequence.value) setCatalogError((error instanceof ApiError && error.message) || '资料加载失败') })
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
    const restore = () => setActiveIndex(sampleIndexFromLocation())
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
  const sourceError = printedFields.some(f => f.sourceId && !(f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId)) ? '已选资料不再可用或未能加载，请重新选择后打印。' : ''
  const staleSource = printedFields.some(f => f.sourceId && (f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId && r.version !== f.sourceVersion))
  const quantityError = !Number.isInteger(template.layout.copies) || template.layout.copies < 1 || template.layout.copies > 500 ? '打印数量须为 1–500 的整数。' : ''
  const printError = printedContents.some(c => !c.fields.length) ? '每份样品至少需要一个字段。' : quantityError || (template.layout.cropMarks && (template.layout.gap < 3 || template.layout.margin < 3) ? '显示裁切标记时，标签间距和四边留白均须至少 3 mm。' : '') || (!plan.valid ? '当前排版无法放入 A4，请减少行列或间距。' : dateError || sourceError || (staleSource ? 'Folio 资料已更新，请重新选择对应资料后打印。' : '') || (overflow ? '有标签文字超出边框，请在 A4 版式中减少行列、调小文字或精简内容。' : ''))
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
      if (invalid) { setPrintRequestError('Folio 资料已变化，请更新所选资料后打印。'); return }
      await api.authorizePrint()
      if (!printSessionAllowed.current || attempt !== printAttempt.current || revision !== editRevision.current) return
      printAuthorizationRef.current = true
      flushSync(() => setPrintAuthorized(true))
      if (!printSessionAllowed.current || attempt !== printAttempt.current) return
      window.print()
    } catch (cause) { if (attempt === printAttempt.current) setPrintRequestError((cause instanceof ApiError && cause.message) || '打印检查失败，请重试。') }
    finally { if (attempt === printAttempt.current) { printAuthorizationRef.current = false; setPrintAuthorized(false); setPrinting(false) } }
  }
  async function save() { const revision = editRevision.current; setBusy(true); setError(''); try { const result = await api.save(template, version); setVersion(result.version); if (revision === editRevision.current) setDirty(false); toast('标签内容已保存', 'success') } catch (e) { setError((e instanceof ApiError && e.message) || '保存失败') } finally { setBusy(false) } }
  async function logout() {
    if (loggingOut) return
    setLoggingOut(true)
    setLogoutError('')
    try { await api.logout(); notifySessionRevoked(); window.location.assign(loginHref) }
    catch { setLogoutError('退出失败，请重试。') }
    finally { setLoggingOut(false) }
  }
  async function refreshCatalog(): Promise<Catalog | null> {
    const sequence = catalogRequest.current
    const request = ++sequence.value
    setCatalogBusy(true)
    try { const next = await api.catalog(); if (request === sequence.value) { setCatalog(next); setCatalogError(''); return next } return null }
    catch(error) { if (request === sequence.value) setCatalogError((error instanceof ApiError && error.message) || '资料加载失败'); return null }
    finally { if (request === sequence.value) setCatalogBusy(false) }
  }
  function move(index: number, direction: number) { const fields = [...current.fields]; [fields[index], fields[index + direction]] = [fields[index + direction], fields[index]]; changeCurrent({ ...current, fields }) }
  function selectSource(field: LabelField, sourceId: string) { const record = (field.kind === 'contact' ? catalog.contacts : catalog.entities).find(r => r.id === sourceId); updateField(field.id, { sourceId: record?.id, sourceVersion: record?.version, value: record ? 'phone' in record ? `${record.name} ${record.phone}`.trim() : record.name : '' }) }
  if (loading) return <FullscreenState loading><LoadingState message="Label 正在加载" /></FullscreenState>
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading="尚未开通 Label" message="请联系平台管理员开通 Label 访问权限。" />
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="label" />
  if (!actor) return <FullscreenState><ErrorState message={error || 'Label 加载失败'} action={<Button onClick={() => window.location.reload()}>重新加载</Button>} /></FullscreenState>
  const navItem = (mobile = false) => <button type="button" className={mobile ? 'mobile-menu__item mobile-menu__item--active' : 'nav-item nav-item--active'} aria-label="样品标签" title="样品标签" aria-current="page" onClick={() => setMenuOpen(false)}><Tag size={16} /><span>样品标签</span></button>
  return <AccountThemeProvider toastEventName="label:toast" authUserId={authUserId}><FeishuSettingsProvider key={actor} disabled={sessionExpired}><AppShell brand={APP_BRAND} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)} appSwitchOptions={switches} version={getAppReleaseVersion('label')} nav={<nav aria-label="Label 主导航" className="nav-list">{navItem()}</nav>} footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: actor, role: isPlatformAdmin ? '管理员' : '普通用户' }}>
<SidebarUserMenuAction label="退出登录" icon={<LogOut size={15} />} onClick={() => void logout()} disabled={loggingOut} />
</SidebarUserMenu>} mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen(!menuOpen), menu: <>{navItem(true)}
  <MobileMenuLogoutAction onLogout={() => void logout()} disabled={loggingOut} /></> }} overlay={<>{logoutError && !sessionExpired ? <ErrorState className="logout-error-banner" message={logoutError} action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>} /> : null}<SessionExpiredDialog open={sessionExpired} loginHref={loginHref} /></>}>
    <Page title="Label 画布编辑台" className="label-page" action={<PageActions>{busy ? <InlineStatus status="saving" message="正在保存…" /> : dirty ? <InlineStatus status="idle" message="未保存" /> : null}<Button icon={<Save size={15} />} disabled={busy || saveDateError || !plan.valid} onClick={() => void save()} loading={busy}>保存</Button><Button icon={<Printer size={15} />} variant="primary" disabled={sessionExpired || printing} onClick={() => setOutputOpen(true)}>打印 / PDF</Button></PageActions>}>
      {error && <ErrorState message={error} />}
      <section className="label-layout-toolbar" aria-label="A4 版式">
          <div className="label-layout-grid"><FormGrid onSubmit={e => e.preventDefault()}>
            <SelectField label="方向" value={template.layout.landscape ? 'landscape' : 'portrait'} sortOptions={false} options={[{value:'portrait',label:'纵向'},{value:'landscape',label:'横向'}]} onChange={value => change({...template,layout:{...template.layout,landscape:value === 'landscape'}})} />
            <NumericField allowNegative={false} integer label={template.layout.columns === undefined ? "标签缩放（%）" : "文字大小（%）"} suffix="%" value={template.layout.scale} onChange={() => undefined} onValueChange={num => { if (num !== null) change({...template,layout:{...template.layout,scale:num}}) }} />

            {([['columns','列数','列'],['rows','行数','行']] as const).map(([key,label,unit]) => <NumericField key={key} allowNegative={false} integer label={label} suffix={unit} value={template.layout[key] ?? plan[key]} onChange={() => undefined} onValueChange={num => { if (num !== null) change({...template,layout:{...template.layout,columns:template.layout.columns ?? plan.columns,rows:template.layout.rows ?? plan.rows,[key]:num}}) }} />)}
            {([['margin','四边留白（mm）'],['gap','标签间距（mm）']] as const).map(([key,label]) => <NumericField key={key} allowNegative={false} label={label} suffix="mm" value={template.layout[key]} onChange={() => undefined} onValueChange={num => { if (num !== null) change({...template,layout:{...template.layout,[key]:num}}) }} />)}
          <SelectField label="标签边框" value={template.layout.border ?? 'solid'} sortOptions={false} options={borderOptions.map(([value,label]) => ({value,label}))} onChange={border => change({...template,layout:{...template.layout,border:border as Template['layout']['border']}})} />
          </FormGrid></div>
          <div className="label-cutting-settings">
            <CheckboxField label="圆角边框" checked={template.layout.rounded ?? false} disabled={template.layout.border === 'none'} onCheckedChange={rounded => change({...template,layout:{...template.layout,rounded}})} />
            <CheckboxField label="显示裁切参考线" checked={template.layout.cropMarks ?? false} onCheckedChange={cropMarks => change({...template,layout:{...template.layout,cropMarks}})} />
            {template.layout.gap < 3 && <p>当前间距不足 3 mm，裁切空间较窄。</p>}
            {(template.layout.gap < 3 || template.layout.margin < 3) && <Button onClick={() => change({...template,layout:{...template.layout,gap:Math.max(3,template.layout.gap),margin:Math.max(3,template.layout.margin)}})}>留出裁切空间</Button>}
          </div>
          <Button onClick={() => change({...template,layout:{...template.layout,margin:10,gap:3,scale:100}})}>恢复默认留白与文字</Button>
          {template.layout.columns === undefined && <p>{`旧版固定尺寸：${(template.layout.width * template.layout.scale / 100).toFixed(1)} × ${(template.layout.height * template.layout.scale / 100).toFixed(1)} mm；修改行列后按 A4 等分。`}</p>}
      </section>
      <div className="label-mobile-pane-bar">
        <SegmentedControl ariaLabel="窄屏视图切换" mode="group" options={[{ value: 'split', label: '上下同览' }, { value: 'edit', label: '仅编辑' }, { value: 'preview', label: '仅预览' }]} value={mobilePane} onChange={setMobilePane} />
      </div>
      <div className="label-workspace" data-mobile-pane={mobilePane}>
        <section className="label-preview" aria-label="打印预览">
          {printError && <ErrorState message={printError} />}
          <LabelPreview template={template} onOverflow={setOverflow} activeIndex={activeIndex} onSelect={setActiveIndex} />
          <div className="label-canvas-footer">
            <span>{plan.previewValid ? `${plan.total} 张，${plan.pages} 页` : ''}</span>
          </div>
        </section>
        <ScrollArea as="section" className="label-editors-scroll-area" viewportClassName="label-editors" aria-label="当前样品编辑">

          <SegmentedControl ariaLabel="标签内容模式" className="label-modes" mode="group" options={[{ value: 'different', label: '每张不同' }, { value: 'same', label: '相同内容密铺' }]} value={template.contentMode ?? 'same'} onChange={mode => { change({...template,contentMode:mode,layout:mode === 'different' && quantityError ? {...template.layout,copies:1} : template.layout}); setActiveIndex(0) }} />
          <ContentRefreshTransition preserveScroll transitionKey={template.contentMode ?? 'same'}>
            {(template.contentMode ?? 'same') === 'same' ? <><CheckboxField label="密铺一页" checked={template.layout.fillPage} onCheckedChange={fillPage => change({...template,layout:{...template.layout,fillPage,copies:fillPage && quantityError ? 1 : template.layout.copies}})} />{!template.layout.fillPage && <NumericField allowNegative={false} integer label="打印数量" suffix="张" value={template.layout.copies} onChange={() => undefined} onValueChange={num => { if (num !== null) change({...template,layout:{...template.layout,copies:num}}) }} />}</> : null}
            {template.contentMode === 'different' && <div className="label-samples">
              <SelectField label="当前样品" value={String(activeIndex)} sortOptions={false} options={allContents.map((c,i) => ({value:String(i),label:`${i + 1}. ${c.fields.find(f => f.kind === 'title')?.value || '未命名样品'}`}))} onChange={value => setActiveIndex(Number(value))} />
              <div className="label-sample-actions"><Button icon={<Plus size={14} />} disabled={allContents.length >= 50} onClick={() => addSample(false)}>新增样品</Button><Button aria-label="复制当前样品" icon={<Copy size={14} />} disabled={allContents.length >= 50} onClick={() => addSample(true)}>复制</Button><Button variant="danger" aria-label="删除当前样品" icon={<Trash2 size={14} />} disabled={allContents.length <= 1} onClick={() => setRemoveOpen(true)}>删除</Button></div>

            </div>}
          </ContentRefreshTransition>

          <div className="label-sample-actions"><Button loading={catalogBusy} disabled={printing} onClick={() => void refreshCatalog()}>刷新主体和联系人</Button><Button icon={<Plus size={14} />} disabled={printing} onClick={() => setFolioEditor({ recordId: null })}>新建主体</Button></div>
          {catalogError && <ErrorState message={catalogError} action={<Button onClick={() => void refreshCatalog()}>重试资料</Button>} />}
          <div className="label-field-columns" aria-hidden="true"><span>字段</span><span>内容</span></div>
          <div className="label-fields">{current.fields.map((field,index) => {
            const linkedSampleEntityId = field.kind === 'contact' && !field.sourceId
              ? current.fields.find(f => (f.kind === 'company' || f.kind === 'manufacturer') && f.sourceId && catalog.entities.some(e => e.id === f.sourceId))?.sourceId
              : undefined
            return <section className={`label-field${field.kind === 'expiry' ? '' : ' label-field--simple'}`} key={field.id} aria-label={`${kindNames[field.kind]}字段`}>
            <div className="label-field-head"><Field label={`${kindNames[field.kind]}字段名称`} value={field.label} maxLength={80} onChange={label => updateField(field.id,{label})} /></div>
            <FormGrid onSubmit={e => e.preventDefault()}>
              {['company','manufacturer','contact'].includes(field.kind) ? <SourceField label={field.label} value={field.value} sourceId={field.sourceId} onChange={value => updateField(field.id,{value,sourceId:undefined,sourceVersion:undefined})} options={(field.kind === 'contact' ? catalog.contacts.map(r => ({ value: r.id, label: `${catalog.entities.find(e => e.id === r.entityId)?.code?.trim() || '待补号'}，${r.name}${r.role ? `（${r.role}）` : ''} ${r.phone}，${catalog.entities.find(e => e.id === r.entityId)?.name ?? ''}` })) : catalog.entities.filter(r => field.kind !== 'company' || r.usage.includes('我方主体')).map(r => ({value:r.id,label:`${r.code?.trim() || '待补号'}，${r.name}`}))).concat(field.sourceId && !(field.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === field.sourceId) ? [{value:field.sourceId,label:`${field.value}（不可用）`}] : [])} onSelect={value => selectSource(field,value)} /> : field.kind === 'expiry' ? <><SelectField label="有效期方式" value={current.expiry.mode} sortOptions={false} options={[{value:'duration',label:'按保质期计算'},{value:'date',label:'直接填写到期日期'}]} onChange={mode => changeCurrent({...current,expiry:{...current.expiry,mode:mode as 'duration'|'date'}})} />{current.expiry.mode === 'date' ? <Field label="到期日期" type="date" value={current.expiry.date} onChange={date => changeCurrent({...current,expiry:{...current.expiry,date}})} /> : <><NumericField allowNegative={false} integer label="保质期" value={current.expiry.amount} onChange={() => undefined} onValueChange={num => { if (num !== null) changeCurrent({...current,expiry:{...current.expiry,amount:num}}) }} /><SelectField label="保质期单位" value={current.expiry.unit} sortOptions={false} options={[{value:'days',label:'天'},{value:'months',label:'个月'},{value:'years',label:'年'}]} onChange={unit => changeCurrent({...current,expiry:{...current.expiry,unit:unit as Template['expiry']['unit']}})} /></>}</> : ['notes','custom'].includes(field.kind) ? <TextAreaField label={field.label} value={field.value} rows={1} maxLength={2000} onChange={value => updateField(field.id,{value})} /> : <Field label={field.label} value={field.value} type={field.kind === 'productionDate' ? 'date' : 'text'} maxLength={2000} onChange={value => updateField(field.id,{value})} />}
            </FormGrid>
            <FieldActions label={field.label} first={index === 0} last={index === current.fields.length - 1} onMove={direction => move(index,direction)} onRemove={() => changeCurrent({...current,fields:current.fields.filter(f => f.id !== field.id),expiry:field.kind === 'expiry' ? makeTemplate().expiry : current.expiry})} />
            {['company','manufacturer','contact'].includes(field.kind) && field.sourceId ? (() => { const entityId = field.kind === 'contact' ? catalog.contacts.find(row => row.id === field.sourceId)?.entityId : field.sourceId; const entity = catalog.entities.find(row => row.id === entityId); return <span className="label-field-summary">{field.kind === 'contact' ? '所属主体 Folio 编号' : 'Folio 资料编号'}：{entity?.code?.trim() || (entity ? '待补号' : '资料读取失败')}{entity ? <> <TextAction disabled={printing} onClick={() => setFolioEditor({ recordId: entity.id, initialTab: field.kind === 'contact' ? 'contacts' : 'details', targetFieldId: field.id })}>{field.kind === 'contact' ? '维护联系人' : '维护资料'}</TextAction></> : null}</span> })() : null}
            {field.kind === 'company' && !field.sourceId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => setFolioEditor({ recordId: null, initialFields: { 主体用途: ['我方主体'] }, targetFieldId: field.id })}>新建我方主体</TextAction></span> : null}
            {field.kind === 'manufacturer' && !field.sourceId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => setFolioEditor({ recordId: null, initialFields: { 主体用途: ['往来主体'], 往来角色: ['供应商'] }, targetFieldId: field.id })}>新建生产商</TextAction></span> : null}
            {linkedSampleEntityId ? <span className="label-field-summary"><TextAction disabled={printing} onClick={() => setFolioEditor({ recordId: linkedSampleEntityId, initialTab: 'contacts', targetFieldId: field.id })}>维护主体联系人</TextAction></span> : null}
            {['company','manufacturer','contact'].includes(field.kind) && field.sourceId && (field.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === field.sourceId && r.version !== field.sourceVersion) && <Button onClick={() => selectSource(field,field.sourceId!)}>更新所选资料</Button>}
            {field.kind === 'expiry' && current.expiry.mode === 'duration' && <div className="label-field-summary">{fieldText(field,current)}</div>}
          </section>
          })}</div>
        <div className="label-add"><SelectField label="添加字段" value={addKind} options={(Object.keys(kindNames) as Kind[]).filter(k => k === 'custom' || !current.fields.some(f => f.kind === k)).map(k => ({value:k,label:kindNames[k]}))} onChange={value => setAddKind(value as Kind)} /><Button icon={<Plus size={15} />} disabled={current.fields.length >= 40 || !addKind || (addKind !== 'custom' && current.fields.some(f => f.kind === addKind))} onClick={() => { changeCurrent({...current,fields:[...current.fields,makeField(addKind)]}); setAddKind('custom') }}>添加字段</Button></div>

          {template.contentMode === 'different' && <section className="label-copy-section" aria-label="复制当前内容"><strong>复制当前内容</strong>
            <div className="label-batch"><NumericField allowNegative={false} integer label="新增份数" suffix="份" value={copyCount} onChange={setCopyCount} /><Button icon={<Copy size={14} />} disabled={!Number.isInteger(Number(copyCount)) || Number(copyCount) < 1 || allContents.length + Number(copyCount) > 50} onClick={() => addSample(true, Number(copyCount))}>批量复制当前样品</Button></div>
          </section>}
        </ScrollArea>
      </div>
    </Page>
    <Modal mobilePresentation="sheet" title="打印 / PDF" open={outputOpen} onClose={closeOutput}>
      <Panel title="输出确认">
        <p>{`A4 ${template.layout.landscape ? '横向' : '纵向'}，${plan.columns} 列 × ${plan.rows} 行，${plan.total} 张，${plan.pages} 页`}</p>
        <p>{`四边留白 ${template.layout.margin} mm，间距 ${template.layout.gap} mm，${borderOptions.find(([value]) => value === (template.layout.border ?? 'solid'))?.[1]}${template.layout.border !== 'none' && template.layout.rounded ? '，圆角' : ''}，不打印裁切参考线`}</p>
        <p>系统打印请选择 A4、实际大小（100%），不叠加页边距，并关闭页眉页脚。选择“另存为 PDF”可保存文件。</p>
      </Panel>
      {printError && <ErrorState message={printError} />}
      {printRequestError && <ErrorState message={printRequestError} />}
      <ModalActions><Button onClick={closeOutput}>返回编辑</Button><Button variant="primary" icon={<Printer size={15} />} disabled={Boolean(printError) || printing || sessionExpired} onClick={() => void printLabels()}>打印 / 另存 PDF</Button></ModalActions>
    </Modal>
    <Modal title="删除当前样品" open={removeOpen} onClose={() => setRemoveOpen(false)}><p>将移除样品 {activeIndex + 1} 的内容，其余样品保留。</p><ModalActions><Button onClick={() => setRemoveOpen(false)}>取消</Button><Button variant="danger" onClick={removeSample}>删除样品</Button></ModalActions></Modal>
    <FolioRecordEditorModal
      open={Boolean(folioEditor)}
      catalogKey="entities"
      recordId={folioEditor?.recordId ?? null}
      initialFields={folioEditor?.initialFields}
      initialTab={folioEditor?.initialTab}
      toastEventName={TOAST_EVENT}
      onClose={() => {
        setFolioEditor(null)
        if (skipNextCloseRefresh.current) {
          skipNextCloseRefresh.current = false
          return
        }
        void refreshCatalog()
      }}
      onSaved={(record) => {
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
    {printAuthorized && !sessionExpired ? createPortal(<div className="label-print-root" data-print-authorized="true"><style>{`@page { size: A4 ${template.layout.landscape ? 'landscape' : 'portrait'}; margin: 0; }`}</style><LabelPreview template={template} print /></div>, document.body) : null}
  </AppShell></FeishuSettingsProvider></AccountThemeProvider>
}
