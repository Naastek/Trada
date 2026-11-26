import { ScrollArea } from '@trada/ui/scrollArea'
import { DocumentViewportToolbar, EvidenceMarker, type EvidenceTone } from '@trada/ui/evidence'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { useEffect, useRef, useState } from 'react'
import { LogOut, ScanSearch, Upload } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { FileInput, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, FullscreenState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { createToastDispatcher } from '@trada/ui/toast'
import { ApiError, BUTTERCHECK_SESSION_EXPIRED_EVENT, BUTTERCHECK_TOAST_EVENT, BUTTERCHECK_WORKSPACE_INVALID_EVENT, buttercheckApi, protectedBlob, type Batch, type Check, type CheckField, type CheckStatus, type DocumentKind, type Evidence, type Material, type Observation, type SupplementalCheck, type Task } from './api'
import AttachmentOverview from './AttachmentOverview'
import RecognitionProgress from './RecognitionProgress'

const toast = createToastDispatcher(BUTTERCHECK_TOAST_EVENT)
const APP_BRAND = appBrandFor('buttercheck')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('buttercheck')
const MAX_PASTED_TEXT_LENGTH = 80_000
type Dialog = null | { kind: 'upload' | 'restart' | 'associate' | 'preview'; material?: Material; source?: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }; imageUrl?: string; imageLabel?: string; textPreview?: string; documentPreview?: boolean; region?: Evidence; page?: number; tone?: EvidenceTone }

