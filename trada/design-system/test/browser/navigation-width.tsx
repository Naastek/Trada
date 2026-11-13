import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Package } from 'lucide-react'
import { ScrollArea } from '../../src/scrollArea'
import { AppShell } from '../../src/shell'
import '../../src/styles.css'

// 真实共享壳层和应用 CSS；导航结构按各消费方构造，无 API 或业务资料。
const params = new URLSearchParams(location.search)
const app = params.get('app') ?? 'stoka'
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles,styles.entry}.css')
const filename = app === 'platform' ? 'styles.entry' : ['stoka', 'formdesk', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
await styles[`../../../../frontend/apps/${app}/src/${filename}.css`]()
const labels = ['库存与在途', '产品', '用于验证超长名称省略而不撑宽导航的示例记录'.repeat(3)]
function Fixture() {
  const [collapsed, setCollapsed] = useState(params.has('collapsed'))
  const [open, setOpen] = useState(false)
  const [clicked, setClicked] = useState('')
  const items = (mobile = false) => labels.map((label, index) => <button key={label} type="button" data-index={index}
    className={`${mobile ? 'mobile-menu__item' : `nav-item${app === 'platform' ? ' passauth-nav-item' : ''}`} ${index === 0 ? (mobile ? 'mobile-menu__item--active' : 'nav-item--active') : ''}`}
    onClick={() => setClicked(String(index))}><Package size={17} /><span className={app === 'platform' ? 'passauth-nav-label' : undefined}>{label}</span>{index === 0 && app === 'folio' ? <span className="trada-pending-count">3</span> : null}</button>)
  const nav = () => {
    const buttons = items()
    if (app === 'label') return buttons[0]
    let children = buttons
    if (app === 'stoka') return <nav className="nav-list"><section className="nav-group"><div className="nav-group-title">数据录入</div><div className="nav-group-items">{buttons.map((button, i) => <div key={i} className={i === 2 ? 'nav-item-with-badges' : undefined}>{button}{i === 2 ? <small>示例预警</small> : null}</div>)}</div></section></nav>
    if (app === 'expenses') children = [<div className="nav-group" key="group"><span className="nav-group__label">工作台</span>{buttons}</div>]
    if (app === 'richer') children = [<section className="richer-nav-group" key="group"><span className="richer-nav-group__label">工作台</span>{buttons}</section>]
    const className = app === 'folio' ? 'folio-nav' : app === 'platform' ? 'passauth-sidebar-nav' : 'nav-list'
    return <><nav className={className}>{children}</nav>{app === 'formdesk' ? <nav className="nav-list sidebar-account-nav"><button className="nav-item" type="button"><Package size={17} /><span>账号</span></button></nav> : null}</>
  }
  const mobile = app === 'richer' ? <div className="richer-mobile-menu-content"><ScrollArea className="richer-mobile-menu__nav-scroll-area" viewportClassName="richer-mobile-menu__nav"><section className="richer-nav-group">{items()}</section></ScrollArea><div className="richer-mobile-menu__footer">示例账号</div></div> : app === 'expenses' ? <div className="mobile-menu__group"><span className="mobile-menu__group-label">工作台</span>{items(true)}</div> : items(true)
  if (app === 'platform') return <div className={collapsed ? 'passauth-layout passauth-layout--sidebar-collapsed' : 'passauth-layout'}>
    <header className="mobile-header passauth-mobile-header"><span>PassAuth</span><button className="mobile-menu-toggle" onClick={() => setOpen(!open)}>菜单</button>{open ? <ScrollArea as="nav" className="mobile-menu" viewportClassName="mobile-menu__viewport">{mobile}</ScrollArea> : null}</header>
    <ScrollArea as="aside" className="passauth-sidebar-scroll-area" viewportClassName="passauth-sidebar">
      <div className="passauth-sidebar-top"><div className="passauth-sidebar-brand">PassAuth</div><button onClick={() => setCollapsed(!collapsed)}>收起</button></div>
      <ScrollArea as="nav" className="passauth-sidebar-nav-scroll-area" viewportClassName="passauth-sidebar-nav">{items()}</ScrollArea>
    </ScrollArea><main className="passauth-main"><output data-clicked={clicked}>{clicked}</output></main>
  </div>
  return <AppShell collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)}
    collapsedModifier={app === 'stoka' ? 'app-shell--collapsed' : 'app-shell--sidebar-collapsed'}
    brand={{ title: app, subtitle: '导航宽度示例' }} nav={nav()} appSwitchOptions={[]} version="1.0.0"
    footer={<span>示例账号</span>} mobile={{ menuOpen: open, onToggleMenu: () => setOpen(!open), menu: mobile }}>
    <output data-clicked={clicked}>{clicked}</output>
  </AppShell>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
