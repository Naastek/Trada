import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LogOut } from 'lucide-react'
import { AppShell } from '../../src/shell'
import { IconButton } from '../../src/controls'
import '../../src/styles.css'

// Uses real shared chrome and each consumer's CSS, with synthetic navigation.
// No API, authentication, database, or persisted data is used.
const params = new URLSearchParams(location.search)
const app = params.get('app') ?? 'folio'
const count = params.has('long') ? 60 : 6
const appStyles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
if (app !== 'scaffold') {
  const loadStyle = appStyles[`../../../../frontend/apps/${app}/src/${cssName}.css`]
  if (!loadStyle) throw new Error(`Missing stylesheet for ${app}`)
  await loadStyle()
}
const style = document.createElement('style')
style.textContent = '.fixture-result { white-space: pre-wrap; padding: 24px; } .scaffold-nav { display: grid; gap: 6px; }'
if (params.has('baseline')) style.textContent += '.sidebar-navigation { display: contents; }'
document.head.append(style)

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
function Fixture() {
  const [collapsed, setCollapsed] = useState(params.has('collapsed'))
  const [menuOpen, setMenuOpen] = useState(false)
  const [result, setResult] = useState('Running')
  const items = Array.from({ length: count }, (_, i) => app === 'folio'
    ? <button className="folio-nav__item" key={i} type="button">示例导航 {i + 1}</button>
    : <button className="nav-item" key={i} type="button"><span>示例导航 {i + 1}</span></button>)
  const navClass = app === 'folio' ? 'folio-nav' : app === 'scaffold' ? 'scaffold-nav' : 'nav-list'
  const navigation = <><nav aria-label="示例主导航" className={navClass}>{items}</nav>{app === 'formdesk' ? <nav className="nav-list sidebar-account-nav" aria-label="示例账号导航"><button className="nav-item" type="button">示例账号</button></nav> : null}</>
  useEffect(() => {
    let cancelled = false
    async function check() {
      await document.fonts.ready
      await frame()
      await frame()
      const sidebar = document.querySelector<HTMLElement>('.sidebar')!
      const nav = document.querySelector<HTMLElement>('.sidebar-navigation')!
      const footer = document.querySelector<HTMLElement>('.sidebar-end')!
      const checks: Record<string, boolean> = {}
      const desktop = matchMedia('(min-width: 1024px)').matches
      if (desktop) {
        const bottom = footer.getBoundingClientRect().bottom
        checks.footerAtBottom = Math.abs(sidebar.getBoundingClientRect().bottom - bottom - parseFloat(getComputedStyle(sidebar).paddingBottom)) < 2
        checks.footerVisible = bottom <= innerHeight + 1
        checks.navigationAboveVersion = nav.getBoundingClientRect().bottom <= (document.querySelector('.sidebar-version')?.getBoundingClientRect().top ?? footer.getBoundingClientRect().top) + 1
        checks.noHorizontalNavOverflow = nav.scrollWidth <= nav.clientWidth + 1
        if (app === 'formdesk') {
          const mainLast = nav.querySelector('nav:first-child button:last-child')!
          const accountFirst = nav.querySelector('.sidebar-account-nav button')!
          checks.navGroupsDoNotOverlap = mainLast.getBoundingClientRect().bottom <= accountFirst.getBoundingClientRect().top
        }
        if (count > 20) {
          nav.scrollTop = nav.scrollHeight
          await frame()
          checks.longNavScrolls = nav.scrollTop > 0
          checks.footerDoesNotMove = Math.abs(footer.getBoundingClientRect().bottom - bottom) < 1
          const lastButton = nav.querySelector('nav:last-child button:last-child')!
          checks.lastNavReachable = lastButton.getBoundingClientRect().bottom <= nav.getBoundingClientRect().bottom + 1
            && lastButton.getBoundingClientRect().top >= nav.getBoundingClientRect().top
        }
      } else {
        checks.desktopHidden = getComputedStyle(sidebar).display === 'none'
        checks.mobileHeaderVisible = document.querySelector('.mobile-header')!.getBoundingClientRect().height > 0
      }
      const passed = Object.values(checks).every(Boolean)
      if (!cancelled) {
        document.documentElement.dataset.result = passed ? 'pass' : 'fail'
        setResult(JSON.stringify({ app, count, collapsed, desktop, passed, checks }, null, 2))
      }
    }
    void check()
    return () => { cancelled = true }
  }, [collapsed])
  return <AppShell brand={{ title: app, subtitle: '侧栏验收示例' }} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)} nav={navigation} appSwitchOptions={[{ key: 'folio', label: 'Folio', description: '资料中心', href: '#folio', current: true }]} version="1.0.0" footer={<><div><strong>示例账号</strong><span>管理员</span></div><IconButton label="示例退出" icon={<LogOut size={15} />} onClick={() => {}} /></>} mobile={{ menuOpen, onToggleMenu: () => setMenuOpen(!menuOpen), menu: navigation }}><pre className="fixture-result" aria-label="布局回归结果">{result}</pre></AppShell>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
