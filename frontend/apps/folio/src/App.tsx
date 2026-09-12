import { useEffect, useState } from 'react'
import { AppShell } from '@trada/ui/shell'
import { EmptyState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'

const APP_LABEL = "资料中心"
const NAVIGATION = [{ view: 'overview', label: '概览' }] as const
type View = (typeof NAVIGATION)[number]['view']

function readViewFromUrl(): View {
  const requested = new URLSearchParams(window.location.search).get('view')
  return NAVIGATION.some((item) => item.view === requested) ? requested as View : 'overview'
}

function replaceViewInUrl(view: View) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', view)
  const search = params.toString()
  window.history.replaceState(window.history.state, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash)
}

export default function App() {
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [view, setView] = useState<View>(readViewFromUrl)
  useEffect(() => { replaceViewInUrl(view) }, [view])
  const navigation = NAVIGATION.map((item) => (
    <button
      aria-current={view === item.view ? 'page' : undefined}
      className={view === item.view ? 'scaffold-nav__item scaffold-nav__item--active' : 'scaffold-nav__item'}
      key={item.view}
      onClick={() => setView(item.view)}
      type="button"
    >
      {item.label}
    </button>
  ))

  return (
    <AppShell
      appSwitchOptions={[]}
      brand={{ title: APP_LABEL }}
      collapsed={collapsed}
      footer={null}
      version=""
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((value) => !value),
        menu: navigation,
      }}
      nav={<nav aria-label={APP_LABEL + ' 主导航'} className="scaffold-nav">{navigation}</nav>}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
    >
      <Page title={APP_LABEL}>
        <EmptyState
          title={APP_LABEL + ' 尚未启用'}
          message="当前资料请继续在原应用中维护。"
        />
      </Page>
    </AppShell>
  )
}