function setUrl(values: Record<string, string | null>) { const params = new URLSearchParams(window.location.search); Object.entries(values).forEach(([key, value]) => value ? params.set(key, value) : params.delete(key)); const search = params.toString(); window.history.replaceState(window.history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`) }
function statusLabel(status: CheckStatus) { return ({ consistent: '一致', conflict: '不一致', missing: '缺少证据', unlinked: '待关联', failed: '处理失败' })[status] }
function statusTone(status: CheckStatus): StatusBadgeTone { return ({ consistent: 'ok', conflict: 'danger', missing: 'warning', unlinked: 'info', failed: 'danger' } as const)[status] }
function evidenceTone(status: CheckStatus): EvidenceTone { return ({ consistent: 'match', conflict: 'conflict', missing: 'warning', unlinked: 'warning', failed: 'conflict' } as const)[status] }
function kindLabel(kind: DocumentKind) { return ({ delivery: '送货单', quarantine: '检验检疫证明', coa: 'COA', customs: '报关单', seals: '铅封照片', driver: '司机信息', other: '待匹配资料' })[kind] }

function EvidenceImage({ evidence, generation, label, tone = 'neutral', onReady, onPreview }: { evidence: Evidence; generation: number; label: string; tone?: EvidenceTone; onReady: (id: string, ready: boolean) => void; onPreview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void }) {
  const [url, setUrl] = useState(''); const [error, setError] = useState(''); const [loading, setLoading] = useState(true); const [attempt, setAttempt] = useState(0)
  const onReadyRef = useRef(onReady)
  useEffect(() => { onReadyRef.current = onReady }, [onReady])
  useEffect(() => {
    const readyKey = `${evidence.fileId}:${evidence.id}`
    let active = true; let objectUrl = ''; setLoading(true); setError(''); onReadyRef.current(readyKey, false)
    void protectedBlob(evidence.imageUrl, generation).then((blob) => { if (!active) return; objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) }).catch((cause: unknown) => { if (active) { setError(cause instanceof ApiError ? cause.message : '截图加载失败'); onReadyRef.current(readyKey, false) } }).finally(() => { if (active) setLoading(false) })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [attempt, evidence.fileId, evidence.id, evidence.imageUrl, generation])
  if (loading) return <div className="butter-evidence butter-evidence--loading"><LoadingState message="正在加载原件截图…" /></div>
  if (error) return <div className="butter-evidence butter-evidence--error"><strong>截图不可用</strong><span>{error}</span><Button onClick={() => setAttempt((current) => current + 1)}>重试加载</Button></div>
  return <figure className="butter-evidence"><EvidenceMarker label={`放大：${label}，第 ${evidence.page} 页`} tone={tone} onActivate={() => onPreview(evidence, label, tone)}><img alt={`${label}，第 ${evidence.page} 页原件截图`} src={url} onError={() => { setError('截图无法显示'); onReady(`${evidence.fileId}:${evidence.id}`, false) }} onLoad={() => onReady(`${evidence.fileId}:${evidence.id}`, true)} /></EvidenceMarker><figcaption>{label}，第 {evidence.page} 页</figcaption></figure>
}

export default function App() {
  const [authUserId, setAuthUserId] = useState<string | null>(null)
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false)
  const [actor, setActor] = useState('')
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get('task')); const [task, setTask] = useState<Task | null>(null)
  const [batchId, setBatchId] = useState(() => new URLSearchParams(window.location.search).get('batch') ?? '')
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [authStatus, setAuthStatus] = useState<number | null>(null); const [busy, setBusy] = useState(false); const [collapsed, setCollapsed] = useState(false); const [menuOpen, setMenuOpen] = useState(false); const [dialog, setDialog] = useState<Dialog>(null); const [previewZoom, setPreviewZoom] = useState(1); const [files, setFiles] = useState<File[]>([]); const [pastedText, setPastedText] = useState(''); const [evidenceReady, setEvidenceReady] = useState<Record<string, boolean>>({}); const [loggingOut, setLoggingOut] = useState(false); const [logoutError, setLogoutError] = useState(''); const [bootstrapEpoch, setBootstrapEpoch] = useState(0); const [sessionEnded, setSessionEnded] = useState(false)
  const sessionGeneration = useRef(0)
  const backendGeneration = useRef<number | null>(null)
  const sessionChannel = useRef<BroadcastChannel | null>(null)
  const [backendGenerationValue, setBackendGenerationValue] = useState<number | null>(null)
  const previewUrls = useRef(new Set<string>())
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: Boolean(actor) && !loggingOut, passAuthKeepAlive: buttercheckApi.refreshPassAuthSession, sessionExpiredEventName: BUTTERCHECK_SESSION_EXPIRED_EVENT })
  function isSessionCurrent(generation: number) { return generation === sessionGeneration.current }
  function retainPreviewUrl(url: string) { previewUrls.current.add(url) }
  function releasePreviewUrl(url?: string) { if (url && previewUrls.current.delete(url)) URL.revokeObjectURL(url) }
  function currentBackendGeneration() { const generation = backendGeneration.current; if (!generation) throw new ApiError('当前核对会话已失效，请重新开始。', 409); return generation }
  function clearCurrentCheck() { sessionGeneration.current += 1; backendGeneration.current = null; setBackendGenerationValue(null); previewUrls.current.forEach((url) => URL.revokeObjectURL(url)); previewUrls.current.clear(); setTask(null); setSelectedId(null); setBatchId(''); setFiles([]); setPastedText(''); setEvidenceReady({}); setDialog(null); setBusy(false); setUrl({ task: null, batch: null, tab: null }) }
  function clearLocalSession() { clearCurrentCheck(); setAuthUserId(null); setActor(''); setIsPlatformAdmin(false) }
  function applyTask(next: Task, generation = sessionGeneration.current) { if (!isSessionCurrent(generation)) return; setTask(next); setSelectedId(next.id); const abnormal = next.batches.find((item) => next.checks.some((check) => check.batchId === item.id && check.status !== 'consistent')); const batch = next.batches.some((item) => item.id === batchId) ? batchId : abnormal?.id ?? next.batches[0]?.id ?? ''; setBatchId(batch); setUrl({ task: next.id, batch, tab: null }) }
  async function refreshTask(id = selectedId) { if (!id) return; const generation = sessionGeneration.current; const next = await buttercheckApi.task(id, currentBackendGeneration()); applyTask(next.task, generation) }
  // Bootstrap runs on initial entry and on bfcache restoration; later changes come from task actions or polling.
  useEffect(() => {
    const generation = sessionGeneration.current
    let active = true
    void (async () => {
      try {
        const bootstrap = await buttercheckApi.bootstrap()
        if (!active || !isSessionCurrent(generation)) return
        const { actor: nextActor, tasks: nextTasks, sessionGeneration: nextBackendGeneration } = await buttercheckApi.startSession(bootstrap.sessionGeneration)
        if (!active || !isSessionCurrent(generation)) return
        backendGeneration.current = nextBackendGeneration
        setBackendGenerationValue(nextBackendGeneration)
        sessionChannel.current?.postMessage({ type: 'buttercheck:session-restarted', generation: nextBackendGeneration })
        setAuthUserId(nextActor.authUserId)
        setActor(nextActor.displayName)
        setIsPlatformAdmin(nextActor.isPlatformAdmin === true)
        const requested = selectedId && nextTasks.some((item) => item.id === selectedId) ? selectedId : nextTasks[0]?.id ?? null
        setSelectedId(requested)
        if (requested) {
          const { task: detail } = await buttercheckApi.task(requested, nextBackendGeneration)
          if (active) applyTask(detail, generation)
        } else setUrl({ task: null, batch: null, tab: null })
      } catch (cause) {
        if (!active || !isSessionCurrent(generation)) return
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setAuthStatus(cause.status)
        else if (cause instanceof ApiError && cause.status === 409) setError('当前核对已在另一页面更新，请重新加载。')
        else setError(cause instanceof ApiError ? cause.message : '为了黄油！加载失败')
      } finally {
        if (active && isSessionCurrent(generation)) setLoading(false)
      }
    })()
    return () => { active = false }
  // Bootstrap deliberately restarts only after bfcache restoration.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrapEpoch])
  useEffect(() => { if (!task || task.status !== 'processing') return; const taskId = task.id; const generation = sessionGeneration.current; const timer = window.setInterval(() => { const backend = backendGeneration.current; if (backend) void buttercheckApi.task(taskId, backend).then(({ task: next }) => applyTask(next, generation)).catch(() => undefined) }, 2500); return () => window.clearInterval(timer) // polling uses this revision only to renew the timer after a server update
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, task?.status, task?.revision])
  useEffect(() => { if (selectedId) setUrl({ task: selectedId, batch: batchId || null, tab: null }) }, [selectedId, batchId])
  useEffect(() => { setEvidenceReady({}) }, [task?.id, task?.revision])
  useEffect(() => {
    const objectUrl = dialog?.kind === 'preview' ? dialog.imageUrl : undefined
    if (objectUrl?.startsWith('blob:')) retainPreviewUrl(objectUrl)
    return () => releasePreviewUrl(objectUrl)
  }, [dialog])
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('buttercheck:session')
    sessionChannel.current = channel
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data
      if (typeof message !== 'object' || message === null || !('type' in message) || !('generation' in message) || message.type !== 'buttercheck:session-restarted' || typeof message.generation !== 'number') return
      if (backendGeneration.current === null || backendGeneration.current === message.generation) return
      clearLocalSession()
      setError('核对已在其他页面重新开始，请重新加载。')
    }
    return () => { if (sessionChannel.current === channel) sessionChannel.current = null; channel.close() }
  // The channel is intentionally created once and only transports a generation number.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const onWorkspaceInvalid = (event: Event) => {
      const generation = (event as CustomEvent<{ generation?: unknown }>).detail?.generation
      if (typeof generation !== 'number' || backendGeneration.current === null || backendGeneration.current !== generation) return
      clearLocalSession()
      setError('当前核对页面已失效，请重新加载。')
    }
    window.addEventListener(BUTTERCHECK_WORKSPACE_INVALID_EVENT, onWorkspaceInvalid)
    return () => window.removeEventListener(BUTTERCHECK_WORKSPACE_INVALID_EVENT, onWorkspaceInvalid)
  // This event only represents the two server-declared generation invalidation messages.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!sessionExpired) return
    setSessionEnded(true)
    const backend = backendGeneration.current
    clearLocalSession(); if (backend) void buttercheckApi.clearSession(backend).catch(() => undefined)
  // Session revocation must run once for this signal, before the workspace can render again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionExpired])
  useEffect(() => {
    const onPageHide = () => { const backend = backendGeneration.current; clearLocalSession(); if (backend) void buttercheckApi.clearSession(backend, { keepalive: true }).catch(() => undefined) }
    const onPageShow = (event: PageTransitionEvent) => { if (!event.persisted) return; clearLocalSession(); setLoading(true); setBootstrapEpoch((current) => current + 1) }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => { window.removeEventListener('pagehide', onPageHide); window.removeEventListener('pageshow', onPageShow) }
  // Page lifecycle listeners intentionally bind once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const batch = task?.batches.find((item) => item.id === batchId) ?? task?.batches[0]; const checks = task && batch ? task.checks.filter((item) => item.batchId === batch.id) : []
  async function mutate(work: () => Promise<{ task: Task }>, message: string, onSuccess?: () => void) { if (busy) return; const generation = sessionGeneration.current; setBusy(true); const id = toast('正在保存核对结果…', 'loading'); try { const result = await work(); if (!isSessionCurrent(generation)) { if (id) toast.dismiss(id); return } applyTask(result.task, generation); setDialog(null); onSuccess?.(); if (id) toast.update(id, message, 'success') } catch (cause) { if (!isSessionCurrent(generation)) { if (id) toast.dismiss(id); return } if (id) toast.update(id, cause instanceof ApiError ? cause.message : '保存失败', 'error'); if (cause instanceof ApiError && cause.status === 409) void refreshTask().catch(() => undefined) } finally { if (isSessionCurrent(generation)) setBusy(false) } }
  async function uploadFiles(supersedes?: string) {
    if (pastedText.length > MAX_PASTED_TEXT_LENGTH) return
    const uploads = [...files, ...(pastedText.trim() ? [new File([pastedText.trim()], '粘贴文字.txt', { type: 'text/plain' })] : [])]
    if (busy || !uploads.length) return
    const generation = sessionGeneration.current
    setBusy(true)
    const id = toast('正在上传资料…', 'loading')
    try {
      let current = task
      const backend = currentBackendGeneration()
      if (!current) {
        const created = await buttercheckApi.create('即时核对', backend)
        if (!isSessionCurrent(generation)) { if (id) toast.dismiss(id); return }
        current = created.task
        applyTask(current, generation)
      }
      const result = await buttercheckApi.upload(current.id, current.revision, uploads, backend, supersedes)
      if (!isSessionCurrent(generation)) { if (id) toast.dismiss(id); return }
      applyTask(result.task, generation)
      setFiles([]); setPastedText(''); setDialog(null)
      if (id) toast.update(id, supersedes ? '更正版已上传，正在重新核对' : '资料已上传，正在识别和提取证据', 'success')
    } catch (cause) {
      if (!isSessionCurrent(generation)) { if (id) toast.dismiss(id); return }
      if (id) toast.update(id, cause instanceof ApiError ? cause.message : '上传失败，请重试。', 'error')
    } finally { if (isSessionCurrent(generation)) setBusy(false) }
  }
  async function restartCheck() {
    if (busy) return
    const generation = sessionGeneration.current
    setBusy(true); setError('')
    try {
      await buttercheckApi.clearSession(currentBackendGeneration())
      if (!isSessionCurrent(generation)) return
      clearCurrentCheck()
      setLoading(true); setBootstrapEpoch((current) => current + 1)
    } catch (cause) {
      if (isSessionCurrent(generation)) setError(cause instanceof ApiError && cause.status < 500 ? cause.message : '重新开始失败，请重试。')
    } finally { if (isSessionCurrent(generation)) setBusy(false) }
  }
  async function logout() {
    let generation = sessionGeneration.current
    setLoggingOut(true); setLogoutError('')
    try {
      const backend = backendGeneration.current
      if (backend !== null) {
        await buttercheckApi.clearSession(backend)
        if (!isSessionCurrent(generation)) return
        clearCurrentCheck()
        generation = sessionGeneration.current
      }
      await buttercheckApi.logout()
      if (!isSessionCurrent(generation)) return
      clearLocalSession()
      notifySessionRevoked()
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`)
    } catch (cause) {
      if (isSessionCurrent(generation)) setLogoutError(cause instanceof ApiError ? cause.message : '退出失败，请重试。')
    } finally {
      if (isSessionCurrent(generation)) setLoggingOut(false)
    }
  }
  if (sessionExpired || sessionEnded) return <FullscreenState><SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`} /></FullscreenState>
  if (loading) return <FullscreenState loading><LoadingState message="为了黄油！正在加载" /></FullscreenState>
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="buttercheck" />
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading={`尚未开通${APP_BRAND.subtitle}`} message="请联系平台管理员开通访问权限。" />
  if (!actor) return <FullscreenState><ErrorState message={error || `${APP_BRAND.subtitle}加载失败`} action={<Button onClick={() => window.location.reload()}>重试</Button>} /></FullscreenState>
  const hasMaterials = Boolean(task?.materials.length)
  const navItem = (mobile = false) => <button aria-current="page" className={mobile ? 'mobile-menu__item mobile-menu__item--active' : 'nav-item nav-item--active'} type="button" title="即时核对"><ScanSearch size={16} /><span>即时核对</span></button>
  return <AccountThemeProvider toastEventName="buttercheck:toast" authUserId={authUserId}><FeishuSettingsProvider key={actor} disabled={sessionExpired}><AppShell appSwitchOptions={APP_SWITCH_OPTIONS} brand={APP_BRAND} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} version={getAppReleaseVersion('buttercheck')} nav={<nav aria-label={`${APP_BRAND.subtitle}主导航`} className="nav-list butter-nav">{navItem()}</nav>} footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: actor, role: isPlatformAdmin ? '管理员' : '普通用户' }}>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={15} />} label="退出并清除当前核对" onClick={() => void logout()} />
</SidebarUserMenu>} mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen((value) => !value), subtitle: hasMaterials ? '当前资料' : '上传资料', menu: <>{navItem(true)}<p className="butter-exit-note">退出后清除当前核对</p><MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }} overlay={<>{logoutError && !sessionExpired ? <ErrorState className="logout-error-banner" message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} /> : null}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`} />{renderDialog()}</>}>
    <ContentRefreshTransition preserveScroll={false} transitionKey={`${hasMaterials ? 'check' : 'upload'}:${batch?.id ?? ''}`}>
    <Page title="为了黄油！" action={hasMaterials ? <PageActions><Button disabled={busy} icon={<Upload size={15} />} onClick={() => setDialog({ kind: 'upload' })}>补充资料</Button><Button disabled={busy} variant="danger" onClick={() => { setError(''); setDialog({ kind: 'restart' }) }}>重新开始</Button></PageActions> : undefined}>
      {error && dialog?.kind !== 'restart' ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      {task && hasMaterials && backendGenerationValue ? <><AttachmentOverview task={task} busy={busy} onOpen={(material) => void openOriginal(material)} onRetry={(material) => void mutate(() => buttercheckApi.retry(task.id, task.revision, material.id, backendGenerationValue), '已重新开始处理资料')} onOpenEvidence={(evidence, imageLabel, tone) => void openEvidence(evidence, imageLabel, tone)} /><Checks task={task} batch={batch} checks={checks} generation={backendGenerationValue} evidenceReady={evidenceReady} ready={(id, ok) => setEvidenceReady((current) => ({ ...current, [id]: ok }))} preview={(evidence, imageLabel, tone) => void openEvidence(evidence, imageLabel, tone)} associate={(source) => setDialog({ kind: 'associate', source })} busy={busy} setBatch={(id) => setBatchId(id)} /></> : <Panel title="上传核对资料">{renderUploadFields()}<PageActions><Button disabled={(!files.length && !pastedText.trim()) || busy} variant="primary" loading={busy} onClick={() => void uploadFiles()}>上传并识别</Button></PageActions></Panel>}
      {task ? <RecognitionProgress key={task.id} task={task} onInspectFailed={() => { const failedAnchor = document.querySelector<HTMLElement>('.butter-attachment-table'); failedAnchor?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} /> : null}
    </Page>
    </ContentRefreshTransition>
  </AppShell></FeishuSettingsProvider></AccountThemeProvider>

  function renderUploadFields() {
    return <div className="butter-upload-fields"><FileInput accept="application/pdf,image/jpeg,image/png,text/plain,.pdf,.jpg,.jpeg,.png,.txt" files={files} formats={['PDF', 'JPG', 'PNG', 'TXT']} instruction="选择、拖拽或粘贴资料" label="核对资料" multiple placeholder="选择 PDF、图片或文本资料" onFilesSelect={setFiles} /><TextAreaField label="粘贴文字信息" rows={5} value={pastedText} highlight={pastedText.length > MAX_PASTED_TEXT_LENGTH} onChange={setPastedText} placeholder="可粘贴司机、车牌或其它随车文字信息" />{pastedText.length > MAX_PASTED_TEXT_LENGTH ? <p className="butter-check-warning" role="alert">粘贴文字不能超过 80,000 个字符。</p> : null}</div>
  }

  function closeSupplement() {
    if (busy) return
    setFiles([])
    setPastedText('')
    setDialog(null)
  }

  function renderDialog() {
    const previewUrl = dialog?.kind === 'preview' && dialog.documentPreview && dialog.imageUrl && dialog.page && !dialog.imageUrl.includes('#')
      ? `${dialog.imageUrl}#page=${dialog.page}`
      : dialog?.imageUrl
    const regionToneClass = dialog?.tone && dialog.tone !== 'neutral' ? ` butter-page-preview__region--${dialog.tone}` : ''
    return <>
      <Modal className="butter-preview-modal" mobilePresentation="sheet" title={dialog?.kind === 'preview' ? (dialog.imageLabel || '原件截图') : '原件截图'} open={dialog?.kind === 'preview'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'preview' ? (
          dialog.textPreview !== undefined ? (
            <ScrollArea viewportClassName="trada-pre-viewport"><pre className="butter-original-value">{dialog.textPreview}</pre></ScrollArea>
          ) : dialog.documentPreview ? (
            <iframe className="butter-original-frame" title={dialog.imageLabel || '原件'} src={previewUrl} />
          ) : (
            <>
              <DocumentViewportToolbar
                enableShortcuts
                page={dialog.page ?? 1}
                pageCount={1}
                zoom={previewZoom}
                onFitWidth={() => setPreviewZoom(1)}
                onZoomChange={setPreviewZoom}
              />
              <ScrollArea className="butter-page-preview-scroll-area" viewportClassName="butter-page-preview">
                <div className="butter-page-preview__canvas" style={previewZoom !== 1 ? { width: `${previewZoom * 100}%` } : undefined}>
                  <img alt={dialog.imageLabel || '原件截图'} src={dialog.imageUrl} style={previewZoom !== 1 ? { width: '100%', maxWidth: 'none' } : undefined} />
                  {dialog.region ? (
                    <span
                      aria-label="对应位置"
                      className={`butter-page-preview__region${regionToneClass}`}
                      style={{
                        left: `${dialog.region.x / dialog.region.pageWidth * 100}%`,
                        top: `${dialog.region.y / dialog.region.pageHeight * 100}%`,
                        width: `${dialog.region.width / dialog.region.pageWidth * 100}%`,
                        height: `${dialog.region.height / dialog.region.pageHeight * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
              </ScrollArea>
            </>
          )
        ) : null}
      </Modal>
      <Modal title="重新开始核对" open={dialog?.kind === 'restart'} onClose={() => setDialog(null)}>
        <p>将清除本次所有附件和核对结果，且无法恢复。</p>
        {error ? <ErrorState message={error} /> : null}
        <ModalActions>
          <Button disabled={busy} onClick={() => setDialog(null)}>取消</Button>
          <Button disabled={busy} variant="danger" loading={busy} onClick={() => void restartCheck()}>清除并重新开始</Button>
        </ModalActions>
      </Modal>
      <Modal mobilePresentation="sheet" title="补充核对资料" open={dialog?.kind === 'upload'} onClose={closeSupplement}>
        {renderUploadFields()}
        <ModalActions>
          <Button disabled={busy} onClick={closeSupplement}>取消</Button>
          <Button disabled={(!files.length && !pastedText.trim()) || busy} variant="primary" loading={busy} onClick={() => void uploadFiles()}>上传并识别</Button>
        </ModalActions>
      </Modal>
      {task ? (
        <Association
          open={dialog?.kind === 'associate' && Boolean(dialog.source)}
          task={task}
          source={dialog?.kind === 'associate' ? dialog.source : undefined}
          busy={busy}
          close={() => setDialog(null)}
          submit={(nextBatch, candidate) => void mutate(() => buttercheckApi.associate(task.id, task.revision, nextBatch, candidate.kind, candidate.fileId, candidate.rowId, currentBackendGeneration()), '资料关联已保存，正在重新核对')}
        />
      ) : null}
    </>
  }
  async function openOriginal(material: Material) { const generation = sessionGeneration.current; try { const blob = await protectedBlob(material.originalUrl, currentBackendGeneration()); if (!isSessionCurrent(generation)) return; setPreviewZoom(1); if (material.textContent !== undefined || blob.type.startsWith('text/')) { const text = material.textContent ?? await blob.text(); if (isSessionCurrent(generation)) setDialog({ kind: 'preview', imageLabel: `文字原文：${material.name}`, textPreview: text }); return } const imageUrl = URL.createObjectURL(blob); if (!isSessionCurrent(generation)) { URL.revokeObjectURL(imageUrl); return } retainPreviewUrl(imageUrl); setDialog({ kind: 'preview', imageUrl, imageLabel: `原件：${material.name}`, documentPreview: !blob.type.startsWith('image/') }) } catch (cause) { if (isSessionCurrent(generation)) toast(cause instanceof ApiError ? cause.message : '原件加载失败，请重试。', 'error') } }
  async function openEvidence(evidence: Evidence, label: string, tone: EvidenceTone = 'neutral') { const generation = sessionGeneration.current; try { const blob = await protectedBlob(evidence.pageUrl, currentBackendGeneration()); if (!isSessionCurrent(generation)) return; setPreviewZoom(1); const imageUrl = URL.createObjectURL(blob); if (!isSessionCurrent(generation)) { URL.revokeObjectURL(imageUrl); return } retainPreviewUrl(imageUrl); setDialog({ kind: 'preview', imageUrl, imageLabel: `${label}，第 ${evidence.page} 页`, region: evidence, page: evidence.page, tone }) } catch (cause) { if (isSessionCurrent(generation)) toast(cause instanceof ApiError ? cause.message : '原件加载失败，请重试。', 'error') } }
}

function Checks({ task, batch, checks, generation, evidenceReady, ready, preview, associate, busy, setBatch }: { task: Task; batch?: Batch; checks: Check[]; generation: number; evidenceReady: Record<string, boolean>; ready: (id: string, ok: boolean) => void; preview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void; associate: (source: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }) => void; busy: boolean; setBatch: (id: string) => void }) {
  const [scope, setScope] = useState<'all' | 'abnormal'>('all')
  const [activeAbnormalIndex, setActiveAbnormalIndex] = useState(0)
  const abnormalRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const orderedChecks = [...checks].sort((left, right) => Number(left.status === 'consistent') - Number(right.status === 'consistent'))
  const driverChecks = [...(task.driverChecks ?? [])].sort((left, right) => Number(left.status === 'consistent') - Number(right.status === 'consistent'))
  if (!batch && !driverChecks.length) return <Panel title="核对情况"><EmptyState title="尚未识别出有效批次" message="请先上传送货单并等待资料处理完成。" /></Panel>
  const allChecks = [...orderedChecks, ...driverChecks]
  const abnormalChecks = allChecks.filter((check) => check.status !== 'consistent')
  const visibleBatchChecks = scope === 'abnormal' ? orderedChecks.filter((check) => check.status !== 'consistent') : orderedChecks
  const visibleDriverChecks = scope === 'abnormal' ? driverChecks.filter((check) => check.status !== 'consistent') : driverChecks
  function jumpAbnormal(step: -1 | 1) {
    if (!abnormalChecks.length) return
    const nextIndex = (activeAbnormalIndex + step + abnormalChecks.length) % abnormalChecks.length
    setActiveAbnormalIndex(nextIndex)
    const target = abnormalChecks[nextIndex]
    const node = target ? abnormalRefs.current[target.id] : null
    node?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  const renderCheck = (check: Check | SupplementalCheck, isDriver = false) => {
    const tone = evidenceTone(check.status)
    return (
      <div key={check.id} ref={(node) => { if (check.status !== 'consistent') abnormalRefs.current[check.id] = node }}>
        <Panel
          title={check.label}
          hint={<StatusBadge indicator="icon" tone={statusTone(check.status)}>{isDriver ? `本次配送，${statusLabel(check.status)}` : statusLabel(check.status)}</StatusBadge>}
        >
          <p className="butter-check-message">{check.message}</p>
          <div className="butter-sources">
            {check.sources.map((source, index) => (
              <article className="butter-source" key={source.evidence ? `${source.fileId}-${source.evidence.id}` : `${source.fileId}-${source.label}-${source.raw}-${index}`}>
                <div className="butter-source__details">
                  <strong>{source.label}</strong>
                  <span>{source.evidence ? (isDriver ? '原件原值' : '原值') : '文字原文'}：{source.raw || '—'}</span>
                  {source.raw !== source.value ? <span>当前识别值：{source.value || '—'}</span> : null}
                </div>
                {source.evidence ? (
                  <EvidenceImage evidence={source.evidence} generation={generation} label={`${check.label}，${source.label}`} tone={tone} onReady={ready} onPreview={preview} />
                ) : (
                  <p className="butter-original-value">文字资料，无原件截图。</p>
                )}
              </article>
            ))}
          </div>
          {!isDriver && check.status === 'unlinked' && batch ? (
            <UnlinkedCandidates batch={batch} busy={busy} check={check} generation={generation} evidenceReady={evidenceReady} preview={preview} ready={ready} task={task} associate={associate} />
          ) : null}
        </Panel>
      </div>
    )
  }
  return (
    <>
      {batch ? (
        <Panel title="核对情况">
          <div className="butter-checks-bar">
            <ChoiceSelectControl label="当前批次" selectedValues={[batch.id]} onSelectedValuesChange={(values) => setBatch(values[0] ?? batch.id)} options={task.batches.map((item) => ({ value: item.id, label: `${item.number} / ${item.date || '日期待识别'}${task.checks.filter((check) => check.batchId === item.id && check.status !== 'consistent').length ? `，${task.checks.filter((check) => check.batchId === item.id && check.status !== 'consistent').length} 项异常` : ''}` }))} sortOptions={false} />
            <div className="butter-checks-bar__controls">
              <SegmentedControl
                ariaLabel="核对结果筛选"
                mode="group"
                options={[
                  { value: 'all', label: `全部核对项 (${allChecks.length})` },
                  { value: 'abnormal', label: `仅看异常项 (${abnormalChecks.length})` },
                ]}
                value={scope}
                onChange={setScope}
              />
              {abnormalChecks.length > 0 ? (
                <>
                  <Button onClick={() => jumpAbnormal(-1)}>上一异常</Button>
                  <Button onClick={() => jumpAbnormal(1)}>下一异常</Button>
                </>
              ) : null}
            </div>
          </div>
          <DynamicSummary
            preferenceKey="buttercheck.checks.summary"
            items={[
              { id: 'total', label: '核对项', value: `${allChecks.length} 项` },
              { id: 'abnormal', label: '异常项', value: `${abnormalChecks.length} 项`, severity: abnormalChecks.length > 0 ? 'critical' : 'normal' },
              { id: 'consistent', label: '一致项', value: `${allChecks.length - abnormalChecks.length} 项`, severity: 'normal' },
            ]}
          />
        </Panel>
      ) : (
        <Panel title="核对情况">
          <p className="butter-check-message">尚未识别送货单批次，先显示本次配送信息。</p>
        </Panel>
      )}
      {visibleBatchChecks.filter((check) => check.status !== 'consistent').map((check) => renderCheck(check, false))}
      {visibleDriverChecks.map((check) => renderCheck(check, true))}
      {visibleBatchChecks.filter((check) => check.status === 'consistent').map((check) => renderCheck(check, false))}
    </>
  )
}

function observationFor(material: Material | undefined, field: CheckField, rowId?: string): Observation | undefined {
  const row = rowId ? material?.rows.find((item) => item.id === rowId) : undefined
  return row?.[field] ?? material?.observations.find((item) => item.field === field)
}

function UnlinkedCandidates({ task, batch, check, generation, evidenceReady, ready, preview, associate, busy }: { task: Task; batch: Batch; check: Check | SupplementalCheck; generation: number; evidenceReady: Record<string, boolean>; ready: (id: string, ok: boolean) => void; preview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void; associate: (source: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }) => void; busy: boolean }) {
  if (!batch.candidates.length) return null
  const deliveryFileId = batch.id.slice(0, batch.id.indexOf(':'))
  const delivery = task.materials.find((material) => material.id === deliveryFileId && material.kind === 'delivery' && material.status === 'ready' && !material.ignoredReason)
  const deliveryRowId = batch.rowIds[0]
  const deliveryBatch = observationFor(delivery, 'batch', deliveryRowId)
  const deliveryDate = observationFor(delivery, 'date', deliveryRowId)
  return <div className="butter-candidates"><strong>候选资料关联</strong>{batch.candidates.map((candidate) => {
    const material = task.materials.find((item) => item.id === candidate.fileId)
    const candidateBatch = observationFor(material, 'batch', candidate.rowId)
    const candidateDate = observationFor(material, 'date', candidate.rowId)
    const evidence = observationFor(material, check.field, candidate.rowId)
    const evidenceKey = evidence ? `${evidence.evidence.fileId}:${evidence.evidence.id}` : ''
    const screenshotReady = Boolean(evidence && evidenceReady[evidenceKey])
    const label = `候选资料：${material?.name || '当前资料'}，${check.label}`
    return <article className="butter-candidate" key={`${candidate.fileId}-${candidate.rowId}`}><strong>{kindLabel(candidate.kind)}：{material?.name || '当前资料'}</strong><div className="butter-candidate-values"><span>送货单批次：{deliveryBatch?.raw || '未识别'}</span><span>送货单生产日期：{deliveryDate?.raw || '未识别'}</span><span>候选批次：原值 {candidateBatch?.raw || '未识别'}{candidateBatch && candidateBatch.raw !== candidateBatch.value ? `；当前识别值 ${candidateBatch.value || '未识别'}` : ''}</span><span>候选生产日期：原值 {candidateDate?.raw || '未识别'}{candidateDate && candidateDate.raw !== candidateDate.value ? `；当前识别值 ${candidateDate.value || '未识别'}` : ''}</span></div>{evidence ? <EvidenceImage key={`${task.revision}:${evidenceKey}`} evidence={evidence.evidence} generation={generation} label={label} tone="warning" onReady={ready} onPreview={preview} /> : <p className="butter-check-warning">候选资料没有可用的对应截图，暂不能关联。</p>}{evidence && !screenshotReady ? <p className="butter-check-warning">候选截图加载完成后才能关联。</p> : null}<Button disabled={busy || !screenshotReady} onClick={() => associate({ ...candidate, batchId: batch.id })}>关联此资料</Button></article>
  })}</div>
}
function Association({ open, task, source, busy, close, submit }: { open: boolean; task: Task; source?: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }; busy: boolean; close: () => void; submit: (batchId: string, candidate: { fileId: string; rowId: string; kind: DocumentKind }) => void }) { const [batchId, setBatchId] = useState(source?.batchId ?? task.batches[0]?.id ?? ''); useEffect(() => { setBatchId(source?.batchId ?? task.batches[0]?.id ?? '') }, [source?.batchId, task.batches]); return <Modal mobilePresentation="sheet" title="确认资料关联" open={open} onClose={close}><p>人工关联不会消除原件中的号码冲突，保存后会重新计算核对结果。</p><SelectField label="关联批次" value={batchId} onChange={setBatchId} options={task.batches.map((batch) => ({ value: batch.id, label: `${batch.number} / ${batch.date}` }))} sortOptions={false} /><ModalActions><Button onClick={close}>取消</Button><Button disabled={busy || !batchId || !source} variant="primary" onClick={() => { if (source) submit(batchId, source) }} loading={busy}>确认关联</Button></ModalActions></Modal> }
