import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ArrowDown, ArrowUp, LogOut, Plus, Printer, Save, Tag, Trash2 } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button, IconButton } from '@trada/ui/controls'
import { CheckboxField, Field, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { Page, Panel } from '@trada/ui/surfaces'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from './api'
import { fieldText, kindNames, makeField, makeTemplate, pagePlan, validDate, type Catalog, type Kind, type LabelField, type Template } from './model'
import { LabelPreview } from './LabelPreview'
const loginHref = `${TRADA_LOGIN_PATH}?next=${encodeURIComponent('/trada/label/')}`
const switches = appSwitchOptionsFor('label')
const emptyCatalog: Catalog = { entities: [], contacts: [] }
export default function App() {
  const [template, setTemplate] = useState<Template>(makeTemplate), [version, setVersion] = useState(0)
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog), [catalogError, setCatalogError] = useState('')
  const [actor, setActor] = useState(''), [loading, setLoading] = useState(true), [authStatus, setAuthStatus] = useState(0)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const [collapsed, setCollapsed] = useState(false), [menuOpen, setMenuOpen] = useState(false), [loggingOut, setLoggingOut] = useState(false)
  const editRevision = useRef(0)
  const [printing, setPrinting] = useState(false)
  const [printAuthorized, setPrintAuthorized] = useState(false)
  const printAuthorizationRef = useRef(false)
  const [addKind, setAddKind] = useState<Kind>('custom'), [overflow, setOverflow] = useState(false)
  const sessionExpired = useIdleSessionGuard({ enabled: Boolean(actor) && !loggingOut, passAuthKeepAlive: api.refreshPassAuthSession, sessionExpiredEventName: SESSION_EXPIRED_EVENT })
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('view') !== 'editor') { params.set('view', 'editor'); window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`) }
    let active = true
    void api.bootstrap().then(async data => { if (!active) return; setActor(data.actor.displayName); const saved = await api.template(); if (!active) return; if (saved.template) setTemplate(saved.template); setVersion(saved.version) }).catch((cause: unknown) => { if (!active) return; if (cause instanceof ApiError && [401,403].includes(cause.status)) setAuthStatus(cause.status); else setError(cause instanceof Error ? cause.message : '加载失败') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])
  useEffect(() => { if (!actor) return; let active = true; void api.catalog().then(c => { if (active) setCatalog(c) }).catch((e: unknown) => { if (active) setCatalogError(e instanceof Error ? e.message : '资料加载失败') }); return () => { active = false } }, [actor])
  useEffect(() => { if (!dirty) return; const handler = (e: BeforeUnloadEvent) => { e.preventDefault() }; window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler) }, [dirty])
  useEffect(() => {
    const beforePrint = () => { if (!printAuthorizationRef.current) setPrintAuthorized(false) }
    const afterPrint = () => { printAuthorizationRef.current = false; setPrintAuthorized(false) }
    window.addEventListener('beforeprint', beforePrint)
    window.addEventListener('afterprint', afterPrint)
    return () => { window.removeEventListener('beforeprint', beforePrint); window.removeEventListener('afterprint', afterPrint) }
  }, [])
  const change = (next: Template) => { editRevision.current += 1; setTemplate(next); setDirty(true) }
  const updateField = (id: string, patch: Partial<LabelField>) => change({ ...template, fields: template.fields.map(f => f.id === id ? { ...f, ...patch } : f) })
  const plan = pagePlan(template.layout)
  const production = template.fields.find(f => f.kind === 'productionDate')?.value ?? ''
  const dateError = production && !validDate(production) ? '请填写有效的生产日期。' : template.fields.some(f => f.kind === 'expiry') && (template.expiry.mode === 'date' ? !validDate(template.expiry.date) || Boolean(production && template.expiry.date < production) : !Number.isInteger(template.expiry.amount) || template.expiry.amount < 1 || template.expiry.amount > 36500) ? '请检查有效期：到期日期不得早于生产日期，保质期须为 1–36500 的整数。' : ''
  const sourceError = template.fields.some(f => f.sourceId && !(f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId)) ? '已选资料不再可用或未能加载，请重新选择后打印。' : ''
  const staleSource = template.fields.some(f => f.sourceId && (f.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === f.sourceId && r.version !== f.sourceVersion))
  const printError = !template.fields.length ? '请至少添加一个字段。' : !plan.valid ? '尺寸或数量无效，当前标签无法放入 A4。' : dateError || sourceError || (staleSource ? 'Folio 资料已更新，请重新选择对应资料后打印。' : '') || (overflow ? '文字超出标签边框，请增大标签尺寸或减少内容。' : '')
  async function printLabels() {
    if (printError || printing) return
    const revision = editRevision.current
    printAuthorizationRef.current = false; setPrintAuthorized(false); setPrinting(true); setError('')
    try {
      const latest = await api.catalog()
      flushSync(() => setCatalog(latest))
      if (revision !== editRevision.current) throw new Error('内容已修改，请重新打印。')
      const invalid = template.fields.some(f => f.sourceId && !(f.kind === 'contact' ? latest.contacts : latest.entities).some(r => r.id === f.sourceId && r.version === f.sourceVersion))
      if (invalid) throw new Error('Folio 资料已变化，请更新所选资料后打印。')
      printAuthorizationRef.current = true
      flushSync(() => setPrintAuthorized(true))
      window.print()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '打印检查失败，请重试。') }
    finally { printAuthorizationRef.current = false; setPrintAuthorized(false); setPrinting(false) }
  }
  async function save() { const revision = editRevision.current; setBusy(true); setError(''); try { const result = await api.save(template, version); setVersion(result.version); if (revision === editRevision.current) setDirty(false); toast('默认模板已保存', 'success') } catch (e) { setError(e instanceof Error ? e.message : '保存失败') } finally { setBusy(false) } }
  async function logout() { setLoggingOut(true); try { await api.logout(); notifySessionRevoked(); window.location.assign(loginHref) } catch(e) { setError(e instanceof Error ? e.message : '退出失败') } finally { setLoggingOut(false) } }
  async function refreshCatalog() { try { setCatalog(await api.catalog()); setCatalogError('') } catch(e) { setCatalogError(e instanceof Error ? e.message : '资料加载失败') } }
  function move(index: number, direction: number) { const fields = [...template.fields]; [fields[index], fields[index + direction]] = [fields[index + direction], fields[index]]; change({ ...template, fields }) }
  function selectSource(field: LabelField, sourceId: string) { const record = (field.kind === 'contact' ? catalog.contacts : catalog.entities).find(r => r.id === sourceId); updateField(field.id, { sourceId: record?.id, sourceVersion: record?.version, value: record ? 'phone' in record ? `${record.name} ${record.phone}`.trim() : record.name : '' }) }
  if (loading) return <FullscreenState loading><LoadingState message="Label 正在加载" /></FullscreenState>
  if (authStatus === 403) return <AccessDeniedScreen eyebrow="样品标签" heading="尚未开通 Label" message="请联系平台管理员开通 Label 访问权限。" />
  if (authStatus === 401) return <FullscreenState><ErrorState message="请先登录 PassAuth。" action={<a href={loginHref}>前往登录</a>} /></FullscreenState>
  if (!actor) return <FullscreenState><ErrorState message={error || 'Label 加载失败'} action={<Button onClick={() => window.location.reload()}>重新加载</Button>} /></FullscreenState>
  const nav = <button type="button" className="label-nav" aria-current="page" onClick={() => setMenuOpen(false)}><Tag size={16} />样品标签</button>
  return <AppShell brand={{ title: 'Label', subtitle: '样品标签' }} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)} appSwitchOptions={switches} version={getAppReleaseVersion('label')} nav={nav} footer={<><strong>{actor}</strong><IconButton label="退出登录" icon={<LogOut size={15} />} onClick={() => void logout()} disabled={loggingOut} /></>} mobile={{ menuOpen, onToggleMenu: () => setMenuOpen(!menuOpen), menu: <>{nav}<MobileMenuLogoutAction onLogout={() => void logout()} disabled={loggingOut} /></> }} overlay={<SessionExpiredDialog open={sessionExpired} loginHref={loginHref} />}>
    <Page title="样品标签">
      <PageActions><span>{dirty ? '模板未保存' : ''}</span><Button icon={<Save size={15} />} disabled={busy || Boolean(dateError) || !plan.valid} onClick={() => void save()}>保存默认模板</Button><Button icon={<Printer size={15} />} variant="primary" disabled={Boolean(printError) || sessionExpired || printing} onClick={() => void printLabels()}>打印 A4</Button></PageActions>
      {error && <ErrorState message={error} />}
      <div className="label-workspace"><div className="label-editors">
        <Panel title="标签字段" titleHint="各字段可自由增删和排序。空白默认值保留空白；保存默认模板会保存当前内容、默认值和排版，下次打开自动载入。">
          {catalogError && <ErrorState message={catalogError} action={<Button onClick={() => void refreshCatalog()}>重试资料</Button>} />}
          <div className="label-fields">{template.fields.map((field, index) => <section className="label-field" key={field.id} aria-label={`${kindNames[field.kind]}字段`}>
            <div className="label-field-head"><strong>{kindNames[field.kind]}</strong><div className="label-field-actions"><IconButton label={`上移${field.label}`} icon={<ArrowUp size={14} />} disabled={index === 0} onClick={() => move(index,-1)} /><IconButton label={`下移${field.label}`} icon={<ArrowDown size={14} />} disabled={index === template.fields.length - 1} onClick={() => move(index,1)} /><Button variant="danger" icon={<Trash2 size={14} />} onClick={() => change({ ...template, fields: template.fields.filter(f => f.id !== field.id), expiry: field.kind === 'expiry' ? makeTemplate().expiry : template.expiry })}>删除字段</Button></div></div>
            <FormGrid onSubmit={e => e.preventDefault()}>
              <Field label="字段名称" value={field.label} maxLength={80} onChange={label => updateField(field.id,{label})} />
              {['company','manufacturer','contact'].includes(field.kind) ? <SelectField label={field.label} value={field.sourceId ?? ''} options={(field.kind === 'contact' ? catalog.contacts.map(r => ({ value: r.id, label: `${r.name} ${r.phone} · ${catalog.entities.find(e => e.id === r.entityId)?.name ?? ''}` })) : catalog.entities.filter(r => field.kind !== 'company' || r.usage.includes('我方主体')).map(r => ({value:r.id,label:r.name}))).concat(field.sourceId && !(field.kind === 'contact' ? catalog.contacts : catalog.entities).some(r => r.id === field.sourceId) ? [{value:field.sourceId,label:`${field.value}（不可用）`}] : [])} onChange={value => selectSource(field,value)} emptyLabel="留空" /> : field.kind === 'expiry' ? <><SelectField label="有效期方式" value={template.expiry.mode} sortOptions={false} options={[{value:'duration',label:'按保质期计算'},{value:'date',label:'直接填写到期日期'}]} onChange={mode => change({...template,expiry:{...template.expiry,mode:mode as 'duration'|'date'}})} />{template.expiry.mode === 'date' ? <Field label="到期日期" type="date" value={template.expiry.date} onChange={date => change({...template,expiry:{...template.expiry,date}})} /> : <><Field label="保质期" type="number" value={String(template.expiry.amount)} onChange={value => change({...template,expiry:{...template.expiry,amount:Number(value)}})} /><SelectField label="保质期单位" value={template.expiry.unit} sortOptions={false} options={[{value:'days',label:'天'},{value:'months',label:'个月'},{value:'years',label:'年'}]} onChange={unit => change({...template,expiry:{...template.expiry,unit:unit as Template['expiry']['unit']}})} /></>}</> : ['notes','custom'].includes(field.kind) ? <TextAreaField label={field.label} value={field.value} rows={2} maxLength={2000} onChange={value => updateField(field.id,{value})} /> : <Field label={field.label} value={field.value} type={field.kind === 'productionDate' ? 'date' : 'text'} maxLength={2000} onChange={value => updateField(field.id,{value})} />}
            </FormGrid>
            {['company','manufacturer','contact'].includes(field.kind) && field.sourceId && <Button onClick={() => selectSource(field,field.sourceId!)}>更新所选资料</Button>}
            {field.kind === 'expiry' ? <div className="label-field-summary">{fieldText(field,template)}</div> : <div className="label-default"><Field label={`${field.label}默认值`} value={field.defaultValue} type={field.kind === 'productionDate' ? 'date' : 'text'} maxLength={2000} readOnly={['company','manufacturer','contact'].includes(field.kind)} onChange={defaultValue => updateField(field.id,{defaultValue})} /><Button onClick={() => updateField(field.id,{defaultValue:field.value,defaultSourceId:field.sourceId,defaultSourceVersion:field.sourceVersion})}>设为默认</Button><Button onClick={() => updateField(field.id,{value:field.defaultValue,sourceId:field.defaultSourceId,sourceVersion:field.defaultSourceVersion})}>使用默认</Button></div>}
          </section>)}</div>
          <div className="label-add"><SelectField label="添加字段" value={addKind} options={(Object.keys(kindNames) as Kind[]).filter(k => k === 'custom' || !template.fields.some(f => f.kind === k)).map(k => ({value:k,label:kindNames[k]}))} onChange={value => setAddKind(value as Kind)} /><Button icon={<Plus size={15} />} disabled={template.fields.length >= 40 || !addKind || (addKind !== 'custom' && template.fields.some(f => f.kind === addKind))} onClick={() => change({...template,fields:[...template.fields,makeField(addKind)]})}>添加字段</Button></div>
        </Panel>
        <Panel title="A4 排版" titleHint="尺寸和边距单位为毫米。缩放会同时改变标签尺寸、文字及边框。按月或年计算有效期时，月底取目标月最后一天；打印时选择实际大小（100%）并关闭页眉页脚。">
          <FormGrid onSubmit={e => e.preventDefault()}>{([['width','标签宽度（mm）'],['height','标签高度（mm）'],['scale','整体缩放（%）'],['margin','纸张边距（mm）'],['gap','标签间距（mm）'],['copies','打印数量']] as const).map(([key,label]) => <Field key={key} label={label} type="number" value={String(template.layout[key])} disabled={key === 'copies' && template.layout.fillPage} onChange={value => change({...template,layout:{...template.layout,[key]:Number(value)}})} />)}</FormGrid>
          <CheckboxField label="密铺一页" checked={template.layout.fillPage} onCheckedChange={fillPage => change({...template,layout:{...template.layout,fillPage}})} /><CheckboxField label="A4 横向" checked={template.layout.landscape} onCheckedChange={landscape => change({...template,layout:{...template.layout,landscape}})} />
        </Panel>
      </div><div className="label-preview"><Panel title="打印预览" hint={plan.valid ? `${plan.columns} 列 × ${plan.rows} 行 · ${plan.total} 张 · ${plan.pages} 页` : undefined}>{printError && <ErrorState message={printError} />}<div className="label-preview-scroll"><LabelPreview template={template} onOverflow={setOverflow} /></div></Panel></div></div>
    </Page>
    {printAuthorized && !sessionExpired ? createPortal(<div className="label-print-root" data-print-authorized="true"><style>{`@page { size: A4 ${template.layout.landscape ? 'landscape' : 'portrait'}; margin: 0; }`}</style><LabelPreview template={template} print /></div>, document.body) : null}
  </AppShell>
}
