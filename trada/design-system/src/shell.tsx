import { useContext, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AlertTriangle, ArrowUpRight, ChevronLeft, ChevronRight, LayoutGrid, LoaderCircle, LogOut, Menu, RefreshCw, Sparkles, X } from 'lucide-react'
import {
  formatAppReleaseVersionLabel,
  probeAppReleaseUpdate,
  RELEASE_METADATA,
  RELEASE_METADATA_SOURCE_IS_FALLBACK,
  type AppReleaseUpdate,
} from '@trada/shared/releaseVersions'
import { normalizeTradaAppUrl, prefetchTradaAppAssets } from '@trada/shared/appPrefetch'
import { groupAppSwitchOptions, TRADA_APP_CATEGORIES, TRADA_OVERVIEW_PATH, type TradaAppSwitchOption } from './appSwitch'
import { Button, IconButton } from './controls'
import { FloatingPopover } from './floating'
import {
  MobileMenuOnlinePresence,
  SidebarOnlinePresencePopover,
  useOnlinePresence,
  useOnlinePresencePopover,
  type OnlinePresenceOptions,
  type OnlinePresenceState,
} from './onlinePresence'
import { PreviewChromeContext } from './previewContext'
import { SidebarChromeContext } from './userMenu'
import { allowBeforeUnloadOnce, hasActiveUnsavedChanges, useHasUnsavedChanges } from './sessionGuard'
import { ThemeSelector, useTheme } from './theme'
import { ScrollArea } from './scrollArea'

export { SidebarUserMenu, SidebarUserMenuAction } from './userMenu'
export type { SidebarUserIdentity } from './userMenu'

export { SidebarPreviewAction, ReadOnlyPreviewBanner, ReadOnlyPreviewDialog } from './readOnlyPreview'
export { ReadOnlyPreviewBoundary } from './previewBoundary'
export { usePreviewChrome } from './previewContext'
export { useOnlinePresence, DEFAULT_ONLINE_PRESENCE_IDLE_THRESHOLD_MS } from './onlinePresence'
export type {
  OnlinePresenceOptions,
  OnlinePresenceSnapshot,
  OnlinePresenceState,
  OnlinePresenceUser,
  RecentOfflinePresenceUser,
} from './onlinePresence'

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
  let recoveryTimer: number | undefined

  const cleanup = () => {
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

  window.addEventListener('beforeunload', handleBeforeUnload)
  window.addEventListener('pagehide', handlePageHide)
  if (useFallbackExit) {
    document.documentElement.classList.add('trada-app-navigating-out')
    recoveryTimer = window.setTimeout(recoverCancelledNavigation, APP_NAV_CANCEL_RECOVERY_MS)
  }
  window.location.assign(href)
}

const APP_SWITCH_HOVER_OPEN_DELAY_MS = 120
const APP_SWITCH_HOVER_CLOSE_DELAY_MS = 160
const APP_SWITCH_PREFETCH_DELAY_MS = 60

/** Best-effort browser resource hint: prefetches the target app entry document, parses its entry JS/CSS assets, and notifies host warmers. */
function prefetchAppEntry(href: string, onPrefetchApp?: (targetHref: string) => void): void {
  const targetUrl = normalizeTradaAppUrl(href)
  if (!targetUrl) return
  if (!prefetchTradaAppAssets(targetUrl.href)) return
  onPrefetchApp?.(targetUrl.href)
  if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new window.CustomEvent('trada:prefetch-app-entry', {
      detail: { href: targetUrl.href, pathname: targetUrl.pathname },
    }))
  }
}

function isNoHoverTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(hover: none), (pointer: coarse)').matches
}

function isCurrentOverviewLocation(overviewHref: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    const target = new URL(overviewHref, window.location.origin)
    const current = new URL(window.location.href)
    const normalizePath = (pathname: string) => (pathname.endsWith('/') ? pathname : `${pathname}/`)
    if (normalizePath(current.pathname) !== normalizePath(target.pathname)) return false
    const targetView = target.searchParams.get('view')
    const currentView = current.searchParams.get('view')
    if (targetView === null) {
      return currentView !== 'workflow' && current.searchParams.get('mode') !== 'sandbox'
    }
    return currentView === targetView
  } catch {
    return false
  }
}

function isCurrentWorkflowLocation(overviewHref: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    const target = new URL(overviewHref, window.location.origin)
    const current = new URL(window.location.href)
    const normalizePath = (pathname: string) => (pathname.endsWith('/') ? pathname : `${pathname}/`)
    if (normalizePath(current.pathname) !== normalizePath(target.pathname)) return false
    const currentView = current.searchParams.get('view')
    return currentView === 'workflow' || current.searchParams.get('mode') === 'sandbox'
  } catch {
    return false
  }
}

const WORKFLOW_RETURN_SOURCES = new Set(['pacta', 'richer', 'folio', 'stoka', 'formdesk', 'seal'])
const FLOW_SWITCH_CATEGORY_KEY = 'foundation'

type SwitchDisplayOption = {
  key: string
  href: string
  label: string
  description: string
  current: boolean
  prefetchable: boolean
}

