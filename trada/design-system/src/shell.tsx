import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftRight, ChevronDown, ChevronLeft, ChevronRight, LogOut, Menu, X } from 'lucide-react'
import { formatAppReleaseVersionLabel, RELEASE_METADATA, getReleaseHistory } from '@trada/shared/releaseVersions'
import { groupAppSwitchOptions, type TradaAppSwitchOption } from './appSwitch'
import { Button, IconButton } from './controls'
import { FloatingPopover } from './floating'
import { Modal } from './surfaces'
import { PreviewChromeContext } from './previewContext'
import { ThemeSelector } from './theme'
import { ScrollArea } from './scrollArea'

export { SidebarUserMenu, SidebarUserMenuAction } from './userMenu'
export type { SidebarUserIdentity } from './userMenu'

export { SidebarPreviewAction, ReadOnlyPreviewBanner, ReadOnlyPreviewDialog } from './readOnlyPreview'
export { ReadOnlyPreviewBoundary } from './previewBoundary'
export { usePreviewChrome } from './previewContext'

export type AppSwitchMenuOption = TradaAppSwitchOption & { current: boolean }

const MOBILE_NAVIGATION_FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function useMobileNavigationDisclosure({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const headerRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  const wasOpenRef = useRef(false)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        headerRef.current?.querySelector<HTMLElement>('.mobile-menu-toggle')?.focus()
      }
      wasOpenRef.current = false
      return undefined
    }

    wasOpenRef.current = true
    menuRef.current?.querySelector<HTMLElement>(MOBILE_NAVIGATION_FOCUSABLE_SELECTOR)?.focus()

    function handlePointerDown(event: PointerEvent) {
      const target = event.target
      // Portaled dialogs own their pointer interactions; dismissing this menu
      // would unmount a dialog opened by one of its actions.
      if (target instanceof Element && target.closest('.modal-backdrop')) return
      if (target instanceof Node && !headerRef.current?.contains(target)) {
        onCloseRef.current()
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onCloseRef.current()
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return { headerRef, menuRef }
}

/** 侧栏折叠按钮：所有桌面软件共用同一套 chevron 图标、class 和可访问标签。 */
export function SidebarCollapseButton({
  collapsed,
  collapseLabel = '收起导航',
  expandLabel = '展开导航',
  onToggle,
}: {
  collapsed: boolean
  collapseLabel?: string
  expandLabel?: string
  onToggle: () => void
}) {
  const label = collapsed ? expandLabel : collapseLabel

  return (
    <button
      aria-label={label}
      className="icon-button sidebar-collapse-button"
      title={label}
      type="button"
      onClick={onToggle}
    >
      {collapsed ? (
        <ChevronRight aria-hidden="true" size={16} />
      ) : (
        <ChevronLeft aria-hidden="true" size={16} />
      )}
    </button>
  )
}

/** Sidebar 软件切换菜单：FormDesk / Stoka / PassAuth 跳转。两个 app 共用一致的折叠菜单结构。 */
export function AppSwitchMenu({
  options,
  collapsed = false,
  label = '切换软件',
}: {
  options: readonly AppSwitchMenuOption[]
  collapsed?: boolean
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuId = useId()
  useEffect(() => { if (collapsed) setOpen(false) }, [collapsed])
  if (collapsed) return null
  const groups = groupAppSwitchOptions(options)
  return (
    <div className="sidebar-app-switch">
      <button className="sidebar-app-switch__summary" type="button" ref={triggerRef}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={(event) => { setKeyboardOpen(event.detail === 0); setOpen((value) => !value) }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault(); setKeyboardOpen(true); setOpen(true)
        }}>
        <span aria-hidden="true" className="sidebar-app-switch__icon"><ArrowLeftRight size={15} /></span>
        <span className="sidebar-app-switch__label">{label}</span>
        <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
      </button>
      <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef} placement="top-start"
        width={208} role="menu" label={label} id={menuId} initialFocus={keyboardOpen} exclusiveGroup="app-switch"
        className="sidebar-app-switch__menu">
        {groups.map((group) => (
          <div aria-label={group.label} className="sidebar-app-switch__group" key={group.key} role="group">
            <div aria-hidden="true" className="sidebar-app-switch__group-title">
              <span>{group.label}</span>
            </div>
            {group.options.map((option) => (
              <a aria-current={option.current ? 'page' : undefined} aria-label={`${option.label} ${option.description}`}
                className="sidebar-app-switch__option" role="menuitem" href={option.href} key={option.key}
                onClick={option.current ? (event) => { event.preventDefault(); setOpen(false) } : undefined}>
                <span className="sidebar-app-switch__option-name">{option.label}</span>
                <span className="sidebar-app-switch__action">{option.description}</span>
              </a>
            ))}
          </div>
        ))}
      </FloatingPopover>
    </div>
  )
}

