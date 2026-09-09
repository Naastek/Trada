import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowLeft, Check, ChevronRight, CircleHelp, Grid2X2, Layers, LayoutDashboard, LogOut, RotateCcw, Sparkles, X } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Modal, ModalActions, Page, useDialogFocusLifecycle } from '@trada/ui/surfaces'
import manifest from '../../../trada/foundation/shared/src/app-manifest.json'
import { currentAnnouncement, demoCatalog, receiptKey, recordReceipt, scenarios, shouldAnnounce } from './model'
import type { GuideStep, Receipts } from './model'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import './style.css'

const apps = manifest.apps.filter(app => app.runtimeEnabled)
const storageKey = 'trada:user-guide:review-prototype:v1'
const labels: Record<string, string> = { stoka: '全盘透视', formdesk: '制单工作台', seal: '用印工作台', expenses: '报销工作台', richer: '业务中心', calculator: '盈利测算', passauth: '账号中心' }
function readReceipts(): Receipts {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? '{}') } catch { return {} }
}

function Tour({ steps, index, onMove, onExit }: { steps: GuideStep[]; index: number; onMove: (n: number) => void; onExit: (completed: boolean) => void }) {
  const step = steps[index]
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight })
  const { containerRef, handleDialogKeyDown } = useDialogFocusLifecycle<HTMLDivElement>({ open: true, onClose: () => onExit(false) })
  const cardRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const target = document.querySelector<HTMLElement>(`[data-guide="${step.target}"]`)
    target?.scrollIntoView({ block: 'center', behavior: 'instant' })
    const update = () => { setRect(target?.getBoundingClientRect() ?? null); setSize({ width: window.innerWidth, height: window.innerHeight }) }
    update()
    const observer = new ResizeObserver(update)
    if (target) observer.observe(target)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => { observer.disconnect(); window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true) }
  }, [step.target])
  const narrow = size.width < 700
  const width = Math.min(352, size.width - 24)
  const height = cardRef.current?.offsetHeight ?? 230
  const left = rect ? Math.min(Math.max(12, rect.left > 260 ? rect.left : rect.right + 18), size.width - width - 12) : 12
  const top = rect ? Math.max(12, Math.min(rect.bottom + 16, size.height - height - 16)) : 110
  return <div className="ug-tour-layer" ref={containerRef}>
    {rect && <div className="ug-spotlight" style={{ left: rect.left - 5, top: rect.top - 5, width: rect.width + 10, height: rect.height + 10 }}><span>{index + 1}</span></div>}
    <section ref={cardRef} role="dialog" aria-modal="true" aria-label={`使用引导 · 第 ${index + 1} 步`} tabIndex={-1} onKeyDown={handleDialogKeyDown} className="ug-tour-card" style={narrow ? { left: 12, right: 12, bottom: 12 } : { left, top, width }}>
      <div className="ug-tour-meta"><span>页面引导</span><span>{index + 1} / {steps.length}</span><button onClick={() => onExit(false)} aria-label="关闭引导"><X size={16}/></button></div>
      <h2>{rect ? step.title : '当前页面无法定位'}</h2><p>{rect ? step.body : '此处暂不可用。可结束引导，稍后从版本号重新开始。'}</p>
      <div className="ug-tour-actions"><button className="ug-text-button" onClick={() => onExit(false)}>跳过引导</button><div>{index > 0 && <Button onClick={() => onMove(index - 1)} icon={<ArrowLeft size={14}/>}>上一步</Button>}<Button variant="primary" onClick={() => index === steps.length - 1 || !rect ? onExit(!!rect) : onMove(index + 1)}>{!rect ? '结束引导' : index === steps.length - 1 ? '完成' : '下一步'}<ArrowRight size={14}/></Button></div></div>
      <div className="ug-progress">{steps.map((item, i) => <span key={item.id} className={i <= index ? 'is-done' : ''}/>)}</div>
    </section>
  </div>
}

