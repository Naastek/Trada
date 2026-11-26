import { useContext, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, LogOut, Menu, X } from 'lucide-react'
import { formatAppReleaseVersionLabel, RELEASE_METADATA } from '@trada/shared/releaseVersions'
import { groupAppSwitchOptions, type TradaAppSwitchOption } from './appSwitch'
import { Button, IconButton } from './controls'
import { FloatingPopover } from './floating'
import { PreviewChromeContext } from './previewContext'
import { ThemeSelector, useTheme } from './theme'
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
  returnFocusSelector = '.mobile-menu-toggle',
}: {
  open: boolean
  onClose: () => void
  returnFocusSelector?: string
}) {
  const headerRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  const returnFocusSelectorRef = useRef(returnFocusSelector)
  const wasOpenRef = useRef(false)
  onCloseRef.current = onClose
  returnFocusSelectorRef.current = returnFocusSelector

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        headerRef.current?.querySelector<HTMLElement>(returnFocusSelectorRef.current)?.focus({ preventScroll: true })
      }
      wasOpenRef.current = false
      return undefined
    }

    wasOpenRef.current = true
    menuRef.current?.querySelector<HTMLElement>(MOBILE_NAVIGATION_FOCUSABLE_SELECTOR)?.focus({ preventScroll: true })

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

/** 共享侧栏普通模块分组（分区托盘卡）：展开态以微底色圆角卡包裹同组菜单，折叠态自动隐藏标题文字。 */
export function SidebarNavGroup({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <section
      aria-label={label}
      className={className ? `sidebar-nav-group ${className}` : 'sidebar-nav-group'}
    >
      <div className="sidebar-nav-group__label">{label}</div>
      <div className="sidebar-nav-group__items">{children}</div>
    </section>
  )
}

/** 共享侧栏 Folio 共同资料圆角框分组：展开态标题压在顶边且不断穿文字，折叠态自动隐藏文字。 */
export function SidebarFolioGroup({
  label = 'Folio',
  className,
  children,
}: {
  label?: string
  className?: string
  children: ReactNode
}) {
  return (
    <fieldset
      aria-label={label}
      className={className ? `sidebar-folio-group ${className}` : 'sidebar-folio-group'}
    >
      <legend className="sidebar-folio-group__legend">{label}</legend>
      <div className="sidebar-folio-group__items">{children}</div>
    </fieldset>
  )
}

const APP_EXIT_TRANSITION_MS = 120
const APP_NAV_CANCEL_RECOVERY_MS = 3500

function supportsCrossDocumentViewTransition(): boolean {
  if (typeof window === 'undefined') return false
  return 'onpageswap' in window || 'onpagereveal' in window || 'CSSViewTransitionRule' in window
}

function shouldUseFallbackAppExitTransition(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false
  return !supportsCrossDocumentViewTransition()
}

function navigateWithAppTransition(href: string, onCancel?: () => void) {
  if (typeof window === 'undefined') return
  const useFallbackExit = shouldUseFallbackAppExitTransition()
  let settled = false
  let exitTimer: number | undefined
  let recoveryTimer: number | undefined

  const cleanup = () => {
    if (exitTimer !== undefined) window.clearTimeout(exitTimer)
    if (recoveryTimer !== undefined) window.clearTimeout(recoveryTimer)
    window.removeEventListener('beforeunload', handleBeforeUnload)
    window.removeEventListener('pagehide', handlePageHide)
  }

  const recoverCancelledNavigation = () => {
    if (settled) return
    settled = true
    cleanup()
    document.documentElement.classList.remove('trada-app-navigating-out')
    onCancel?.()
  }

  const handlePageHide = () => {
    settled = true
    cleanup()
  }

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (event.defaultPrevented || Boolean(event.returnValue)) {
      document.documentElement.classList.remove('trada-app-navigating-out')
      if (recoveryTimer !== undefined) window.clearTimeout(recoveryTimer)
      recoveryTimer = window.setTimeout(recoverCancelledNavigation, 0)
    }
  }

  const performAssign = () => {
    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('pagehide', handlePageHide)
    if (useFallbackExit) {
      recoveryTimer = window.setTimeout(recoverCancelledNavigation, APP_NAV_CANCEL_RECOVERY_MS)
    }
    window.location.assign(href)
  }

  if (!useFallbackExit) {
    performAssign()
    return
  }

  document.documentElement.classList.add('trada-app-navigating-out')
  exitTimer = window.setTimeout(() => {
    exitTimer = undefined
    performAssign()
  }, APP_EXIT_TRANSITION_MS)
}

