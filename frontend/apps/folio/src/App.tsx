import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, Building2, FilePlus2, Files, LogOut, Package, Pencil, RefreshCw, Save, Server, UsersRound, Warehouse } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { Field, FileInput, FormGrid, SearchField, SelectField } from '@trada/ui/form'
import { FloatingToolbar } from '@trada/ui/floating'
import { FeishuMark, SyncStatusBar, SyncStatusReadout } from '@trada/ui/syncStatus'
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from '@trada/ui/deletionNotices'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { createToastDispatcher } from '@trada/ui/toast'
import { ApiError, FOLIO_SESSION_EXPIRED_EVENT, folioApi, type Attachment, type Bootstrap, type Catalog, type CatalogField, type FolioRecord, type ProjectionStatus, type SyncConflict, type UncertainRecord } from './api'

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('folio')
const TOAST_EVENT = 'folio:toast'
const toast = createToastDispatcher(TOAST_EVENT)
const CATALOG_ICONS = { groups: UsersRound, entities: Building2, products: Package, skus: Boxes, locations: Warehouse } as const
type View = string
type Draft = Record<string, unknown>
type Revision = { recordId: string; version: number; fields: Record<string, unknown>; externalId: string | null; source: string; actorAuthUserId: string; createdAt: string }
const emptyFor = (field: CatalogField): unknown => field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect' ? [] : null
const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const isGeneratedSkuName = (catalog: Catalog, field: CatalogField) => catalog.key === 'skus' && field.name === '规格名称'
const SKU_PACKAGING_FIELDS = new Set(['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'])
function normalizedFields(catalog: Catalog, draft: Draft) { const errors: Record<string, string> = {}; const fields = Object.fromEntries(catalog.fields.filter((field) => !field.derived && !isGeneratedSkuName(catalog, field)).map((field) => { const value = draft[field.name]; if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') return [field.name, Array.isArray(value) ? value : []]; if (field.type === 'number') { const raw = String(value ?? '').trim(); if (!raw) return [field.name, null]; if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw))) { errors[field.name] = '请输入有效数字。'; return [field.name, null] }; return [field.name, Number(raw)] } if (typeof value === 'string') return [field.name, value.trim() || null]; return [field.name, value ?? null] })); return { fields, errors } }

function urlView(catalogs: Catalog[]): View {
  const requested = new URLSearchParams(window.location.search).get('view') ?? new URLSearchParams(window.location.search).get('kind')
  return requested && catalogs.some((item) => item.key === requested) ? requested : catalogs[0]?.key ?? 'groups'
}
function updateLocation(view: string, record?: string | null) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', view); params.delete('kind'); params.delete('action')
  if (record) params.set('record', record); else params.delete('record')
  window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
}
function recordName(record: FolioRecord, catalog?: Catalog) {
  const value = record.fields[catalog?.nameField ?? '']
  return typeof value === 'string' && value.trim() ? value : '未命名资料'
}
function recordOptionLabel(record: FolioRecord, catalog: Catalog | undefined, catalogs: Catalog[], records: FolioRecord[]) {
  const name = recordName(record, catalog)
  if (catalog?.key !== 'skus') return name
  const productField = catalog.fields.find((field) => field.type === 'link' && field.target === 'products')
  const linkedProducts = productField ? record.fields[productField.name] : null
  const productId = Array.isArray(linkedProducts) && typeof linkedProducts[0] === 'string' ? linkedProducts[0] : null
  const product = productId ? records.find((item) => item.id === productId) : undefined
  const productCatalog = catalogs.find((item) => item.key === 'products')
  const productName = product ? recordName(product, productCatalog) : null
  return productName ? `${productName} · ${name}` : name
}
function fieldText(value: unknown) { return Array.isArray(value) ? value.length ? value.map(String).slice(0, 2).join('；') + (value.length > 2 ? ` 等 ${value.length} 项` : '') : '—' : value == null || value === '' ? '—' : String(value) }
function quantityWithUnit(quantity: unknown, unit: unknown) { return quantity == null || quantity === '' ? '—' : `${fieldText(quantity)}${unit == null || unit === '' ? '' : ` ${fieldText(unit)}`}` }
function isInactive(fields: Draft) { return fields['资料状态'] === '停用' }
function syncStatusLabel(status: FolioRecord['syncStatus']) { return ({ pending: '待同步', synced: '已同步', conflict: '冲突', error: '异常', missing: '来源缺失', uncertain: '待确认' })[status] }
function sourceAppLabel(app: string) { return ({ formdesk: '制单台', stoka: '进销存', richer: '管理会计' })[app] ?? '业务应用' }
function sourceTableLabel(table: string) { return ({ customers: '客户', service_companies: '服务主体', upstream_companies: '上游主体', products: '产品', warehouses: '仓库', customer_groups: '客户集团', own_entities: '自有主体', parties: '往来主体' })[table] ?? '资料' }
function sourceFieldLabel(field: string) { return ({ name: '名称', shortName: '简称', officialName: '正式名称', aliasName: '别名', specification: '规格', customerName: '客户名称', productName: '产品名称', productFamily: '产品系列', warehouseName: '仓库名称', receiverAddress: '收货地址', region: '区域', taxId: '税号' })[field] ?? '资料字段' }
function revisionTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '时间待确认' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(date) }
function syncTime(value: string | null | undefined) {
  const date = value ? new Date(value) : null
  if (!date || !Number.isFinite(date.getTime())) return '时间待确认'
  const options = { timeZone: 'Asia/Shanghai' } as const
  const day = date.toLocaleDateString('en-CA', options)
  const today = new Date().toLocaleDateString('en-CA', options)
  const time = date.toLocaleTimeString('en-GB', { ...options, hour: '2-digit', minute: '2-digit' })
  return day === today ? time : `${day} ${time}`
}

type SyncReadout = { label: string; value: string; detail: string; failed: boolean }
function successfulRun(status: string | null | undefined) { return status === 'completed' || status === 'success' || status === 'succeeded' }
function sourceReadout(sync: Bootstrap['sync']): SyncReadout {
  if (!sync.configured) return { label: '飞书资料同步尚未配置', value: '未配置', detail: '飞书资料同步尚未配置。', failed: false }
  if (sync.running) return { label: '飞书资料同步正在运行', value: '运行中', detail: '飞书资料同步正在运行。', failed: false }
  if (sync.lastRun?.status === 'failed') return { label: '飞书资料同步失败', value: '失败', detail: `最近一次失败：${sync.lastRun.error ?? '请重试。'}`, failed: true }
  if (sync.lastRun && successfulRun(sync.lastRun.status)) {
    const time = syncTime(sync.lastRun.finishedAt)
    return { label: `飞书资料最近成功 ${time}`, value: time, detail: `飞书资料同步最近成功：${time}。`, failed: false }
  }
  return { label: '飞书资料同步尚无成功记录', value: '无记录', detail: sync.lastRun ? '飞书资料同步状态待确认。' : '飞书资料同步尚无成功记录。', failed: false }
}
function projectionReadout(projection: ProjectionStatus | null): SyncReadout {
  if (!projection) return { label: '应用资料更新状态未加载', value: '待确认', detail: '应用资料更新状态正在加载。', failed: false }
  if (!projection.configured) return { label: '应用资料更新尚未配置', value: '未配置', detail: '应用资料更新尚未配置。', failed: false }
  if (projection.running) return { label: '应用资料正在更新', value: '运行中', detail: '应用资料正在更新。', failed: false }
  if (projection.lastRun?.status === 'failed') return { label: '应用资料更新失败', value: '失败', detail: `最近一次失败：${projection.lastRun.error ?? '请核对。'}`, failed: true }
  if (projection.lastRun && successfulRun(projection.lastRun.status)) {
    const time = syncTime(projection.lastRun.finishedAt)
    return { label: `应用资料更新最近成功 ${time}`, value: time, detail: `应用资料更新最近成功：${time}。`, failed: false }
  }
  return { label: '应用资料更新尚无成功记录', value: '无记录', detail: projection.lastRun ? '应用资料更新状态待确认。' : '应用资料更新尚无成功记录。', failed: false }
}

function FeishuSyncReadout({ sync, projection }: { sync: Bootstrap['sync']; projection: ProjectionStatus | null }) {
  const source = sourceReadout(sync)
  const projectionState = projectionReadout(projection)
  return <FloatingToolbar align="start" bare label="同步状态">
    <SyncStatusBar label="同步状态读数">
      <span role="status"><SyncStatusReadout icon={<Server size={16} aria-hidden="true" />} label={projectionState.label} value={projectionState.value} detail={projectionState.detail} tone={projectionState.failed ? 'danger' : 'default'} /></span>
      <span role="status"><SyncStatusReadout icon={<FeishuMark />} label={source.label} value={source.value} detail={source.detail} tone={source.failed ? 'danger' : 'default'} /></span>
    </SyncStatusBar>
  </FloatingToolbar>
}

export default function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null); const [error, setError] = useState(''); const [authStatus, setAuthStatus] = useState<number | null>(null)
  const [view, setView] = useState<View>('groups'); const [selected, setSelected] = useState<FolioRecord | null>(null); const [draft, setDraft] = useState<Draft>({}); const [saving, setSaving] = useState(false); const [uploading, setUploading] = useState(false); const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}); const [dirty, setDirty] = useState(false); const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(false); const [menuOpen, setMenuOpen] = useState(false); const [logoutError, setLogoutError] = useState(''); const [loggingOut, setLoggingOut] = useState(false); const [conflicts, setConflicts] = useState<SyncConflict[]>([]); const [uncertain, setUncertain] = useState<UncertainRecord | null>(null); const [history, setHistory] = useState<Revision[] | null>(null); const [historyRevision, setHistoryRevision] = useState<number | null>(null); const [historyLoading, setHistoryLoading] = useState(false); const [projection, setProjection] = useState<ProjectionStatus | null>(null); const [projectionError, setProjectionError] = useState('')
  const initialLocationHandled = useRef(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const sessionExpired = useIdleSessionGuard({ enabled: Boolean(boot?.actor.authUserId) && !loggingOut, passAuthKeepAlive: folioApi.refreshPassAuthSession, sessionExpiredEventName: FOLIO_SESSION_EXPIRED_EVENT })
  const embedded = new URLSearchParams(window.location.search).get('embed') === '1'
  const catalog = boot?.catalogs.find((item) => item.key === view) ?? boot?.catalogs[0]
  const availableRecords = useMemo(() => boot?.records.filter((record) => record.availability !== 'archived') ?? [], [boot])
  const records = useMemo(() => availableRecords.filter((record) => record.kind === view), [availableRecords, view])
  const visibleRecords = useMemo(() => { const needle = query.trim().toLocaleLowerCase(); if (!needle) return records; return records.filter((record) => [record.code, recordOptionLabel(record, catalog, boot?.catalogs ?? [], boot?.records ?? []), record.fields['简称']].some((value) => String(value ?? '').toLocaleLowerCase().includes(needle))) }, [boot?.catalogs, boot?.records, catalog, query, records])
  async function load() { setError(''); try { const data = await folioApi.bootstrap(); setBoot(data); setProjection(data.sync.projection ?? null); setView(urlView(data.catalogs)); setConflicts(data.sync.conflicts ?? []); if (data.actor.isPlatformAdmin && data.sync.projection) void loadProjection() } catch (cause) { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setAuthStatus(cause.status); else setError('资料加载失败，请重试。') } }
  // The bootstrap request is intentionally made once when this application mounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [])
  useEffect(() => { if (!dirty) return; const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }; window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler) }, [dirty])
  useEffect(() => { if (!boot || initialLocationHandled.current) return; initialLocationHandled.current = true; const params = new URLSearchParams(window.location.search); const requestedView = params.get('view') ?? params.get('kind'); const resolvedView = urlView(boot.catalogs); const requested = params.get('record'); const sourceApp = params.get('sourceApp'); const sourceTable = params.get('sourceTable'); const sourceId = params.get('sourceId'); const sourceKind = params.get('sourceKind'); const action = params.get('action'); if (requested) { const record = boot.records.find((item) => item.id === requested && boot.catalogs.some((catalog) => catalog.key === item.kind)); if (record) openRecord(record); else updateLocation(resolvedView, null) } else if (sourceApp && sourceTable && sourceId) { void folioApi.source(sourceApp, sourceTable, sourceId, sourceKind).then(({ record }) => { setView(record.kind); updateLocation(record.kind, record.id); openRecord(record) }).catch((cause: unknown) => setError(cause instanceof ApiError && cause.status === 404 ? '未找到对应的资料记录。' : '资料定位失败，请重试。')) } else if (action === 'create' && boot.actor.canEdit) { const target = boot.catalogs.find((item) => item.key === resolvedView); if (target) beginCreate(target) } else if (requestedView !== resolvedView) updateLocation(resolvedView) // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot])
  function openRecord(record: FolioRecord) { if (saving || uploading) return; setSelected(record); setDraft(structuredClone(record.fields)); setFieldErrors({}); setDirty(false); setHistory(null); setHistoryRevision(null); updateLocation(record.kind, record.id) }
  function beginCreate(target: Catalog) { setView(target.key); setSelected(null); setDraft(Object.fromEntries(target.fields.map((field) => [field.name, emptyFor(field)]))); setFieldErrors({}); setDirty(false); setHistory(null); updateLocation(target.key) }
  function createRecord() { if (!catalog || saving || uploading) return; beginCreate(catalog) }
  async function abandon() { if (saving || uploading) return false; if (dirty && !(await confirm({ title: '放弃未保存修改', message: '当前修改尚未保存。', impact: ['放弃后，本次修改不会保留。'], confirmLabel: '放弃修改' }))) return false; setSelected(null); setDraft({}); setFieldErrors({}); setHistory(null); setHistoryRevision(null); setDirty(false); updateLocation(view); return true }
  async function chooseView(next: View) { if (!(await abandon())) return; setView(next); setQuery(''); setMenuOpen(false); updateLocation(next) }
  function updateDraft(name: string, value: unknown) { setDraft((current) => ({ ...current, [name]: value })); setFieldErrors((current) => { if (!current[name]) return current; const remaining = { ...current }; delete remaining[name]; return remaining }); setDirty(true) }
  async function addFiles(field: CatalogField, files: File[]) { if (uploading) return; const uploaded: Attachment[] = []; setUploading(true); const id = toast('正在上传附件', 'loading', { durationMs: null }); try { for (const file of files) uploaded.push((await folioApi.upload(file)).attachment); setDraft((current) => ({ ...current, [field.name]: [...(current[field.name] as Attachment[] ?? []), ...uploaded] })); setDirty(true); if (id) toast.update(id, '附件已上传', 'success') } catch { if (id) toast.update(id, '附件上传失败，请重试。', 'error') } finally { setUploading(false) } }
  async function save() { if (!catalog || saving || uploading) return; const normalized = normalizedFields(catalog, draft); setFieldErrors(normalized.errors); if (Object.keys(normalized.errors).length) return; setSaving(true); try { const fields = normalized.fields; let confirmDeactivate = false; if (selected && isInactive(fields) && !isInactive(selected.fields)) { const impact = await folioApi.impact(selected.kind, selected.id); if (impact.references.length && !(await confirm({ title: '确认停用资料', message: `该资料仍被 ${impact.references.length} 条记录引用。`, impact: impact.references.slice(0, 5).map((row) => `${row.code} ${row.label}`), confirmLabel: '确认停用' }))) return; confirmDeactivate = true }; const result = selected ? await folioApi.update(catalog.key, selected.id, fields, selected.version, confirmDeactivate) : await folioApi.create(catalog.key, fields); setBoot((current) => current ? { ...current, records: [result.record, ...current.records.filter((item) => item.id !== result.record.id)] } : current); setSelected(result.record); setDraft(structuredClone(result.record.fields)); setFieldErrors({}); setDirty(false); updateLocation(catalog.key, result.record.id); toast(result.projection && (result.projection.status !== 'succeeded' || result.projection.conflicts) ? '资料已保存，应用同步未完成，请查看同步状态。' : '资料已保存', result.projection && (result.projection.status !== 'succeeded' || result.projection.conflicts) ? 'error' : 'success') } catch (cause) { setError(cause instanceof ApiError && cause.status === 409 ? cause.message : '保存失败，请检查输入后重试。') } finally { setSaving(false) } }
  async function loadProjection() { try { setProjectionError(''); const [status, conflicts] = await Promise.all([folioApi.projection(), folioApi.projectionConflicts()]); setProjection({ ...status, conflicts: conflicts.conflicts }) } catch (cause) { setProjection(null); if (!(cause instanceof ApiError && cause.status === 503)) setProjectionError(cause instanceof ApiError ? cause.message : '应用同步状态加载失败。') } }
  async function runSync() { const id = toast('正在同步资料', 'loading', { durationMs: null }); let received = false; try { const result = await folioApi.runSync(); received = true; const reported = result.running ? await folioApi.sync() : result; const refreshed = await folioApi.bootstrap(); const status = refreshed.sync; setConflicts(status.conflicts); setBoot(refreshed); setProjection(status.projection ?? null); if (refreshed.actor.isPlatformAdmin && status.projection) void loadProjection(); if (id) toast.update(id, status.lastRun?.status === 'failed' ? `同步失败：${status.lastRun.error ?? '请重试。'}` : reported.running || status.running ? '同步仍在进行，请稍后刷新。' : status.counts.conflict || status.counts.missing || status.counts.uncertain ? '同步完成，仍有待处理资料。' : '同步完成', status.lastRun?.status === 'failed' ? 'error' : 'success') } catch { if (id) toast.update(id, received ? '同步结果已返回，但资料刷新失败，请刷新后查看。' : '同步未完成，请重试。', 'error') } }
  async function resolve(conflict: SyncConflict, choice: 'local' | 'external') { try { const result = await folioApi.resolveConflict(conflict.id, conflict.version, choice); setConflicts(result.sync?.conflicts ?? conflicts.filter((item) => item.id !== conflict.id)); toast('冲突已处理', 'success'); void load() } catch (cause) { setError(cause instanceof ApiError && cause.status === 409 ? '该冲突已发生变化，请刷新后重试。' : '冲突处理失败，请重试。') } }
  async function resolveUncertain(externalId: string) { if (!uncertain) return; try { await folioApi.resolveUncertain(uncertain.record.id, uncertain.record.version, externalId); setUncertain(null); void load() } catch { setError('核对结果保存失败，请重试。') } }
  async function resolveProjection(conflict: NonNullable<ProjectionStatus>['conflicts'][number], choice: 'folio' | 'source') { try { await folioApi.resolveProjectionConflict(conflict, choice); toast(choice === 'folio' ? '已采用 Folio 当前值' : '已采用来源当前值', 'success'); await Promise.all([loadProjection(), load()]) } catch (cause) { setProjectionError(cause instanceof ApiError && cause.status === 409 ? cause.message : cause instanceof ApiError ? cause.message : '投影冲突处理失败，请重试。') } }
  function referenceValue(field: CatalogField, value: unknown) { if (field.type !== 'link' || !Array.isArray(value)) return fieldText(value); const target = boot?.catalogs.find((item) => item.key === field.target); const labels = value.map((id) => { const record = boot?.records.find((item) => item.id === id && item.kind === field.target); return record ? recordOptionLabel(record, target, boot?.catalogs ?? [], boot?.records ?? []) : '关联资料已失效' }); return !labels.length ? '—' : `${labels.slice(0, 2).join('；')}${labels.length > 2 ? ` 等 ${labels.length} 项` : ''}` }
  async function loadHistory() { if (!selected || historyLoading) return; setHistoryLoading(true); try { const result = await folioApi.history(selected.kind, selected.id); setHistory(result.revisions); setHistoryRevision(null) } catch { setError('修改记录加载失败，请重试。') } finally { setHistoryLoading(false) } }
  async function logout() { setLoggingOut(true); setLogoutError(''); try { await folioApi.logout(); notifySessionRevoked(); window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`) } catch { setLogoutError('退出失败，请重试。') } finally { setLoggingOut(false) } }
  if (!boot && !error && !authStatus) return <FullscreenState loading><LoadingState message="资料中心正在加载" /></FullscreenState>
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow="资料中心" module="folio" />
  if (authStatus === 403) return <AccessDeniedScreen eyebrow="资料中心" heading="尚未开通资料中心" message="请联系平台管理员开通资料中心访问权限。" />
  if (!boot) return <FullscreenState><ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /></FullscreenState>
  const skuCatalog = catalog?.key === 'skus'
  const tableFields = catalog?.fields.filter((field) => field.type !== 'attachment').slice(0, 6) ?? []
  const navigation = (mobile: boolean) => <nav aria-label="资料类别" className="folio-nav">{boot.catalogs.map((item) => {
    const Icon = CATALOG_ICONS[item.key as keyof typeof CATALOG_ICONS] ?? Files
    const active = view === item.key
    const className = mobile ? `mobile-menu__item${active ? ' mobile-menu__item--active' : ''}` : `nav-item${active ? ' nav-item--active' : ''}`
    return <button aria-current={active ? 'page' : undefined} className={className} disabled={saving || uploading} key={item.key} title={item.label} type="button" onClick={() => void chooseView(item.key)}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{item.label}</span></button>
  })}</nav>
  const sourceState = sourceReadout(boot.sync)
  const syncLabel = sourceState.failed ? `上次同步失败：${boot.sync.lastRun?.error ?? '请重试'}` : sourceState.label
  const deletionNoticeAdapter: DeletionNoticeAdapter = { load: (signal) => folioApi.deletionNotices(signal), markRead: (id) => folioApi.acknowledgeDeletionNotice(id), restore: (id, version) => folioApi.restoreDeletion(id, version), bindRestore: (id, version, externalId) => folioApi.restoreDeletionBinding(id, version, externalId) }
  const workspace = <Page className={embedded ? 'folio-embedded__page' : undefined} title="资料中心" action={<div className="folio-page-actions"><DeletionNoticeCenter identityKey={boot.actor.authUserId} adapter={deletionNoticeAdapter} />{conflicts.length ? <Button onClick={() => document.getElementById('folio-sync-conflicts')?.scrollIntoView()}>同步冲突 {conflicts.length}</Button> : null}{boot.actor.canEdit ? <Button disabled={!boot.sync.configured || boot.sync.running || saving || uploading} icon={<RefreshCw size={15} />} onClick={() => void runSync()}>同步</Button> : null}{boot.actor.canEdit ? <Button disabled={saving || uploading} icon={<FilePlus2 size={15} />} variant="primary" onClick={createRecord}>新建{catalog?.label}</Button> : null}</div>}>
    {logoutError ? <ErrorState message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} /> : null}{error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}{!boot.actor.canEdit ? <p className="folio-readonly" role="status">当前账号可查看资料；编辑仅向平台管理员开放。</p> : null}
    {boot.actor.isPlatformAdmin && boot.sync.deletionEvents?.error ? <ErrorState message={boot.sync.deletionEvents.error} /> : null}
    <p className="folio-sync-status" role="status">{syncLabel} · 待同步 {boot.sync.counts.pending ?? 0} · 已同步 {boot.sync.counts.synced ?? 0} · 冲突 {boot.sync.counts.conflict ?? 0} · 异常 {boot.sync.counts.error ?? 0} · 来源缺失 {boot.sync.counts.missing ?? 0} · 待确认 {boot.sync.counts.uncertain ?? 0}</p>
    {boot.actor.isPlatformAdmin ? <section className="folio-projection" aria-label="应用同步"><div className="folio-projection__heading"><h2>应用同步</h2><TextAction onClick={() => void loadProjection()}>刷新</TextAction></div>{projectionError ? <p className="inline-error">{projectionError}</p> : projection ? <><p role="status">{!projection.configured ? '应用同步尚未配置' : projection.running ? '正在更新应用资料' : projection.lastRun?.status === 'failed' ? `上次应用同步失败：${projection.lastRun.error ?? '请核对冲突。'}` : projection.lastRun ? `上次应用同步 ${projection.lastRun.finishedAt ?? projection.lastRun.createdAt}` : '尚未执行应用同步'}</p>{projection.conflicts?.length ? <div className="folio-projection__conflicts">{projection.conflicts.map((conflict) => <div className="folio-conflict" key={`${conflict.sourceSystem}:${conflict.sourceTable}:${conflict.sourceRecordId}:${conflict.fieldName}`}><span><strong>{sourceAppLabel(conflict.sourceSystem)} / {sourceTableLabel(conflict.sourceTable)}</strong> · {sourceFieldLabel(conflict.fieldName)}<br />来源当前：{fieldText(conflict.current)} · 原始基线：{fieldText(conflict.expected)} · Folio 当前：{fieldText(conflict.desired)}<br />{conflict.reason}</span><span><Button onClick={() => void resolveProjection(conflict, 'folio')}>采用 Folio</Button><Button onClick={() => void resolveProjection(conflict, 'source')}>采用来源</Button></span></div>)}</div> : null}</> : <p role="status">应用同步尚未配置</p>}</section> : null}
    <div className="folio-table-toolbar"><SearchField ariaLabel={`搜索${catalog?.label ?? '资料'}`} placeholder="搜索名称、简称或编号" size="compact" value={query} onValueChange={setQuery} /></div><div className="folio-table-wrap"><table className="folio-table"><thead><tr><th>编号</th>{skuCatalog ? <><th>所属产品</th><th>规格名称</th><th>每包装净含量</th><th>包装单位</th><th>每包装净重</th><th>资料状态</th></> : tableFields.map((field) => <th key={field.name}>{field.name}</th>)}<th>同步状态</th><th aria-label="操作" /></tr></thead><tbody>{visibleRecords.map((record) => <tr key={record.id}><td>{record.code ?? '待编号'}</td>{skuCatalog ? <><td>{referenceValue(catalog.fields.find((field) => field.name === '所属产品') ?? { name: '所属产品', type: 'link', target: 'products' }, record.fields['所属产品'])}</td><td>{recordOptionLabel(record, catalog, boot.catalogs, boot.records)}</td><td>{quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])}</td><td>{fieldText(record.fields['包装单位'])}</td><td>{quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])}</td><td>{fieldText(record.fields['资料状态'])}</td></> : tableFields.map((field) => <td key={field.name}>{field.name === catalog?.nameField ? recordOptionLabel(record, catalog, boot.catalogs, boot.records) : referenceValue(field, record.fields[field.name])}</td>)}<td>{syncStatusLabel(record.syncStatus)}</td><td><TextAction disabled={saving || uploading} onClick={() => openRecord(record)} icon={<Pencil size={14} />}>查看</TextAction></td></tr>)}</tbody></table></div>{records.length === 0 ? <p className="folio-empty">暂无资料。</p> : visibleRecords.length === 0 ? <p className="folio-empty">没有匹配的资料。</p> : null}
    {conflicts.length ? <section className="folio-conflicts" id="folio-sync-conflicts"><h2>同步冲突</h2>{conflicts.map((conflict) => { const item = boot.records.find((record) => record.id === conflict.recordId); const packagingConflict = item?.kind === 'skus' && SKU_PACKAGING_FIELDS.has(conflict.fieldName); return <div className="folio-conflict" key={conflict.id}><span>{item ? `${item.code ?? '待编号'} ${recordName(item, boot.catalogs.find((entry) => entry.key === item.kind))}` : '资料已不存在'} · {conflict.fieldName} · 本地：{fieldText(conflict.localValue)} · 外部：{fieldText(conflict.externalValue)}{packagingConflict ? ' · 关联的包装字段会一并处理。' : ''}</span>{boot.actor.canEdit ? <span><Button onClick={() => void resolve(conflict, 'local')}>{packagingConflict ? '保留本地包装' : '保留本地'}</Button><Button onClick={() => void resolve(conflict, 'external')}>{packagingConflict ? '采用飞书包装' : '采用外部'}</Button></span> : null}</div> })}</section> : null}
    {boot.sync.uncertainRecords?.length ? <section className="folio-conflicts"><h2>待核对新增</h2>{boot.sync.uncertainRecords.map((item) => <div className="folio-conflict" key={item.record.id}><span>{item.record.code ?? '待编号'} {recordName(item.record, boot.catalogs.find((entry) => entry.key === item.record.kind))}{item.candidates.length ? '' : ' · 暂未找到可关联的飞书记录，请稍后同步后核对'}</span>{boot.actor.canEdit && item.candidates.length ? <Button onClick={() => setUncertain(item)}>核对新增结果</Button> : null}</div>)}</section> : null}</Page>
  const editor = !catalog || (!selected && Object.keys(draft).length === 0) ? null : <Modal className="folio-editor" open title={selected ? `编辑${catalog.label}` : `新建${catalog.label}`} onClose={() => void abandon()}><FormGrid onSubmit={(event) => { event.preventDefault(); void save() }}>{selected ? <Field label="编号" readOnly value={selected.code ?? '待编号'} onChange={() => undefined} /> : null}{catalog.key === 'skus' ? <SkuEditorFields catalog={catalog} catalogs={boot.catalogs} disabled={!boot.actor.canEdit || saving || uploading} draft={draft} errors={fieldErrors} records={availableRecords} readonlyFields={selected?.readonlyFields ?? []} onChange={updateDraft} onFiles={addFiles} /> : catalog.fields.map((field) => <DynamicField catalogs={boot.catalogs} disabled={!boot.actor.canEdit || saving || uploading || Boolean(selected?.readonlyFields.includes(field.name))} error={fieldErrors[field.name]} field={field} key={field.name} records={availableRecords} value={draft[field.name]} onChange={(value) => updateDraft(field.name, value)} onFiles={(files) => void addFiles(field, files)} />)}</FormGrid>{selected?.readonlyFields.length ? <p>{selected.readonlyFields.includes('所属产品') ? '该规格已被应用使用，调整所属产品请新增规格。' : ''}{selected.readonlyFields.some((field) => SKU_PACKAGING_FIELDS.has(field)) ? '该规格已用于 Stoka，调整包装请新增规格。' : ''}</p> : null}{selected ? <section className="folio-history"><TextAction disabled={historyLoading} onClick={() => void loadHistory()}>{historyLoading ? '正在加载修改记录…' : '修改记录'}</TextAction>{history ? <ol>{history.map((revision, index) => { const previous = history[index + 1]; const changed = catalog.fields.filter((field) => !previous || JSON.stringify(revision.fields[field.name]) !== JSON.stringify(previous.fields[field.name])); const isOpen = historyRevision === revision.version; const actor = revision.actorAuthUserId === boot.actor.authUserId ? boot.actor.displayName : revision.actorAuthUserId === 'system:feishu' || revision.source.includes('feishu') ? '飞书同步' : revision.source.includes('projection') ? '应用同步' : '其他维护人'; return <li key={revision.version}>版本 {revision.version} · {actor} · {revisionTime(revision.createdAt)}<TextAction onClick={() => setHistoryRevision(isOpen ? null : revision.version)}>{isOpen ? '收起内容' : '查看内容'}</TextAction>{isOpen ? <dl>{changed.map((field) => <div key={field.name}><dt>{field.name}</dt><dd>{referenceValue(field, revision.fields[field.name])}</dd></div>)}</dl> : null}</li> })}</ol> : null}</section> : null}<ModalActions align="end">{!boot.actor.canEdit ? <Button disabled={saving || uploading} onClick={() => void abandon()}>关闭</Button> : <><Button disabled={saving || uploading} icon={<Save size={15} />} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存资料'}</Button><Button disabled={saving || uploading} onClick={() => void abandon()}>取消</Button></>}</ModalActions></Modal>
  const uncertainModal = uncertain ? <Modal open title="核对新增结果" onClose={() => setUncertain(null)}><p>确认所选飞书记录就是这条资料，并采用其当前内容。</p>{uncertain.candidates.map((candidate) => { const targetCatalog = boot.catalogs.find((entry) => entry.key === uncertain.record.kind); const differences = targetCatalog?.fields.filter((field) => JSON.stringify(uncertain.record.fields[field.name]) !== JSON.stringify(candidate.fields[field.name])).map((field) => `${field.name}：${fieldText(uncertain.record.fields[field.name])} → ${fieldText(candidate.fields[field.name])}`) ?? []; return <section className="folio-uncertain-candidate" key={candidate.externalId}><strong>{candidate.code ?? '待编号'} {String(candidate.fields[targetCatalog?.nameField ?? ''] ?? '未命名资料')}</strong><p>{differences.length ? differences.join('；') : '未发现字段差异。'}</p><Button onClick={() => void resolveUncertain(candidate.externalId)}>确认关联此记录</Button></section> })}</Modal> : null
  const syncReadout = <FeishuSyncReadout projection={projection} sync={boot.sync} />
  return embedded ? <main className="folio-embedded">{syncReadout}{workspace}{editor}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`} />{uncertainModal}{confirmDialog}</main> : <AppShell appSwitchOptions={APP_SWITCH_OPTIONS} brand={{ title: 'Folio', subtitle: '资料中心' }} collapsed={collapsed} footer={<><div><strong>{boot.actor.displayName}</strong><span>{boot.actor.canEdit ? '可维护' : '只读'}</span></div><IconButton disabled={loggingOut} icon={<LogOut size={15} />} label="退出到登录页" light={false} onClick={() => void logout()} /></>} mobile={{ menuOpen, onToggleMenu: () => setMenuOpen((value) => !value), menu: <>{navigation(true)}{APP_SWITCH_OPTIONS.map((option) => <a className="mobile-menu__item" href={option.href} key={option.key}>{option.label}</a>)}<MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }} nav={navigation(false)} onToggleCollapsed={() => setCollapsed((value) => !value)} version={getAppReleaseVersion('folio')} overlay={<><SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`} />{uncertainModal}{confirmDialog}</>}>{syncReadout}{workspace}{editor}</AppShell>
}

async function downloadAttachment(attachment: Attachment) {
  let url: string | undefined
  try {
    const blob = await folioApi.download(attachment.fileToken)
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = attachment.name
    link.click()
  } catch {
    toast('附件下载失败，请重试。', 'error')
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

function SkuEditorFields({ catalog, draft, records, catalogs, disabled, readonlyFields, errors, onChange, onFiles }: { catalog: Catalog; draft: Draft; records: FolioRecord[]; catalogs: Catalog[]; disabled: boolean; readonlyFields: string[]; errors: Record<string, string>; onChange: (name: string, value: unknown) => void; onFiles: (field: CatalogField, files: File[]) => void }) {
  const fields = new Map(catalog.fields.map((field) => [field.name, field]))
  const rendered = new Set<string>()
  const field = (name: string) => fields.get(name)
  const input = (name: string) => {
    const current = field(name)
    if (!current) return null
    rendered.add(name)
    if (isGeneratedSkuName(catalog, current) || current.derived) { const generatedName = draft[current.name]; return <Field key={name} label={current.name} placeholder="保存后自动生成" readOnly value={typeof generatedName === 'string' ? generatedName : ''} onChange={() => undefined} /> }
    return <DynamicField catalogs={catalogs} disabled={disabled || readonlyFields.includes(current.name)} error={errors[current.name]} field={current} key={current.name} records={records} value={draft[current.name]} onChange={(value) => onChange(current.name, value)} onFiles={(files) => onFiles(current, files)} />
  }
  return <>
    {input('所属产品')}
    {input('规格名称')}
    <div className="folio-sku-field-pair">{input('每包装净含量')}{input('计量单位')}</div>
    {input('包装单位')}
    <div className="folio-sku-field-pair">{input('每包装净重')}{input('净重单位')}</div>
    {input('资料状态')}
    {catalog.fields.filter((item) => !rendered.has(item.name)).map((item) => input(item.name))}
  </>
}

function DynamicField({ field, value, records, catalogs, disabled, error, onChange, onFiles }: { field: CatalogField; value: unknown; records: FolioRecord[]; catalogs: Catalog[]; disabled: boolean; error?: string; onChange: (value: unknown) => void; onFiles: (files: File[]) => void }) {
  const string = typeof value === 'string' ? value : ''
  if (field.type === 'select') return <SelectField disabled={disabled} emptyLabel={field.required ? '请选择' : '未选择'} label={field.name} options={(field.options ?? []).map((item) => ({ value: item, label: item }))} required={field.required} sortOptions={false} value={string} onChange={onChange} />
  if (field.type === 'multiSelect' || field.type === 'link') {
    const selectedValues = Array.isArray(value) ? value.map(String) : []
    const target = catalogs.find((item) => item.key === field.target)
    const choices = field.type === 'link'
      ? (() => {
          const active = records.filter((item) => item.kind === field.target).map((item) => ({ value: item.id, label: recordOptionLabel(item, target, catalogs, records) }))
          const activeIds = new Set(active.map((item) => item.value))
          return [...active, ...selectedValues.filter((id) => !activeIds.has(id)).map((id) => ({ value: id, label: '关联资料已失效', disabled: true }))]
        })()
      : (field.options ?? []).map((item) => ({ value: item, label: item }))
    return <ChoiceSelectField allLabel={field.type === 'link' && !field.required ? '不关联' : '未选择'} allowMultiSelect={field.type === 'multiSelect' || !field.single} disabled={disabled} label={field.name} options={choices} required={field.required} selectedValues={selectedValues} sortOptions={false} onSelectedValuesChange={onChange} />
  }
  if (field.type === 'attachment') { const attachments = Array.isArray(value) ? value.filter((item): item is Attachment => Boolean(item && typeof item === 'object' && 'fileToken' in item)) : []; return <div className="folio-attachments"><FileInput accept="image/*,.pdf" buttonLabel="选择附件" disabled={disabled} files={[]} formats={['图片', 'PDF']} label={field.name} multiple placeholder="选择、拖拽或粘贴附件" onFilesSelect={onFiles} />{attachments.map((item) => <div key={item.fileToken}><TextAction onClick={() => void downloadAttachment(item)}>{item.name}</TextAction>{!disabled ? <TextAction danger onClick={() => onChange(attachments.filter((current) => current.fileToken !== item.fileToken))}>移除</TextAction> : null}</div>)}</div> }
  if (field.type === 'number') return <>{<Field disabled={disabled} highlight={Boolean(error)} inputMode="decimal" label={field.name} required={field.required} value={value == null ? '' : String(value)} onChange={onChange} />}{error ? <small className="field__error" role="alert">{error}</small> : null}</>
  return <Field disabled={disabled} label={field.name} required={field.required} type={field.type === 'date' ? 'date' : 'text'} value={string} onChange={onChange} />
}