/**
 * Shared mobile-menu logout affordance. It deliberately owns only consistent
 * presentation and accessibility; each app keeps its own confirmation, session
 * revocation order, redirect, and retry behavior in the supplied callback.
 */
export function MobileMenuLogoutAction({
  disabled = false,
  label = '退出登录',
  onLogout,
}: {
  disabled?: boolean
  label?: ReactNode
  onLogout: () => void
}) {
  return (
    <button
      className="mobile-menu__item mobile-menu__item--logout"
      disabled={disabled}
      type="button"
      onClick={onLogout}
    >
      <LogOut aria-hidden="true" size={16} />
      <span>{label}</span>
    </button>
  )
}

/** Product roots supply the action; shared chrome owns its mobile presentation. */
export function MobileMenuAction({ label, icon, disabled = false, onClick }: {
  label: string
  icon: ReactNode
  disabled?: boolean
  onClick: () => void
}) {
  return <button className="mobile-menu__item" disabled={disabled} type="button" onClick={onClick}>{icon}<span>{label}</span></button>
}

export interface AppShellBrand {
  title: ReactNode
  subtitle?: ReactNode
}

export interface AppShellMobileConfig {
  menuOpen: boolean
  onToggleMenu: () => void
  menu: ReactNode
  /** Product-owned actions, displayed after navigation and before preview actions. */
  productActions?: ReactNode
  /** Mobile brand subtitle (e.g. the active view label). Falls back to brand.subtitle. */
  subtitle?: ReactNode
  /** Mobile brand title. Falls back to brand.title. */
  title?: ReactNode
  /** Mobile menu toggle light variant. Defaults to false for the shared dark toggle background. */
  light?: boolean
  navLabel?: string
  openLabel?: string
  closeLabel?: string
}

/** App version sits above the switch divider without taking space in the switch area. */
export function SidebarReleaseVersion({
  collapsed = false,
  version,
  appKey,
}: {
  collapsed?: boolean
  version: string
  appKey?: TradaAppSwitchOption['key']
}) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const developmentStatusId = useId()
  if (collapsed || !version.trim()) return null

  const label = formatAppReleaseVersionLabel(version)
  const { source } = RELEASE_METADATA
  const history = getReleaseHistory({ appKey })
  return (
    <>
      <button
        type="button"
        aria-label={`版本 ${label}`}
        aria-describedby={source.dirty ? developmentStatusId : undefined}
        aria-haspopup="dialog"
        className="sidebar-version"
        title={`${label}${source.dirty ? '，本地开发，尚未发布' : ''}，${source.shortCommit}，点击查看版本记录`}
        onClick={() => setHistoryOpen(true)}
      >
        {label}{source.dirty ? <span className="sidebar-version__status">开发</span> : null}
      </button>
      {source.dirty ? <span id={developmentStatusId} className="sr-only">本地开发，尚未发布</span> : null}
      {typeof document === 'undefined' ? null : createPortal(<Modal open={historyOpen} onClose={() => setHistoryOpen(false)} title="版本记录" className="release-history-dialog">
        <p className="release-history-summary">
          当前 {label}，{source.dirty ? '本地开发，包含未提交修改' : '已提交代码构建'}
          <br />
          代码提交 <code>{source.commit}</code>
        </p>
        <p className="release-history-note">记录来自代码提交。历史补号保留原始日期与提交号；提交记录不代表已部署。</p>
        {(RELEASE_METADATA.historyTotal ?? history.length) > history.length ? <p className="release-history-note">显示最近 {history.length} 条，共 {RELEASE_METADATA.historyTotal} 条记录。</p> : null}
        <ol className="release-history-list">
          {history.map((entry) => (
            <li key={entry.commit ?? 'development'}>
              <div className="release-history-meta">
                <strong>{entry.kind === 'unnumbered' ? '历史未编号' : `${formatAppReleaseVersionLabel((appKey ? entry.appVersions[appKey] : entry.tradaVersion) ?? version)}${entry.kind === 'development' ? '（开发）' : ''}`}</strong>
                {entry.committedAt ? <time dateTime={entry.committedAt}>{entry.committedAt.slice(0, 10)}</time> : <span>尚未提交</span>}
                {entry.shortCommit ? <code title={entry.commit ?? undefined}>{entry.shortCommit}</code> : null}
              </div>
              <p>{entry.subject}</p>
            </li>
          ))}
        </ol>
      </Modal>, document.body)}
    </>
  )
}