function buildWorkflowSwitchHref(
  overviewHref: string,
  options: readonly AppSwitchMenuOption[],
): string {
  const params = new URLSearchParams()
  params.set('view', 'workflow')
  const currentKey = options.find((opt) => opt.current)?.key
  if (currentKey && WORKFLOW_RETURN_SOURCES.has(currentKey)) {
    params.set('from', currentKey)
  }
  return `${overviewHref}?${params.toString()}`
}

function buildSwitchMenuGroups(
  options: readonly AppSwitchMenuOption[],
  overviewHref: string,
): Array<{
  key: string
  label: string
  options: SwitchDisplayOption[]
}> {
  const workflowCurrent = isCurrentWorkflowLocation(overviewHref)
  const flowOption: SwitchDisplayOption = {
    key: 'flow',
    href: buildWorkflowSwitchHref(overviewHref, options),
    label: 'Flow',
    description: '工作流',
    current: workflowCurrent,
    prefetchable: false,
  }
  const grouped = groupAppSwitchOptions(options).map((group) => ({
    key: group.key as string,
    label: group.label,
    options: group.options.map<SwitchDisplayOption>((option) => ({
      ...option,
      current: workflowCurrent ? false : option.current,
      prefetchable: true,
    })),
  }))
  const targetGroup = grouped.find((group) => group.key === FLOW_SWITCH_CATEGORY_KEY)
  if (targetGroup) {
    targetGroup.options.push(flowOption)
  } else {
    const foundationCategory = TRADA_APP_CATEGORIES.find((category) => category.key === FLOW_SWITCH_CATEGORY_KEY)
    grouped.push({
      key: foundationCategory?.key ?? FLOW_SWITCH_CATEGORY_KEY,
      label: foundationCategory?.label ?? '基础服务',
      options: [flowOption],
    })
  }
  return grouped
}