/** Shared desktop software switch for expanded and collapsed sidebars. */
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
  const groups = groupAppSwitchOptions(options)
  return (
    <div className="sidebar-app-switch">
      <button className="sidebar-app-switch__summary" type="button" ref={triggerRef}
        data-collapsed={collapsed || undefined} aria-label={label} title={collapsed ? label : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={(event) => { setKeyboardOpen(event.detail === 0); setOpen((value) => !value) }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault(); setKeyboardOpen(true); setOpen(true)
        }}>
        <span aria-hidden="true" className="sidebar-app-switch__icon"><ArrowLeftRight size={15} /></span>
        {collapsed ? null : <>
          <span className="sidebar-app-switch__label">{label}</span>
          <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
        </>}
      </button>
      <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef} placement={collapsed ? "right-end" : "top-start"}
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
                onClick={(event) => {
                  if (option.current) {
                    event.preventDefault()
                    setOpen(false)
                    return
                  }
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                    return
                  }
                  if (shouldUseFallbackAppExitTransition()) {
                    event.preventDefault()
                    setOpen(false)
                    navigateWithAppTransition(option.href)
                  }
                }}>
                <span className="sidebar-app-switch__option-name">{option.description}</span>
                <span className="sidebar-app-switch__action">{option.label}</span>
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

export function MobileMenuSection({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label} className="mobile-menu__section">
    <h2>{label}</h2>
    {children}
  </section>
}