/**
 * Shared application shell chrome: the invariant `app-shell` wrapper, fixed mobile
 * header, desktop sidebar (brand + collapse + nav slot + app sub-version + app
 * switcher + footer slot) and the scrollable `main-content`. App-specific structure
 * stays in the caller's slots — `nav` (flat list / nav groups / multiple navs),
 * `footer` (session/user display), `mobile.menu` (mobile nav content) and `children`
 * (page content). The shell owns the flexible, scrollable desktop navigation
 * region independently of the caller's nav classes; the `footer` uses a
 * user-detail `div` followed by shared `IconButton` actions so the shell can keep
 * bottom alignment, collapsed behavior and action geometry consistent. The app
 * sub-version is owned by this shell, rendered above the software switch, and hidden
 * when the sidebar is collapsed. The component holds NO business / routing /
 * permission / API logic.
 *
 * Main content region contract: AppShell owns scrolling only and adds no padding.
 * Page content spacing is owned by `Page`'s `.workspace` via foundation tokens
 * (`--page-padding-*`, `--panel-gap`, `--panel-padding`). Apps must not add padding
 * to the main region or redefine shared layout selectors; density changes go
 * through token overrides at the app root.
 */
export function AppShell({
  collapsed,
  onToggleCollapsed,
  brand,
  nav,
  appSwitchOptions,
  footer,
  version,
  mobile,
  overlay,
  statusBanner,
  collapsedModifier = 'app-shell--sidebar-collapsed',
  mainClassName = 'main-content',
  brandRowClassName = 'sidebar-top',
  brandHiddenWhenCollapsed = false,
  collapseLabel,
  expandLabel,
  sidebarLabel,
  children,
}: {
  collapsed: boolean
  onToggleCollapsed: () => void
  brand: AppShellBrand
  nav: ReactNode
  appSwitchOptions: readonly AppSwitchMenuOption[]
  footer: ReactNode
  /** App sub-version (`X.Y.Z`) rendered above the software switch as `vX.Y.Z`. */
  version: string
  mobile: AppShellMobileConfig
  /** Desktop collapse button labels; omit to use the shared defaults (收起导航/展开导航). */
  collapseLabel?: string
  expandLabel?: string
  /** Rendered after <main>, inside the app-shell wrapper (session-expired dialog, toasts, floating notices, etc.). */
  overlay?: ReactNode
  /** Persistent session/preview state, above app content in desktop and mobile layouts. */
  statusBanner?: ReactNode
  /** Some apps historically used `app-shell--collapsed`; default matches the shared shell.css. */
  collapsedModifier?: string
  /** Main content class. Defaults to `main-content`; FormDesk keeps `main-area`. */
  mainClassName?: string
  /** Brand/collapse row class. Defaults to `sidebar-top`; Stoka keeps `brand-row`. */
  brandRowClassName?: string
  /** Hide the desktop brand from assistive tech when collapsed (matches FormDesk's历史行为). */
  brandHiddenWhenCollapsed?: boolean
  sidebarLabel?: string
  children: ReactNode
}) {
  const mobileTitle = mobile.title ?? brand.title
  const previewChrome = useContext(PreviewChromeContext)
  const mobileSubtitle = mobile.subtitle ?? brand.subtitle
  const { headerRef: mobileHeaderRef, menuRef: mobileMenuRef } = useMobileNavigationDisclosure({
    open: mobile.menuOpen,
    onClose: mobile.onToggleMenu,
  })
  return (
    <div className={collapsed ? `app-shell ${collapsedModifier}` : 'app-shell'}>
      <header className="mobile-header" ref={mobileHeaderRef}>
        <div className="mobile-header__brand">
          <strong>{mobileTitle}</strong>
          {mobileSubtitle != null ? <span>{mobileSubtitle}</span> : null}
        </div>
        <IconButton
          aria-expanded={mobile.menuOpen}
          className="mobile-menu-toggle"
          icon={mobile.menuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
          label={mobile.menuOpen ? mobile.closeLabel ?? '关闭导航菜单' : mobile.openLabel ?? '打开导航菜单'}
          light={mobile.light ?? false}
          onClick={mobile.onToggleMenu}
        />
        {mobile.menuOpen ? (
          <ScrollArea as="nav" aria-label={mobile.navLabel ?? '手机导航'} className="mobile-menu" viewportClassName="mobile-menu__viewport" ref={node => { mobileMenuRef.current = node }}>
            <ThemeSelector onSelect={mobile.onToggleMenu} />
            {mobile.menu}
            {mobile.productActions}
            {previewChrome?.action}
          </ScrollArea>
        ) : null}
      </header>
      <ScrollArea as="aside" aria-label={sidebarLabel} className="sidebar" viewportClassName="sidebar__viewport">
        <div className={brandRowClassName}>
          <div aria-hidden={collapsed && brandHiddenWhenCollapsed ? 'true' : undefined} className="brand-block">
            <strong>{brand.title}</strong>
            {brand.subtitle != null ? <span>{brand.subtitle}</span> : null}
          </div>
          <SidebarCollapseButton
            collapseLabel={collapseLabel}
            collapsed={collapsed}
            expandLabel={expandLabel}
            onToggle={onToggleCollapsed}
          />
        </div>
        <ScrollArea className="sidebar-navigation" viewportClassName="sidebar-navigation__viewport">{nav}</ScrollArea>
        {collapsed ? null : (
          <div className="sidebar-switch-cluster">
            <SidebarReleaseVersion version={version} appKey={appSwitchOptions.find((option) => option.current)?.key} />
            <AppSwitchMenu options={appSwitchOptions} />
          </div>
        )}
        <div className="sidebar-end">
          <div className="sidebar-footer">{footer}</div>
        </div>
      </ScrollArea>
      <ScrollArea as="main" className={mainClassName} viewportClassName="app-shell__main-viewport">{previewChrome?.banner}{statusBanner}{children}</ScrollArea>
      {overlay}
    </div>
  )
}

/** 模拟账号（permission debug）时右下角的浮动提示条，两个 app 共用。 */
export function PermissionDebugFloatingNotice({
  title,
  subtitle,
  isExiting,
  exitLabel = '退出模拟并回到默认账号',
  exitingLabel = '正在退出模拟',
  onExit,
}: {
  title: ReactNode
  subtitle: ReactNode
  isExiting: boolean
  exitLabel?: string
  exitingLabel?: string
  onExit: () => void
}) {
  return (
    <aside aria-live="polite" className="permission-debug-floating">
      <div>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
      <Button
        className="permission-debug-floating__exit"
        disabled={isExiting}
        icon={<LogOut aria-hidden="true" size={14} />}
        onClick={onExit}
      >
        <span>{isExiting ? exitingLabel : exitLabel}</span>
      </Button>
    </aside>
  )
}
