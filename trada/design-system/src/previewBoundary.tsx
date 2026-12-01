import { LayoutGrid, LogOut, ShieldAlert } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { BrowserPreviewController } from '@trada/shared/browserTransport'
import type { AppKey } from '@trada/shared/appManifest'
import { appBrandFor, appSwitchOptionsFor, TRADA_OVERVIEW_PATH } from './appSwitch'
import { Button } from './controls'
import { AppShell } from './shell'
import { Page, Panel } from './surfaces'
import { FullscreenState, LoadingState } from './states'
import { PreviewChromeContext } from './previewContext'
import { SidebarPreviewAction, ReadOnlyPreviewBanner, ReadOnlyPreviewDialog } from './readOnlyPreview'
import { SidebarUserMenu, SidebarUserMenuAction } from './userMenu'

/** Shared presentation and lifecycle; the controller owns session transport, apps own restricted content. */
export function ReadOnlyPreviewBoundary({ controller, appKey, blockedReason, children }: {
  controller: BrowserPreviewController
  appKey: AppKey
  blockedReason?: string
  children: ReactNode
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch { setError('操作未完成，请重试') } finally { setBusy(false) }
  }
  const action = state.canStart && !state.context && !state.invalid ? <SidebarPreviewAction disabled={busy} onOpen={() => setOpen(true)} /> : null
  const banner = state.context ? <ReadOnlyPreviewBanner targetName={state.context.target.displayName || state.context.target.username}
    actorName={state.context.actor.displayName || state.context.actor.username} expiresAt={state.context.expiresAt} expired={state.invalid}
    busy={busy} error={error || state.error} onExit={() => void run(controller.exit)} /> : null
  const options = appSwitchOptionsFor(appKey).filter((option) => !state.context || state.modules.some((key) => key === option.key) || option.key === 'passauth')
  const hasModuleAccess = state.modules.some(key => key === appKey)
  const restricted = state.invalid || (state.context && (blockedReason || (appKey !== 'passauth' && !hasModuleAccess)))
  const brand = appBrandFor(appKey)
  const targetDisplayName = state.context?.target.displayName || state.context?.target.username || '用户视图'
  const targetUsername = state.context?.target.username
  const content = state.pending ? <FullscreenState loading><LoadingState message="正在校验用户视图" /></FullscreenState> : restricted ? (
    <AppShell brand={brand} collapsed={collapsed}
      onToggleCollapsed={() => setCollapsed(!collapsed)}
      nav={<nav className="nav-list" aria-label="受限视图导航"><button type="button" className="nav-item nav-item--active" aria-current="page"><ShieldAlert size={16} aria-hidden="true" /><span>查看范围</span></button></nav>}
      appSwitchOptions={options} version=""
      footer={<SidebarUserMenu userIdentity={{ displayName: targetDisplayName, username: targetUsername, role: state.invalid ? '模拟已失效' : '只读模拟' }}>
        <SidebarUserMenuAction disabled={busy} icon={<LogOut size={15} aria-hidden="true" />} label={busy ? '正在退出…' : '退出模拟'} onClick={() => void run(controller.exit)} />
      </SidebarUserMenu>}
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen(!menuOpen),
        menu: <>
          <button type="button" className="mobile-menu__item" onClick={() => window.location.assign(TRADA_OVERVIEW_PATH)}><LayoutGrid size={16} aria-hidden="true" /><span>所有应用</span></button>
          <button type="button" className="mobile-menu__item" disabled={busy} onClick={() => void run(controller.exit)}><LogOut size={16} aria-hidden="true" /><span>{busy ? '正在退出…' : '退出模拟'}</span></button>
        </>,
      }}>
      <Page title={state.invalid ? '模拟身份需要重新确认' : '只读模拟'}>
        <Panel title="查看范围">{state.invalid ? state.error || '模拟已到期或权限已变化，请退出模拟' :
          appKey !== 'passauth' && !hasModuleAccess ? '目标用户没有此应用的访问权限' : blockedReason}</Panel>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {!state.invalid ? <Button onClick={() => window.location.assign(TRADA_OVERVIEW_PATH)}>返回所有应用</Button> : null}
          {!state.context ? <Button onClick={() => void run(controller.exit)}>退出模拟</Button> : null}
          {state.invalid ? <Button onClick={() => void controller.refresh()}>重新校验</Button> : null}
        </div>
      </Page>
    </AppShell>
  ) : children
  return <PreviewChromeContext.Provider value={{ action, banner, onOpenPreview: action ? () => setOpen(true) : undefined, previewBusy: busy, refreshIdentity: controller.refresh }}>
    {content}
    <ReadOnlyPreviewDialog open={open && !state.context} onClose={() => setOpen(false)} accounts={state.accounts} selectedAccountId={selected}
      onSelectAccount={setSelected} busy={busy} error={error || state.error} onStart={() => void run(() => controller.start(selected))} />
  </PreviewChromeContext.Provider>
}