export function MobileAppSwitch({
  options,
  onSelect,
  standalone = false,
}: {
  options: readonly AppSwitchMenuOption[]
  onSelect?: () => void
  standalone?: boolean
}) {
  const headingId = useId()
  const [pendingKey, setPendingKey] = useState<string | null>(null)

  useEffect(() => {
    const clearPending = () => {
      setPendingKey(null)
      document.documentElement.classList.remove('trada-app-navigating-out')
    }
    window.addEventListener('pageshow', clearPending)
    return () => window.removeEventListener('pageshow', clearPending)
  }, [])

  function handleOptionClick(event: ReactMouseEvent<HTMLAnchorElement>, option: AppSwitchMenuOption) {
    if (option.current) {
      event.preventDefault()
      onSelect?.()
      return
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    if (pendingKey) return
    setPendingKey(option.key)
    navigateWithAppTransition(option.href, () => setPendingKey(null))
  }

  return <nav aria-labelledby={headingId} className={standalone ? 'mobile-app-switch mobile-app-switch--standalone' : 'mobile-menu__section mobile-app-switch'}>
    <h2 id={headingId} className={standalone ? 'mobile-menu__heading' : undefined}>切换软件</h2>
    {groupAppSwitchOptions(options).map((group) => (
      <section aria-label={group.label} className="mobile-app-switch__group" key={group.key}>
        <h3>{group.label}</h3>
        {group.options.map((option) => {
          const isPending = pendingKey === option.key
          return (
            <a aria-busy={isPending || undefined} aria-current={option.current ? 'page' : undefined} aria-label={`${option.label} ${option.description}`}
              className={`mobile-menu__item mobile-app-switch__option${option.current ? ' mobile-menu__item--active' : ''}${isPending ? ' mobile-app-switch__option--pending' : ''}`}
              data-navigating={isPending || undefined} href={option.href} key={option.key}
              onClick={(event) => handleOptionClick(event, option)}>
              <strong>{option.description}</strong>
              <span>{isPending ? <><LoaderCircle aria-hidden="true" className="trada-button__spinner" size={12} /> 正在打开…</> : option.label}</span>
            </a>
          )
        })}
      </section>
    ))}
  </nav>
}

export function MobileMenuTheme({ onSelect }: { onSelect: () => void }) {
  const { available } = useTheme()
  if (!available) return null
  return <details className="mobile-menu__theme">
    <summary>外观主题</summary>
    <ThemeSelector onSelect={onSelect} />
  </details>
}

export function MobileConnectionStatus() {
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine)

  useEffect(() => {
    const updateConnection = () => setOffline(!navigator.onLine)
    window.addEventListener('online', updateConnection)
    window.addEventListener('offline', updateConnection)
    return () => {
      window.removeEventListener('online', updateConnection)
      window.removeEventListener('offline', updateConnection)
    }
  }, [])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const style = document.documentElement.style
    const update = () => {
      const zoomed = viewport.scale !== 1
      const top = zoomed ? 0 : Math.max(0, viewport.offsetTop)
      const bottom = zoomed ? 0 : Math.max(0, window.innerHeight - viewport.height - top)
      style.setProperty('--trada-viewport-top', `${top}px`)
      style.setProperty('--trada-viewport-bottom', `${bottom}px`)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      style.removeProperty('--trada-viewport-top')
      style.removeProperty('--trada-viewport-bottom')
    }
  }, [])

  return offline ? <p className="trada-offline-status" role="status">网络已断开。请保留当前页面，联网后再保存或重试。</p> : null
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
export function SidebarReleaseVersion({ collapsed = false, version }: {
  collapsed?: boolean
  version: string
  appKey?: TradaAppSwitchOption['key']
}) {
  if (collapsed || !version.trim()) return null
  const label = formatAppReleaseVersionLabel(version)
  const { source } = RELEASE_METADATA
  return <span className="sidebar-version" aria-label={`版本 ${label}`}
    title={`${source.commit}，${source.committedAt}${source.dirty ? '，本地开发，尚未发布' : ''}`}>
    {label}{source.dirty ? <span className="sidebar-version__status">开发</span> : null}
  </span>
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
  collapsedModifier,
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
  /** Additional app-local class for collapsed sidebars. */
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
  const [appSwitchOpen, setAppSwitchOpen] = useState(false)
  const [navTooltip, setNavTooltip] = useState<{ label: string } | null>(null)
  const navTooltipAnchorRef = useRef<HTMLElement | null>(null)
  const lastMobileTriggerRef = useRef('.mobile-menu-toggle')
  const hasAppSwitch = appSwitchOptions.length > 0
  const anyMobileOpen = mobile.menuOpen || (hasAppSwitch && appSwitchOpen)

  useEffect(() => {
    if (!collapsed) {
      navTooltipAnchorRef.current = null
      setNavTooltip(null)
    }
  }, [collapsed])

  function resolveCollapsedNavLabel(target: EventTarget | null) {
    if (!collapsed || !(target instanceof Element)) return null
    const item = target.closest<HTMLElement>('.nav-item')
    if (!item) return null
    const label = (item.getAttribute('aria-label') || item.getAttribute('title') || item.textContent || '').trim()
    return label ? { item, label } : null
  }

  useEffect(() => {
    const clearTransitionClass = () => {
      document.documentElement.classList.remove('trada-app-navigating-out')
    }
    clearTransitionClass()
    window.addEventListener('pageshow', clearTransitionClass)
    return () => window.removeEventListener('pageshow', clearTransitionClass)
  }, [])

  useEffect(() => {
    if (mobile.menuOpen) {
      lastMobileTriggerRef.current = '.mobile-menu-toggle'
      setAppSwitchOpen(false)
    }
  }, [mobile.menuOpen])

  const { headerRef: mobileHeaderRef, menuRef: mobileMenuRef } = useMobileNavigationDisclosure({
    open: anyMobileOpen,
    onClose: () => {
      if (mobile.menuOpen) mobile.onToggleMenu()
      if (appSwitchOpen) setAppSwitchOpen(false)
    },
    returnFocusSelector: lastMobileTriggerRef.current,
  })

  function handleToggleAppSwitch() {
    lastMobileTriggerRef.current = '.mobile-app-switch-toggle'
    if (!appSwitchOpen && mobile.menuOpen) mobile.onToggleMenu()
    setAppSwitchOpen((value) => !value)
  }

  function handleToggleMenu() {
    lastMobileTriggerRef.current = '.mobile-menu-toggle'
    if (!mobile.menuOpen && appSwitchOpen) setAppSwitchOpen(false)
    mobile.onToggleMenu()
  }

  const shellClassName = collapsed
    ? ['app-shell', 'app-shell--sidebar-collapsed', collapsedModifier].filter(Boolean).join(' ')
    : 'app-shell'
  return (
    <div className={shellClassName}>
      <div className="mobile-status-bar-backdrop" aria-hidden="true" />
      <header className="mobile-header" ref={mobileHeaderRef}>
        <div className="mobile-header__brand">
          <strong>{mobileTitle}</strong>
          {mobileSubtitle != null ? <span>{mobileSubtitle}</span> : null}
        </div>
        <div className="mobile-header__actions">
          {hasAppSwitch ? (
            <IconButton
              aria-expanded={appSwitchOpen}
              className="mobile-app-switch-toggle"
              icon={appSwitchOpen ? <X aria-hidden="true" size={18} /> : <ArrowLeftRight aria-hidden="true" size={18} />}
              label={appSwitchOpen ? '关闭软件切换' : '打开软件切换'}
              light={true}
              onClick={handleToggleAppSwitch}
            />
          ) : null}
          <IconButton
            aria-expanded={mobile.menuOpen}
            className="mobile-menu-toggle"
            icon={mobile.menuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
            label={mobile.menuOpen ? mobile.closeLabel ?? '关闭导航菜单' : mobile.openLabel ?? '打开导航菜单'}
            light={mobile.light ?? false}
            onClick={handleToggleMenu}
          />
        </div>
        {hasAppSwitch && appSwitchOpen ? (
          <>
            <div className="mobile-menu__scrim" aria-hidden="true" onClick={() => setAppSwitchOpen(false)} />
            <div className="mobile-menu mobile-app-switch-panel" ref={node => { mobileMenuRef.current = node }}>
              <MobileAppSwitch options={appSwitchOptions} standalone onSelect={() => setAppSwitchOpen(false)} />
            </div>
          </>
        ) : null}
        {mobile.menuOpen ? (
          <>
            <div className="mobile-menu__scrim" aria-hidden="true" onClick={mobile.onToggleMenu} />
            <ScrollArea as="nav" aria-label={mobile.navLabel ?? '手机导航'} className="mobile-menu" viewportClassName="mobile-menu__viewport" ref={node => { mobileMenuRef.current = node }}>
              <h2 className="mobile-menu__heading">应用内导航</h2>
              {mobile.menu}
              {mobile.productActions}
              {previewChrome?.action}
              <MobileMenuTheme onSelect={mobile.onToggleMenu} />
            </ScrollArea>
          </>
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
        <ScrollArea
          className="sidebar-navigation"
          viewportClassName="sidebar-navigation__viewport"
          onPointerOver={(event) => {
            const match = resolveCollapsedNavLabel(event.target)
            if (match) {
              navTooltipAnchorRef.current = match.item
              setNavTooltip({ label: match.label })
            }
          }}
          onPointerOut={(event) => {
            if (!collapsed) return
            const nextMatch = resolveCollapsedNavLabel(event.relatedTarget)
            if (!nextMatch) {
              navTooltipAnchorRef.current = null
              setNavTooltip(null)
            }
          }}
          onFocus={(event) => {
            const match = resolveCollapsedNavLabel(event.target)
            if (match) {
              navTooltipAnchorRef.current = match.item
              setNavTooltip({ label: match.label })
            }
          }}
          onBlur={(event) => {
            if (!collapsed) return
            const nextMatch = resolveCollapsedNavLabel(event.relatedTarget)
            if (!nextMatch) {
              navTooltipAnchorRef.current = null
              setNavTooltip(null)
            }
          }}
        >{nav}</ScrollArea>
        {collapsed ? (
          <FloatingPopover
            anchorRef={navTooltipAnchorRef}
            className="sidebar-nav-tooltip"
            label={navTooltip?.label ?? '导航项'}
            open={Boolean(navTooltip && navTooltipAnchorRef.current)}
            placement="right"
            role="tooltip"
            width="auto"
            onClose={() => {
              navTooltipAnchorRef.current = null
              setNavTooltip(null)
            }}
          >
            {navTooltip?.label}
          </FloatingPopover>
        ) : null}
        <div className="sidebar-switch-cluster">
          {collapsed ? null : <SidebarReleaseVersion version={version} appKey={appSwitchOptions.find((option) => option.current)?.key} />}
          <AppSwitchMenu options={appSwitchOptions} collapsed={collapsed} />
        </div>
        <div className="sidebar-end">
          <div className="sidebar-footer">{footer}</div>
        </div>
      </ScrollArea>
      <ScrollArea as="main" className={mainClassName} viewportClassName="app-shell__main-viewport"><MobileConnectionStatus />{previewChrome?.banner}{statusBanner}{children}</ScrollArea>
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