function App() {
  const initial = new URLSearchParams(location.search)
  const [appKey, setAppKey] = useState(apps.some(app => app.key === initial.get('app')) ? initial.get('app')! : 'stoka')
  const [scenario, setScenario] = useState(initial.get('scenario') ?? 'stoka-only')
  const [user, setUser] = useState('演示用户 A')
  const [ready, setReady] = useState(true)
  const [receipts, setReceipts] = useState<Receipts>(readReceipts)
  const [modal, setModal] = useState<'announcement' | 'history' | 'guide' | null>(null)
  const [tourIndex, setTourIndex] = useState<number | null>(null)
  const [view, setView] = useState('总览')
  const [tab, setTab] = useState('更新内容')
  const [storageAvailable, setStorageAvailable] = useState(true)
  const entry = currentAnnouncement(demoCatalog(scenario), appKey)
  const receipt = entry ? receipts[receiptKey(user, entry)] : undefined
  const currentApp = apps.find(app => app.key === appKey)!
  useEffect(() => {
    const url = new URL(location.href); url.searchParams.set('app', appKey); url.searchParams.set('scenario', scenario); history.replaceState(null, '', url)
  }, [appKey, scenario])
  useEffect(() => {
    setTourIndex(null)
    setModal(shouldAnnounce(entry, user, receipts, ready) ? 'announcement' : null)
    // Receipts change as a direct consequence of close/start, not another login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appKey, scenario, user, ready])
  function save(next: Receipts) {
    setReceipts(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageAvailable(true) } catch { setStorageAvailable(false) }
  }
  function dismiss() { if (entry && modal !== 'guide') save(recordReceipt(receipts, user, entry)); setModal(null) }
  function startTour() { if (!entry || !ready) return; dismiss(); setView('总览'); setTourIndex(0) }
  function finishTour(completed: boolean) { if (entry) save(recordReceipt(receipts, user, entry, completed ? 'completed' : 'skipped')); setTourIndex(null) }
  function reset() { save({}); setTourIndex(null); setReady(true); setModal(entry ? 'announcement' : null) }
  function replayLogin() { setTourIndex(null); setReady(true); setModal(shouldAnnounce(entry, user, receipts, true) ? 'announcement' : null) }
  const tourOpen = tourIndex !== null && !!entry && ready
  return <>
    <div className="ug-review-top"><div><span className="ug-review-dot"/><strong>Trada · User guide</strong><span>交互评审稿</span></div><span>示例内容 · 尚未接入正式 App</span></div>
    <div className="ug-layout" inert={tourOpen || modal !== null || !ready ? true : undefined}>
      <aside className="ug-sidebar">
        <div className="ug-brand"><span className="ug-brand-icon"><Layers size={21}/></span><strong>{currentApp.label}</strong></div>
        <span className="ug-nav-caption">工作区</span>
        <button data-guide="entry" className="ug-nav-item active" onClick={() => setView('总览')}><LayoutDashboard size={17}/>{labels[appKey]}</button>
        <button className="ug-nav-item" onClick={() => setView('总览')}><Grid2X2 size={17}/>记录列表</button>
        <div className="ug-sidebar-bottom"><button className="ug-version" onClick={() => { setTab('更新内容'); setModal('history') }}>v0.0.0 · 演示 <ChevronRight size={11}/></button><div className="ug-switch"><Layers size={16}/><span>切换软件</span><ChevronRight size={14}/></div><div className="ug-user"><span className="ug-avatar">A</span><div>{user}<small>本地演示</small></div><LogOut size={16}/></div></div>
      </aside>
      <main className="ug-main"><header className="ug-app-top"><span>{currentApp.label}<ChevronRight size={13}/>{labels[appKey]}</span><span className="ug-demo-label">演示数据</span></header>
        <Page title={labels[appKey]}>
          <div className="ug-workspace-tools"><div data-guide="views" className="ug-tabs">{['总览', '矩阵', '供需明细'].map(item => <button key={item} className={view === item ? 'active' : ''} onClick={() => setView(item)}>{appKey === 'stoka' ? item : ({ 总览: '全部', 矩阵: '待处理', 供需明细: '已完成' }[item])}</button>)}</div><Button icon={<CircleHelp size={15}/>} onClick={() => { setTab('使用指引'); setModal('guide') }}>使用指引</Button></div>
          <div className="ug-summary"><div><span>待关注</span><strong>3 <small>项</small></strong></div><div><span>待确认</span><strong>1 <small>项</small></strong></div><div><span>当前视角</span><strong className="ug-summary-text">{appKey === 'stoka' ? view : '记录列表'}</strong></div><div><span>最近读取</span><strong className="ug-summary-text">09:00 <small>演示</small></strong></div></div>
          <section className="ug-records" data-guide="records"><div className="ug-records-title"><strong>{appKey === 'stoka' ? '需要关注的供需' : '工作记录'}</strong><span>4 条演示记录</span></div><div className="ug-table-scroll"><table><thead><tr><th>状态</th><th>{appKey === 'stoka' ? '仓库 / SKU' : '项目'}</th><th>期间</th><th>关注原因</th><th></th></tr></thead><tbody>{['缺口', '缺口', '待确认', '已满足'].map((state, i) => <tr key={i}><td><span className={`ug-status status-${i}`}>{appKey === 'stoka' ? state : i < 3 ? '待处理' : '已完成'}</span></td><td><strong>{appKey === 'stoka' ? ['示例华东仓 / SKU-A', '示例华南仓 / SKU-B', '示例华北仓 / SKU-C', '示例华东仓 / SKU-D'][i] : `示例记录 00${i + 1}`}</strong></td><td>本周</td><td>{appKey === 'stoka' ? ['供给不足', '供给不足', '数据待核对', '—'][i] : '演示项目'}</td><td><ChevronRight size={14}/></td></tr>)}</tbody></table></div></section>
        </Page>
      </main>
      <aside className="ug-review-panel"><span className="ug-kicker">PREVIEW CONTROLS</span><h2>核对触发范围</h2><p>切换场景和 App，模拟每次进入工作区。</p><h3>本次更新</h3><div className="ug-scenarios">{scenarios.map(item => <button key={item.key} className={scenario === item.key ? 'active' : ''} onClick={() => { setScenario(item.key); setModal(null) }}><span className="ug-radio"/>{item.label}</button>)}</div><h3>当前 App</h3><div className="ug-apps">{apps.map(app => <button key={app.key} onClick={() => { setAppKey(app.key); setView('总览') }} className={appKey === app.key ? 'active' : ''}>{app.label}</button>)}</div><h3>模拟操作</h3><div className="ug-controls"><Button onClick={replayLogin}>再次登录当前 App</Button><Button onClick={() => setUser(user === '演示用户 A' ? '演示用户 B' : '演示用户 A')}>切换演示用户</Button><Button onClick={() => setReady(false)}>模拟会话失效</Button><Button icon={<RotateCcw size={14}/>} onClick={reset}>重置演示记录</Button></div><div className="ug-state" aria-live="polite"><strong>{entry ? (receipt?.dismissed ? '更新已读 · 不再自动弹出' : '有 App 更新 · 首次进入弹出') : '无需弹出更新'}</strong><dl><dt>当前账号</dt><dd>{user.slice(-1)}</dd><dt>公告</dt><dd>{entry ? entry.versionLabel : '无'}</dd><dt>引导</dt><dd>{{ unstarted: '未开始', skipped: '已跳过', completed: '已完成' }[receipt?.tour ?? 'unstarted']}</dd></dl>{!storageAvailable && <p>演示记录仅在当前页面保留，刷新后可能重新弹出。</p>}</div></aside>
    </div>
    <Modal open={modal !== null && ready} title={modal === 'announcement' ? `${currentApp.label} 更新了` : modal === 'guide' ? `${currentApp.label} · 使用指引` : `${currentApp.label} · 版本与指引`} onClose={dismiss} className="ug-update-modal" titleIcon={<Sparkles size={18}/>}>
      {modal === 'history' && <div className="ug-history-tabs">{['更新内容', '使用指引'].map(item => <button key={item} onClick={() => setTab(item)} className={tab === item ? 'active' : ''}>{item}</button>)}</div>}
      {entry ? <><div className="ug-release-meta"><span>{entry.versionLabel}</span><span>2026.09.09</span><span className="ug-demo-label">内容示意</span></div>{modal === 'guide' || (tab === '使用指引' && modal === 'history') ? <div className="ug-guide-menu"><span className="ug-guide-symbol">1 2 3</span><div><strong>认识{labels[appKey]}</strong><p>{entry.steps.length} 步 · 可随时结束或重看</p></div></div> : <><div className="ug-release-heading"><h2>{appKey === 'stoka' ? '更快找到需要关注的供需' : '熟悉你的工作台'}</h2><p>这次更新，先了解这几处变化。</p></div><ol className="ug-release-list">{entry.items.map((item, i) => <li key={item.title}><span>{String(i + 1).padStart(2, '0')}</span><div><strong>{item.title}</strong><p>{item.body}</p></div></li>)}</ol></>}<div className="ug-release-footer"><span><CircleHelp size={14}/>以后可从左下角版本号重看</span><ModalActions align="end"><Button onClick={dismiss}>知道了</Button>{entry.steps.length > 0 && <Button variant="primary" onClick={startTour}>开始引导<ArrowRight size={14}/></Button>}</ModalActions></div></> : <div className="ug-empty"><Check size={26}/><h2>暂无功能更新说明</h2><p>当前场景未发布此 App 的用户更新内容。</p><Button onClick={dismiss}>关闭</Button></div>}
    </Modal>
    {tourOpen && <Tour steps={entry.steps} index={tourIndex} onMove={setTourIndex} onExit={finishTour}/>}
    <Modal open={!ready} title="会话已失效" onClose={() => {}} hideCloseButton><p>重新登录后继续使用。</p><ModalActions><Button variant="primary" onClick={replayLogin}>模拟重新登录</Button></ModalActions></Modal>
  </>
}

createRoot(document.getElementById('root')!).render(<App/> )