/** Shared desktop hover & click app-switch menu for expanded and collapsed sidebars. */
export function AppSwitchMenu({
  options,
  collapsed = false,
  label = '所有应用',
  overviewHref = TRADA_OVERVIEW_PATH,
  onPrefetchApp,
}: {
  options: readonly AppSwitchMenuOption[]
  collapsed?: boolean
  label?: string
  overviewHref?: string
  onPrefetchApp?: (href: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const prefetchTimerRef = useRef<number | null>(null)
  const lastPointerTypeRef = useRef<string>('')
  const menuId = useId()

  const cancelOptionPrefetch = () => {
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current)
      prefetchTimerRef.current = null
    }
  }

  const scheduleOptionPrefetch = (href: string, isCurrent: boolean) => {
    if (isCurrent) return
    if (isNoHoverTouchDevice() || lastPointerTypeRef.current === 'touch') return
    cancelOptionPrefetch()
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null
      void prefetchAppEntry(href, onPrefetchApp)
    }, APP_SWITCH_PREFETCH_DELAY_MS)
  }

  const clearHoverTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    cancelOptionPrefetch()
  }

  useEffect(() => {
    clearHoverTimers()
    if (collapsed) setOpen(false)
    return clearHoverTimers
  }, [collapsed])

  const scheduleHoverOpen = () => {
    if (isNoHoverTouchDevice() || lastPointerTypeRef.current === 'touch') return
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    if (open || openTimerRef.current !== null) return
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null
      setKeyboardOpen(false)
      setOpen(true)
    }, APP_SWITCH_HOVER_OPEN_DELAY_MS)
  }

  const scheduleHoverClose = () => {
    if (isNoHoverTouchDevice() || lastPointerTypeRef.current === 'touch') return
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setOpen(false)
    }, APP_SWITCH_HOVER_CLOSE_DELAY_MS)
  }

  const cancelHoverClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const groups = buildSwitchMenuGroups(options, overviewHref)
  const overviewCurrent = isCurrentOverviewLocation(overviewHref)

  const handleLinkNavigation = (event: ReactMouseEvent<HTMLAnchorElement>, href: string, isCurrent: boolean) => {
    if (isCurrent) {
      event.preventDefault()
      clearHoverTimers()
      setOpen(false)
      return
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    if (shouldUseFallbackAppExitTransition()) {
      event.preventDefault()
      clearHoverTimers()
      setOpen(false)
      navigateWithAppTransition(href)
    }
  }

  return (
    <div className="sidebar-app-switch">
      <button
        className="sidebar-app-switch__summary"
        type="button"
        ref={triggerRef}
        data-collapsed={collapsed || undefined}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onPointerDown={(event) => { lastPointerTypeRef.current = event.pointerType }}
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onClick={() => {
          clearHoverTimers()
          setKeyboardOpen(false)
          setOpen((value) => !value)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          clearHoverTimers()
          setKeyboardOpen(true)
          setOpen(true)
        }}
      >
        <LayoutGrid aria-hidden="true" size={15} />
      </button>
      <FloatingPopover
        open={open}
        onClose={() => {
          clearHoverTimers()
          setOpen(false)
        }}
        anchorRef={triggerRef}
        placement={collapsed ? 'right-end' : 'top-start'}
        width={208}
        role="menu"
        label={label}
        id={menuId}
        initialFocus={keyboardOpen}
        exclusiveGroup="app-switch"
        className="sidebar-app-switch__menu"
        onMouseEnter={cancelHoverClose}
        onMouseLeave={scheduleHoverClose}
      >
        <div className="sidebar-app-switch__group sidebar-app-switch__overview-group" role="group" aria-label={label}>
          <a
            aria-current={overviewCurrent ? 'page' : undefined}
            className="sidebar-app-switch__option sidebar-app-switch__overview-option"
            role="menuitem"
            href={overviewHref}
            onMouseEnter={() => scheduleOptionPrefetch(overviewHref, overviewCurrent)}
            onMouseLeave={cancelOptionPrefetch}
            onFocus={() => { if (!overviewCurrent) void prefetchAppEntry(overviewHref, onPrefetchApp) }}
            onPointerDown={() => { if (!overviewCurrent) void prefetchAppEntry(overviewHref, onPrefetchApp) }}
            onClick={(event) => handleLinkNavigation(event, overviewHref, overviewCurrent)}
          >
            <span className="sidebar-app-switch__option-name">应用选择</span>
          </a>
        </div>
        {groups.map((group) => (
          <div aria-label={group.label} className="sidebar-app-switch__group" key={group.key} role="group">
            <div aria-hidden="true" className="sidebar-app-switch__group-title">
              <span>{group.label}</span>
            </div>
            {group.options.map((option) => (
              <a
                aria-current={option.current ? 'page' : undefined}
                aria-label={`${option.label} ${option.description}`}
                className="sidebar-app-switch__option"
                role="menuitem"
                href={option.href}
                key={option.key}
                onMouseEnter={() => { if (option.prefetchable) scheduleOptionPrefetch(option.href, option.current) }}
                onMouseLeave={cancelOptionPrefetch}
                onFocus={() => { if (option.prefetchable && !option.current) void prefetchAppEntry(option.href, onPrefetchApp) }}
                onPointerDown={() => { if (option.prefetchable && !option.current) void prefetchAppEntry(option.href, onPrefetchApp) }}
                onClick={(event) => handleLinkNavigation(event, option.href, option.current)}
              >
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
  overviewHref = TRADA_OVERVIEW_PATH,
  onPrefetchApp,
}: {
  options: readonly AppSwitchMenuOption[]
  onSelect?: () => void
  standalone?: boolean
  overviewHref?: string
  onPrefetchApp?: (href: string) => void
}) {
  const headingId = useId()
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const overviewCurrent = isCurrentOverviewLocation(overviewHref)

  useEffect(() => {
    const clearPending = () => {
      setPendingKey(null)
      document.documentElement.classList.remove('trada-app-navigating-out')
    }
    window.addEventListener('pageshow', clearPending)
    return () => window.removeEventListener('pageshow', clearPending)
  }, [])

  function handleNavigationClick(
    event: ReactMouseEvent<HTMLAnchorElement>,
    key: string,
    href: string,
    isCurrent: boolean,
  ) {
    if (isCurrent) {
      event.preventDefault()
      onSelect?.()
      return
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    if (pendingKey) return
    setPendingKey(key)
    navigateWithAppTransition(href, () => setPendingKey(null))
  }

  const overviewPending = pendingKey === '__overview__'
  const groups = buildSwitchMenuGroups(options, overviewHref)

  return <nav aria-labelledby={headingId} className={standalone ? 'mobile-app-switch mobile-app-switch--standalone' : 'mobile-menu__section mobile-app-switch'}>
    <h2 id={headingId} className={standalone ? 'mobile-menu__heading' : undefined}>所有应用</h2>
    <a
      aria-busy={overviewPending || undefined}
      aria-current={overviewCurrent ? 'page' : undefined}
      className={`mobile-menu__item mobile-app-switch__option mobile-app-switch__overview${overviewCurrent ? ' mobile-menu__item--active' : ''}${overviewPending ? ' mobile-app-switch__option--pending' : ''}`}
      data-navigating={overviewPending || undefined}
      href={overviewHref}
      onMouseEnter={() => { if (!overviewCurrent && !isNoHoverTouchDevice()) void prefetchAppEntry(overviewHref, onPrefetchApp) }}
      onFocus={() => { if (!overviewCurrent) void prefetchAppEntry(overviewHref, onPrefetchApp) }}
      onPointerDown={() => { if (!overviewCurrent) void prefetchAppEntry(overviewHref, onPrefetchApp) }}
      onClick={(event) => handleNavigationClick(event, '__overview__', overviewHref, overviewCurrent)}
    >
      <strong>应用选择</strong>
      {overviewPending ? <span><LoaderCircle aria-hidden="true" className="trada-button__spinner" size={12} /> 正在打开…</span> : null}
    </a>
    {groups.map((group) => (
      <section aria-label={group.label} className="mobile-app-switch__group" key={group.key}>
        <h3>{group.label}</h3>
        {group.options.map((option) => {
          const isPending = pendingKey === option.key
          return (
            <a aria-busy={isPending || undefined} aria-current={option.current ? 'page' : undefined} aria-label={`${option.label} ${option.description}`}
              className={`mobile-menu__item mobile-app-switch__option${option.current ? ' mobile-menu__item--active' : ''}${isPending ? ' mobile-app-switch__option--pending' : ''}`}
              data-navigating={isPending || undefined} href={option.href} key={option.key}
              onMouseEnter={() => { if (option.prefetchable && !option.current && !isNoHoverTouchDevice()) void prefetchAppEntry(option.href, onPrefetchApp) }}
              onFocus={() => { if (option.prefetchable && !option.current) void prefetchAppEntry(option.href, onPrefetchApp) }}
              onPointerDown={() => { if (option.prefetchable && !option.current) void prefetchAppEntry(option.href, onPrefetchApp) }}
              onClick={(event) => handleNavigationClick(event, option.key, option.href, option.current)}>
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

const RELEASE_UPDATE_INITIAL_DELAY_MS = 5_000
const RELEASE_UPDATE_POLL_INTERVAL_MS = 5 * 60 * 1000
const RELEASE_UPDATE_PROBE_COOLDOWN_MS = 60_000

/** App version sits above the switch divider without taking space in the switch area. */
export function SidebarReleaseVersion({
  collapsed = false,
  version,
  updateAvailable = null,
  onOpenUpdate,
  onlinePresence,
}: {
  collapsed?: boolean
  version: string
  appKey?: TradaAppSwitchOption['key']
  updateAvailable?: AppReleaseUpdate | null
  onOpenUpdate?: () => void
  onlinePresence?: {
    state: OnlinePresenceState
    hoverCloseDelayMs?: number
  }
}) {
  const anchorRef = useRef<HTMLElement | null>(null)
  const snapshot = onlinePresence && !onlinePresence.state.unauthorized ? onlinePresence.state.snapshot : null
  const hasPresence = Boolean(snapshot)
  const popover = useOnlinePresencePopover({
    enabled: hasPresence,
    refresh: onlinePresence?.state.refresh ?? (() => {}),
    hoverCloseDelayMs: onlinePresence?.hoverCloseDelayMs,
  })

  if (collapsed) {
    const hasUpdate = Boolean(updateAvailable && onOpenUpdate)
    if (!hasPresence && !hasUpdate) return null
    const nextLabel = updateAvailable ? formatAppReleaseVersionLabel(updateAvailable.nextVersion) : ''
    if (!hasPresence && hasUpdate && updateAvailable && onOpenUpdate) {
      return (
        <button
          aria-label={`发现新版本 ${nextLabel}，点击查看更新`}
          className="sidebar-version-update-badge"
          title={`发现新版本 ${nextLabel}，点击查看更新`}
          type="button"
          onClick={onOpenUpdate}
        >
          <span aria-hidden="true" className="sidebar-version__update-dot" />
          <RefreshCw aria-hidden="true" size={12} />
        </button>
      )
    }

    return (
      <>
        <div className="sidebar-collapsed-presence-row">
          <button
            ref={(node) => { anchorRef.current = node }}
            aria-controls={popover.open ? popover.panelId : undefined}
            aria-expanded={popover.open}
            aria-label={`当前在线 ${snapshot!.onlineCount} 人`}
            className="sidebar-online-dot"
            type="button"
            onClick={() => {
              if (popover.open) {
                popover.closePanel()
              } else {
                popover.openPanel()
              }
            }}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') popover.openPanel()
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === 'mouse') popover.scheduleHoverClose()
            }}
          >
            <span aria-hidden="true" className="sidebar-online-dot__indicator" />
          </button>
          {hasUpdate && updateAvailable && onOpenUpdate ? (
            <button
              aria-label={`发现新版本 ${nextLabel}，点击查看更新`}
              className="sidebar-version-update-badge sidebar-version-update-badge--inline"
              title={`发现新版本 ${nextLabel}，点击查看更新`}
              type="button"
              onClick={onOpenUpdate}
            >
              <span aria-hidden="true" className="sidebar-version__update-dot" />
              <RefreshCw aria-hidden="true" size={12} />
            </button>
          ) : null}
        </div>
        {snapshot ? (
          <SidebarOnlinePresencePopover
            anchorRef={anchorRef}
            open={popover.open}
            panelId={popover.panelId}
            snapshot={snapshot}
            onClose={popover.closePanel}
            onPointerEnter={popover.cancelScheduledClose}
            onPointerLeave={popover.scheduleHoverClose}
          />
        ) : null}
      </>
    )
  }

  if (!version.trim() && !hasPresence) return null
  const label = version.trim() ? formatAppReleaseVersionLabel(version) : ''
  const { source } = RELEASE_METADATA
  const nextLabel = updateAvailable ? formatAppReleaseVersionLabel(updateAvailable.nextVersion) : ''
  return (
    <>
      <div className="sidebar-version-row">
        {label ? (
          <span
            aria-label={`版本 ${label}`}
            className="sidebar-version"
            title={`${source.commit}，${source.committedAt}${source.dirty ? '，本地开发，尚未发布' : ''}`}
          >
            <span>{label}</span>
            {source.dirty && !(updateAvailable && onOpenUpdate) ? <span className="sidebar-version__status">开发</span> : null}
            {updateAvailable && onOpenUpdate ? (
              <button
                aria-label={`发现新版本 ${nextLabel}，点击查看更新`}
                className="sidebar-version__update"
                title={`发现新版本 ${nextLabel}，点击查看更新`}
                type="button"
                onClick={onOpenUpdate}
              >
                <span aria-hidden="true" className="sidebar-version__update-dot" />
                <span>有更新</span>
              </button>
            ) : null}
          </span>
        ) : <span />}
        {hasPresence ? (
          <button
            ref={(node) => { anchorRef.current = node }}
            aria-controls={popover.open ? popover.panelId : undefined}
            aria-expanded={popover.open}
            aria-label={`当前在线 ${snapshot!.onlineCount} 人`}
            className="sidebar-online-trigger"
            type="button"
            onClick={() => {
              if (popover.open) {
                popover.closePanel()
              } else {
                popover.openPanel()
              }
            }}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') popover.openPanel()
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === 'mouse') popover.scheduleHoverClose()
            }}
          >
            <span aria-hidden="true" className="sidebar-online-trigger__dot" />
            <span className="sidebar-online-trigger__count">{snapshot!.onlineCount}</span>
          </button>
        ) : null}
      </div>
      {snapshot ? (
        <SidebarOnlinePresencePopover
          anchorRef={anchorRef}
          open={popover.open}
          panelId={popover.panelId}
          snapshot={snapshot}
          onClose={popover.closePanel}
          onPointerEnter={popover.cancelScheduledClose}
          onPointerLeave={popover.scheduleHoverClose}
        />
      ) : null}
    </>
  )
}

function SidebarUpdateBanner({
  collapsed = false,
  updateAvailable,
  onOpenUpdate,
}: {
  collapsed?: boolean
  updateAvailable: AppReleaseUpdate
  onOpenUpdate: () => void
}) {
  const nextLabel = formatAppReleaseVersionLabel(updateAvailable.nextVersion)
  const label = `发现新版本 ${nextLabel}，点击查看更新`

  if (collapsed) {
    return (
      <button
        aria-label={label}
        className="sidebar-version-update-badge"
        title={label}
        type="button"
        onClick={onOpenUpdate}
      >
        <span aria-hidden="true" className="sidebar-version__update-dot" />
        <RefreshCw aria-hidden="true" size={13} />
      </button>
    )
  }

  return (
    <button
      aria-label={label}
      className="sidebar-update-banner"
      title={label}
      type="button"
      onClick={onOpenUpdate}
    >
      <span aria-hidden="true" className="sidebar-update-banner__dot" />
      <span className="sidebar-update-banner__text">新版本就绪 · 刷新</span>
      <ArrowUpRight aria-hidden="true" className="sidebar-update-banner__icon" size={12} />
    </button>
  )
}

function SidebarOnlinePresenceButton({
  collapsed = false,
  snapshot,
  refresh,
  hoverCloseDelayMs,
}: {
  collapsed?: boolean
  snapshot: NonNullable<OnlinePresenceState['snapshot']>
  refresh: () => void
  hoverCloseDelayMs?: number
}) {
  const anchorRef = useRef<HTMLElement | null>(null)
  const popover = useOnlinePresencePopover({
    enabled: true,
    refresh,
    hoverCloseDelayMs,
  })
  const label = `当前在线 ${snapshot.onlineCount} 人`

  return (
    <>
      {collapsed ? (
        <button
          ref={(node) => { anchorRef.current = node }}
          aria-controls={popover.open ? popover.panelId : undefined}
          aria-expanded={popover.open}
          aria-label={label}
          className="sidebar-online-dot"
          title={label}
          type="button"
          onClick={() => {
            if (popover.open) {
              popover.closePanel()
            } else {
              popover.openPanel()
            }
          }}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') popover.openPanel()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') popover.scheduleHoverClose()
          }}
        >
          <span aria-hidden="true" className="sidebar-online-dot__indicator" />
        </button>
      ) : (
        <button
          ref={(node) => { anchorRef.current = node }}
          aria-controls={popover.open ? popover.panelId : undefined}
          aria-expanded={popover.open}
          aria-label={label}
          className="sidebar-online-trigger"
          title={label}
          type="button"
          onClick={() => {
            if (popover.open) {
              popover.closePanel()
            } else {
              popover.openPanel()
            }
          }}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') popover.openPanel()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') popover.scheduleHoverClose()
          }}
        >
          <span aria-hidden="true" className="sidebar-online-trigger__dot" />
          <span className="sidebar-online-trigger__count">{snapshot.onlineCount}</span>
        </button>
      )}
      <SidebarOnlinePresencePopover
        anchorRef={anchorRef}
        open={popover.open}
        panelId={popover.panelId}
        snapshot={snapshot}
        onClose={popover.closePanel}
        onPointerEnter={popover.cancelScheduledClose}
        onPointerLeave={popover.scheduleHoverClose}
      />
    </>
  )
}

function ReleaseUpdateFloatingNotice({
  update,
  confirmingDiscard,
  onRefreshClick,
  onSnooze,
  onGoSave,
  onDiscardAndRefresh,
}: {
  update: AppReleaseUpdate
  confirmingDiscard: boolean
  onRefreshClick: () => void
  onSnooze: () => void
  onGoSave: () => void
  onDiscardAndRefresh: () => void
}) {
  const nextLabel = formatAppReleaseVersionLabel(update.nextVersion)
  const isFeature = update.updateKind === 'feature'

  return (
    <aside
      aria-label={confirmingDiscard ? '确认放弃未保存修改并刷新' : '应用版本更新提示'}
      aria-live="polite"
      className={`trada-release-update${confirmingDiscard ? ' trada-release-update--confirming' : ''}`}
      role="region"
    >
      <div className="trada-release-update__header">
        <span aria-hidden="true" className="trada-release-update__icon">
          {confirmingDiscard ? <AlertTriangle size={15} /> : isFeature ? <Sparkles size={15} /> : <RefreshCw size={15} />}
        </span>
        <div className="trada-release-update__copy">
          <strong>
            {confirmingDiscard
              ? '当前有未保存的修改'
              : isFeature
                ? '发现新版本 · 新功能已发布'
                : '发现新版本 · 问题修复与优化'}
          </strong>
          <span>
            {confirmingDiscard
              ? '刷新页面将丢失尚未保存的编辑内容，建议先保存后再刷新。'
              : isFeature
                ? `当前应用已升级至 ${nextLabel}，刷新页面即可使用新功能。`
                : `当前应用已更新至 ${nextLabel}，刷新页面即可应用最新修复。`}
          </span>
        </div>
      </div>
      <div className="trada-release-update__actions">
        {confirmingDiscard ? (
          <>
            <Button onClick={onGoSave}>先去保存</Button>
            <Button variant="danger" onClick={onDiscardAndRefresh}>放弃修改并刷新</Button>
          </>
        ) : (
          <>
            <Button onClick={onSnooze}>稍后</Button>
            <Button variant="primary" onClick={onRefreshClick}>立即刷新</Button>
          </>
        )}
      </div>
    </aside>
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
  collapsedModifier,
  mainClassName = 'main-content',
  brandRowClassName = 'sidebar-top',
  brandHiddenWhenCollapsed = false,
  collapseLabel,
  expandLabel,
  sidebarLabel,
  releaseUpdateCheck,
  onlinePresence,
  onPrefetchApp,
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
  /** Optional release-update probe overrides for tests and controlled environments. */
  releaseUpdateCheck?: {
    enabled?: boolean
    initialDelayMs?: number
    intervalMs?: number
    cooldownMs?: number
    probe?: (signal: AbortSignal) => Promise<AppReleaseUpdate | null>
    reload?: () => void
  }
  /** Optional online-presence handle overrides for tests and controlled environments. */
  onlinePresence?: OnlinePresenceOptions
  /** Optional host callback invoked when an app switch item triggers entry prefetching. */
  onPrefetchApp?: (href: string) => void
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
  const currentAppKey = appSwitchOptions.find((option) => option.current)?.key
  const hasUnsavedChanges = useHasUnsavedChanges()
  const [availableUpdate, setAvailableUpdate] = useState<AppReleaseUpdate | null>(null)
  const [snoozedUpdateKey, setSnoozedUpdateKey] = useState<string | null>(null)
  const [forceOpenedUpdateKey, setForceOpenedUpdateKey] = useState<string | null>(null)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const releaseProbeRef = useRef(releaseUpdateCheck?.probe)
  releaseProbeRef.current = releaseUpdateCheck?.probe
  const releaseReloadRef = useRef(releaseUpdateCheck?.reload)
  releaseReloadRef.current = releaseUpdateCheck?.reload

  const isAutomatedTestRuntime = typeof process !== 'undefined' && Boolean(
    process.env?.VITEST ||
    process.env?.NODE_ENV === 'test' ||
    process.env?.NODE_TEST_CONTEXT ||
    process.execArgv?.some((arg) => arg === '--test' || arg.startsWith('--test-')),
  )
  const autoProbeEnabled = releaseUpdateCheck?.enabled ?? Boolean(currentAppKey && version.trim() && !RELEASE_METADATA_SOURCE_IS_FALLBACK)
  const onlinePresenceEnabled = onlinePresence?.enabled ?? !isAutomatedTestRuntime
  const onlinePresenceState = useOnlinePresence({ ...onlinePresence, enabled: onlinePresenceEnabled })
  const initialDelayMs = releaseUpdateCheck?.initialDelayMs ?? RELEASE_UPDATE_INITIAL_DELAY_MS
  const intervalMs = releaseUpdateCheck?.intervalMs ?? RELEASE_UPDATE_POLL_INTERVAL_MS
  const cooldownMs = releaseUpdateCheck?.cooldownMs ?? RELEASE_UPDATE_PROBE_COOLDOWN_MS

  useEffect(() => {
    if (!autoProbeEnabled || !currentAppKey || !version.trim()) return undefined

    let disposed = false
    let inFlight = false
    let lastProbeAt = 0
    let activeController: AbortController | null = null

    const isPageVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible'
    const isSessionGateOpen = () => typeof document !== 'undefined' && Boolean(document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])'))

    const runProbe = async (force = false) => {
      if (disposed || inFlight || isSessionGateOpen()) return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      const now = Date.now()
      if (!force && lastProbeAt > 0 && now - lastProbeAt < cooldownMs) return

      inFlight = true
      lastProbeAt = now
      const controller = new AbortController()
      activeController = controller
      try {
        const nextUpdate = releaseProbeRef.current
          ? await releaseProbeRef.current(controller.signal)
          : await probeAppReleaseUpdate({
              appKey: currentAppKey,
              currentVersion: version,
              signal: controller.signal,
            })
        if (disposed || controller.signal.aborted || !nextUpdate) return
        let changed = false
        setAvailableUpdate((previous) => {
          const nextKey = `${nextUpdate.nextVersion}:${nextUpdate.nextCommit}`
          const prevKey = previous ? `${previous.nextVersion}:${previous.nextCommit}` : null
          if (prevKey === nextKey) return previous
          changed = true
          return nextUpdate
        })
        if (changed) setConfirmingDiscard(false)
      } finally {
        inFlight = false
        if (activeController === controller) activeController = null
      }
    }

    const handleVisibility = () => {
      if (isPageVisible()) void runProbe(false)
    }

    const handleNavigationInteraction = () => {
      void runProbe(false)
    }

    const handleNavClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.sidebar-navigation .nav-item, .mobile-menu .nav-item')) {
        void runProbe(false)
      }
    }

    const handlePreloadError = (event: Event) => {
      event.preventDefault()
      void runProbe(true)
    }

    const handleOnline = () => {
      void runProbe(false)
    }

    const initialTimer = window.setTimeout(() => {
      if (isPageVisible()) void runProbe(true)
    }, initialDelayMs)

    const pollTimer = window.setInterval(() => {
      if (isPageVisible()) void runProbe(false)
    }, intervalMs)

    document.addEventListener('visibilitychange', handleVisibility)
    document.addEventListener('click', handleNavClick, true)
    window.addEventListener('focus', handleVisibility)
    window.addEventListener('popstate', handleNavigationInteraction)
    window.addEventListener('hashchange', handleNavigationInteraction)
    window.addEventListener('vite:preloadError', handlePreloadError)
    window.addEventListener('online', handleOnline)

    return () => {
      disposed = true
      activeController?.abort()
      window.clearTimeout(initialTimer)
      window.clearInterval(pollTimer)
      document.removeEventListener('visibilitychange', handleVisibility)
      document.removeEventListener('click', handleNavClick, true)
      window.removeEventListener('focus', handleVisibility)
      window.removeEventListener('popstate', handleNavigationInteraction)
      window.removeEventListener('hashchange', handleNavigationInteraction)
      window.removeEventListener('vite:preloadError', handlePreloadError)
      window.removeEventListener('online', handleOnline)
    }
  }, [autoProbeEnabled, currentAppKey, version, initialDelayMs, intervalMs, cooldownMs])

  const updateKey = availableUpdate ? `${availableUpdate.nextVersion}:${availableUpdate.nextCommit}` : null
  const isSnoozed = Boolean(updateKey && snoozedUpdateKey === updateKey)
  const isForceOpened = Boolean(updateKey && forceOpenedUpdateKey === updateKey)
  const sessionGateOpen = typeof document !== 'undefined' && Boolean(document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])'))
  const floatingUpdateOpen = Boolean(availableUpdate && !sessionGateOpen && (isForceOpened || (!isSnoozed && !hasUnsavedChanges)))
  const showUpdateIndicator = Boolean(availableUpdate && !floatingUpdateOpen)

  function openUpdateNotice() {
    if (!updateKey) return
    setConfirmingDiscard(false)
    setForceOpenedUpdateKey(updateKey)
  }

  function performPageReload() {
    if (releaseReloadRef.current) {
      releaseReloadRef.current()
      return
    }
    if (typeof window !== 'undefined' && window.navigator?.onLine !== false) {
      window.location.reload()
    }
  }

  function handleRefreshClick() {
    if (hasActiveUnsavedChanges()) {
      if (updateKey) setForceOpenedUpdateKey(updateKey)
      setConfirmingDiscard(true)
      return
    }
    performPageReload()
  }

  function handleSnoozeUpdate() {
    if (!updateKey) return
    setConfirmingDiscard(false)
    setForceOpenedUpdateKey(null)
    setSnoozedUpdateKey(updateKey)
  }

  function handleGoSave() {
    setConfirmingDiscard(false)
    setForceOpenedUpdateKey(null)
  }

  function handleDiscardAndRefresh() {
    allowBeforeUnloadOnce()
    setConfirmingDiscard(false)
    performPageReload()
  }

  useEffect(() => {
    try {
      window.localStorage?.setItem('trada.sidebar.collapsed.v1', collapsed ? '1' : '0')
    } catch {
      // Storage is optional in private/sandboxed contexts.
    }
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
      if (onlinePresenceEnabled) {
        onlinePresenceState.refresh()
      }
    }
  }, [mobile.menuOpen, onlinePresenceEnabled, onlinePresenceState.refresh])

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

  const openUpdateNoticeRef = useRef<() => void>(() => {})
  openUpdateNoticeRef.current = openUpdateNotice
  const visibleUpdate = showUpdateIndicator ? availableUpdate : null
  const trimmedVersion = version.trim()
  const versionLabel = trimmedVersion ? formatAppReleaseVersionLabel(trimmedVersion) : ''
  const { source: releaseSource } = RELEASE_METADATA
  const versionTitle = versionLabel
    ? `${releaseSource.commit}，${releaseSource.committedAt}${releaseSource.dirty ? '，本地开发，尚未发布' : ''}`
    : ''
  const nextUpdateLabel = visibleUpdate ? formatAppReleaseVersionLabel(visibleUpdate.nextVersion) : ''
  const sidebarChromeValue = useMemo(() => ({
    collapsed,
    versionLabel,
    versionTitle,
    isLocalDev: releaseSource.dirty,
    nextUpdateLabel,
    onOpenUpdate: () => openUpdateNoticeRef.current(),
  }), [collapsed, versionLabel, versionTitle, releaseSource.dirty, nextUpdateLabel])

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
          {showUpdateIndicator && availableUpdate ? (
            <button
              aria-label={`发现新版本 ${formatAppReleaseVersionLabel(availableUpdate.nextVersion)}，点击查看更新`}
              className="icon-button icon-button--light mobile-update-toggle"
              title={`发现新版本 ${formatAppReleaseVersionLabel(availableUpdate.nextVersion)}，点击查看更新`}
              type="button"
              onClick={openUpdateNotice}
            >
              <RefreshCw aria-hidden="true" size={16} />
              <span aria-hidden="true" className="mobile-update-toggle__dot" />
            </button>
          ) : null}
          {hasAppSwitch ? (
            <IconButton
              aria-expanded={appSwitchOpen}
              className="mobile-app-switch-toggle"
              icon={appSwitchOpen ? <X aria-hidden="true" size={18} /> : <LayoutGrid aria-hidden="true" size={18} />}
              label={appSwitchOpen ? '关闭所有应用' : '打开所有应用'}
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
            <ScrollArea
              as="nav"
              aria-label="所有应用"
              className="mobile-menu mobile-app-switch-panel"
              viewportClassName="mobile-app-switch-panel__viewport"
              ref={node => { mobileMenuRef.current = node }}
            >
              <MobileAppSwitch options={appSwitchOptions} standalone onPrefetchApp={onPrefetchApp} onSelect={() => setAppSwitchOpen(false)} />
            </ScrollArea>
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
              <MobileMenuOnlinePresence
                enabled={onlinePresenceEnabled}
                snapshot={onlinePresenceState.snapshot}
                unauthorized={onlinePresenceState.unauthorized}
              />
              <MobileMenuTheme onSelect={mobile.onToggleMenu} />
            </ScrollArea>
          </>
        ) : null}
      </header>
      <aside aria-label={sidebarLabel} className="sidebar">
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
        <SidebarChromeContext.Provider value={sidebarChromeValue}>
          <div className="sidebar-end">
            {visibleUpdate ? (
              <SidebarUpdateBanner
                collapsed={collapsed}
                updateAvailable={visibleUpdate}
                onOpenUpdate={openUpdateNotice}
              />
            ) : null}
            <div className="sidebar-dock">
              <div className="sidebar-footer">{footer}</div>
              <div className="sidebar-dock__tools">
                <AppSwitchMenu options={appSwitchOptions} collapsed={collapsed} onPrefetchApp={onPrefetchApp} />
                {onlinePresenceEnabled && !onlinePresenceState.unauthorized && onlinePresenceState.snapshot ? (
                  <SidebarOnlinePresenceButton
                    collapsed={collapsed}
                    snapshot={onlinePresenceState.snapshot}
                    refresh={onlinePresenceState.refresh}
                    hoverCloseDelayMs={onlinePresence?.hoverCloseDelayMs}
                  />
                ) : null}
              </div>
            </div>
          </div>
        </SidebarChromeContext.Provider>
      </aside>
      <ScrollArea as="main" className={mainClassName} viewportClassName="app-shell__main-viewport"><MobileConnectionStatus />{previewChrome?.banner}{statusBanner}{children}</ScrollArea>
      {overlay}
      {floatingUpdateOpen && availableUpdate ? (
        <ReleaseUpdateFloatingNotice
          update={availableUpdate}
          confirmingDiscard={confirmingDiscard}
          onRefreshClick={handleRefreshClick}
          onSnooze={handleSnoozeUpdate}
          onGoSave={handleGoSave}
          onDiscardAndRefresh={handleDiscardAndRefresh}
        />
      ) : null}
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
