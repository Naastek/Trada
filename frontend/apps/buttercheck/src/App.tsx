import type { EvidenceTone } from '@trada/ui/evidence'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { TableViewSyncProvider } from './TableViewSyncProvider'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarUserMenu, SidebarUserMenuAction, AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { LogOut, ScanSearch } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button } from '@trada/ui/controls'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { createToastDispatcher } from '@trada/ui/toast'
import { ApiError, BUTTERCHECK_SESSION_EXPIRED_EVENT, BUTTERCHECK_TOAST_EVENT, BUTTERCHECK_WORKSPACE_INVALID_EVENT, buttercheckApi, protectedBlob, type Evidence, type Material, type Task } from './api'
import type { ButtercheckDialog } from './ButtercheckMainContent'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import { clearButtercheckSessionCache, readCachedButtercheckActor, writeCachedButtercheckActor } from './sessionDataCache'

const ButtercheckMainContent = lazy(() =>
  import('./ButtercheckMainContent').then((module) => ({ default: module.ButtercheckMainContent })),
)

const toast = createToastDispatcher(BUTTERCHECK_TOAST_EVENT)
const APP_BRAND = appBrandFor('buttercheck')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('buttercheck')
const MAX_PASTED_TEXT_LENGTH = 80_000

function setUrl(values: Record<string, string | null>) { const params = new URLSearchParams(window.location.search); Object.entries(values).forEach(([key, value]) => value ? params.set(key, value) : params.delete(key)); const search = params.toString(); window.history.replaceState(window.history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`) }

export default function App() {
  const [shellSnapshot] = useState(() => readShellSessionSnapshot())
  const [initialCachedActor] = useState(() => readCachedButtercheckActor(shellSnapshot?.authUserId))
  const [authUserId, setAuthUserId] = useState<string | null>(() => initialCachedActor?.authUserId ?? shellSnapshot?.authUserId ?? null)
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(() => initialCachedActor?.isPlatformAdmin === true)
  const [actor, setActor] = useState(() => initialCachedActor?.displayName ?? '')
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get('task')); const [task, setTask] = useState<Task | null>(null)
  const [batchId, setBatchId] = useState(() => new URLSearchParams(window.location.search).get('batch') ?? '')
  const [loading, setLoading] = useState(() => initialCachedActor === null); const [error, setError] = useState(''); const [authStatus, setAuthStatus] = useState<number | null>(null); const [busy, setBusy] = useState(false); const [collapsed, setCollapsed] = useState(false); const [menuOpen, setMenuOpen] = useState(false); const [dialog, setDialog] = useState<ButtercheckDialog>(null); const [previewZoom, setPreviewZoom] = useState(1); const [files, setFiles] = useState<File[]>([]); const [pastedText, setPastedText] = useState(''); const [evidenceReady, setEvidenceReady] = useState<Record<string, boolean>>({}); const [loggingOut, setLoggingOut] = useState(false); const [logoutError, setLogoutError] = useState(''); const [bootstrapEpoch, setBootstrapEpoch] = useState(0); const [sessionEnded, setSessionEnded] = useState(false)
  const sessionGeneration = useRef(0)
  const backendGeneration = useRef<number | null>(null)
  const sessionChannel = useRef<BroadcastChannel | null>(null)
  const [backendGenerationValue, setBackendGenerationValue] = useState<number | null>(null)
  const previewUrls = useRef(new Set<string>())
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: !loading && Boolean(actor) && !loggingOut, passAuthKeepAlive: buttercheckApi.refreshPassAuthSession, sessionExpiredEventName: BUTTERCHECK_SESSION_EXPIRED_EVENT })
  function isSessionCurrent(generation: number) { return generation === sessionGeneration.current }
  function retainPreviewUrl(url: string) { previewUrls.current.add(url) }
  function releasePreviewUrl(url?: string) { if (url && previewUrls.current.delete(url)) URL.revokeObjectURL(url) }
  function currentBackendGeneration() { const generation = backendGeneration.current; if (!generation) throw new ApiError('当前核对会话已失效，请重新开始。', 409); return generation }
  function clearCurrentCheck() { sessionGeneration.current += 1; backendGeneration.current = null; setBackendGenerationValue(null); previewUrls.current.forEach((url) => URL.revokeObjectURL(url)); previewUrls.current.clear(); setTask(null); setSelectedId(null); setBatchId(''); setFiles([]); setPastedText(''); setEvidenceReady({}); setDialog(null); setBusy(false); setUrl({ task: null, batch: null, tab: null }) }
  function clearLocalSession() { clearCurrentCheck(); setAuthUserId(null); setActor(''); setIsPlatformAdmin(false) }
  function applyTask(next: Task, generation = sessionGeneration.current) { if (!isSessionCurrent(generation)) return; setTask(next); setSelectedId(next.id); const abnormal = next.batches.find((item) => next.checks.some((check) => check.batchId === item.id && check.status !== 'consistent')); const batch = next.batches.some((item) => item.id === batchId) ? batchId : abnormal?.id ?? next.batches[0]?.id ?? ''; setBatchId(batch); setUrl({ task: next.id, batch, tab: null }) }
  async function refreshTask(id = selectedId) { if (!id) return; const generation = sessionGeneration.current; const next = await buttercheckApi.task(id, currentBackendGeneration()); applyTask(next.task, generation) }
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
        writeShellSessionSnapshot({ authUserId: nextActor.authUserId, displayName: nextActor.displayName, isPlatformAdmin: nextActor.isPlatformAdmin === true })
        writeCachedButtercheckActor({ authUserId: nextActor.authUserId, displayName: nextActor.displayName, isPlatformAdmin: nextActor.isPlatformAdmin === true })
        const requested = selectedId && nextTasks.some((item) => item.id === selectedId) ? selectedId : nextTasks[0]?.id ?? null
        setSelectedId(requested)
        if (requested) {
          const { task: detail } = await buttercheckApi.task(requested, nextBackendGeneration)
          if (active) applyTask(detail, generation)
        } else setUrl({ task: null, batch: null, tab: null })
      } catch (cause) {
        if (!active || !isSessionCurrent(generation)) return
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
          clearShellSessionSnapshot()
          clearButtercheckSessionCache()
          setAuthStatus(cause.status)
        } else if (cause instanceof ApiError && cause.status === 409) setError('当前核对已在另一页面更新，请重新加载。')
        else setError(cause instanceof ApiError ? cause.message : '为了黄油！加载失败')
      } finally {
        if (active && isSessionCurrent(generation)) setLoading(false)
      }
    })()
    return () => { active = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrapEpoch])
  useEffect(() => { if (!task || task.status !== 'processing') return; const taskId = task.id; const generation = sessionGeneration.current; const timer = window.setInterval(() => { const backend = backendGeneration.current; if (backend) void buttercheckApi.task(taskId, backend).then(({ task: next }) => applyTask(next, generation)).catch(() => undefined) }, 2500); return () => window.clearInterval(timer)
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!sessionExpired) return
    setSessionEnded(true)
    const backend = backendGeneration.current
    clearLocalSession(); if (backend) void buttercheckApi.clearSession(backend).catch(() => undefined)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionExpired])
  useEffect(() => {
    const onPageHide = () => { const backend = backendGeneration.current; clearLocalSession(); if (backend) void buttercheckApi.clearSession(backend, { keepalive: true }).catch(() => undefined) }
    const onPageShow = (event: PageTransitionEvent) => { if (!event.persisted) return; clearLocalSession(); setLoading(true); setBootstrapEpoch((current) => current + 1) }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => { window.removeEventListener('pagehide', onPageHide); window.removeEventListener('pageshow', onPageShow) }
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
      clearShellSessionSnapshot()
      clearButtercheckSessionCache()
      notifySessionRevoked()
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`)
    } catch (cause) {
      if (isSessionCurrent(generation)) setLogoutError(cause instanceof ApiError ? cause.message : '退出失败，请重试。')
    } finally {
      if (isSessionCurrent(generation)) setLoggingOut(false)
    }
  }
  async function openOriginal(material: Material) { const generation = sessionGeneration.current; try { const blob = await protectedBlob(material.originalUrl, currentBackendGeneration()); if (!isSessionCurrent(generation)) return; setPreviewZoom(1); if (material.textContent !== undefined || blob.type.startsWith('text/')) { const text = material.textContent ?? await blob.text(); if (isSessionCurrent(generation)) setDialog({ kind: 'preview', imageLabel: `文字原文：${material.name}`, textPreview: text }); return } const imageUrl = URL.createObjectURL(blob); if (!isSessionCurrent(generation)) { URL.revokeObjectURL(imageUrl); return } retainPreviewUrl(imageUrl); setDialog({ kind: 'preview', imageUrl, imageLabel: `原件：${material.name}`, documentPreview: !blob.type.startsWith('image/') }) } catch (cause) { if (isSessionCurrent(generation)) toast(cause instanceof ApiError ? cause.message : '原件加载失败，请重试。', 'error') } }
  async function openEvidence(evidence: Evidence, label: string, tone: EvidenceTone = 'neutral') { const generation = sessionGeneration.current; try { const blob = await protectedBlob(evidence.pageUrl, currentBackendGeneration()); if (!isSessionCurrent(generation)) return; setPreviewZoom(1); const imageUrl = URL.createObjectURL(blob); if (!isSessionCurrent(generation)) { URL.revokeObjectURL(imageUrl); return } retainPreviewUrl(imageUrl); setDialog({ kind: 'preview', imageUrl, imageLabel: `${label}，第 ${evidence.page} 页`, region: evidence, page: evidence.page, tone }) } catch (cause) { if (isSessionCurrent(generation)) toast(cause instanceof ApiError ? cause.message : '原件加载失败，请重试。', 'error') } }
  function closeSupplement() {
    if (busy) return
    setFiles([])
    setPastedText('')
    setDialog(null)
  }

  if (sessionExpired || sessionEnded) return <FullscreenState><SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`} /></FullscreenState>
  if (loading && !shellSnapshot) return <FullscreenState loading><LoadingState message="正在加载 Buttercheck…" /></FullscreenState>
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="buttercheck" />
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading="尚未开通 Buttercheck 访问权限" message="请联系系统管理员在 PassAuth（账号）开通 Buttercheck（为了黄油！）访问权限。" />
  if (!loading && !actor) return <FullscreenState><ErrorState message={error || `${APP_BRAND.subtitle}加载失败`} action={<Button onClick={() => window.location.reload()}>重试</Button>} /></FullscreenState>
  const hasMaterials = Boolean(task?.materials.length)
  const shellDisplayName = actor || shellSnapshot?.displayName || ''
  const shellAdmin = actor ? isPlatformAdmin : shellSnapshot?.isPlatformAdmin === true
  const shellAuthUserId = authUserId ?? shellSnapshot?.authUserId ?? null
  const navItem = (mobile = false) => <button aria-current="page" className={mobile ? 'mobile-menu__item mobile-menu__item--active' : 'nav-item nav-item--active'} type="button" title="即时核对"><ScanSearch size={16} /><span>即时核对</span></button>
  return <AccountThemeProvider toastEventName="buttercheck:toast" authUserId={shellAuthUserId}><TableViewSyncProvider toastEventName="buttercheck:toast" authUserId={shellAuthUserId} userLabel={shellDisplayName}><FeishuSettingsProvider key={shellDisplayName} disabled={loading || sessionExpired}><AppShell appSwitchOptions={APP_SWITCH_OPTIONS} brand={APP_BRAND} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} version={getAppReleaseVersion('buttercheck')} nav={<nav aria-label={`${APP_BRAND.subtitle}主导航`} className="nav-list butter-nav">{navItem()}</nav>} footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: shellDisplayName, role: shellAdmin ? '系统管理员' : '普通用户' }}>
<p className="butter-exit-note">退出后将清除当前核对内容</p>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={15} />} label="退出登录" onClick={() => void logout()} />
</SidebarUserMenu>} mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen((value) => !value), subtitle: hasMaterials ? '当前资料' : '上传资料', menu: <>{navItem(true)}<p className="butter-exit-note">退出后将清除当前核对内容</p><MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }} overlay={<>{logoutError && !sessionExpired ? <ErrorState className="logout-error-banner" message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} /> : null}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.buttercheck}`} /></>}>
    {loading ? (
      <LoadingState variant="page" message="正在加载 Buttercheck…" />
    ) : (
      <ContentRefreshTransition transitionKey={`${task?.id ?? 'empty'}:${batch?.id ?? 'none'}`}>
        <Suspense fallback={<LoadingState variant="page" message="正在加载 Buttercheck…" />}>
          <ButtercheckMainContent
            task={task}
            batch={batch}
            checks={checks}
            hasMaterials={hasMaterials}
            backendGenerationValue={backendGenerationValue}
            busy={busy}
            error={error}
            dialog={dialog}
            previewZoom={previewZoom}
            files={files}
            pastedText={pastedText}
            evidenceReady={evidenceReady}
            currentBackendGeneration={currentBackendGeneration}
            onClearError={() => setError('')}
            onSetDialog={setDialog}
            onSetPreviewZoom={setPreviewZoom}
            onSetFiles={setFiles}
            onSetPastedText={setPastedText}
            onSetBatchId={setBatchId}
            onEvidenceReady={(id, ok) => setEvidenceReady((current) => ({ ...current, [id]: ok }))}
            onOpenOriginal={(material) => void openOriginal(material)}
            onOpenEvidence={(evidence, imageLabel, tone) => void openEvidence(evidence, imageLabel, tone)}
            onMutate={(work, message, onSuccess) => void mutate(work, message, onSuccess)}
            onUploadFiles={(supersedes) => void uploadFiles(supersedes)}
            onRestartCheck={() => void restartCheck()}
            onCloseSupplement={closeSupplement}
          />
        </Suspense>
      </ContentRefreshTransition>
    )}
  </AppShell></FeishuSettingsProvider></TableViewSyncProvider></AccountThemeProvider>
}
