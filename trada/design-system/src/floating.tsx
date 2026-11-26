import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { ScrollArea } from './scrollArea'

type Side = 'top' | 'bottom' | 'left' | 'right'
export type FloatingPlacement = Side | `${Side}-${'start' | 'center' | 'end'}`
export type FloatingPoint = { x: number; y: number }
export type FloatingLayerOptions = {
  placement?: FloatingPlacement
  gap?: number
  margin?: number
  fallbackWidth?: number
  fallbackHeight?: number
  matchAnchorWidth?: boolean
  hideWhenAnchorOutOfView?: boolean
  anchorPoint?: FloatingPoint
  onAnchorOutOfView?: () => void
}
const EXIT_MS = 120
const ParentLayer = createContext<string | null>(null)
const InteractionScope = createContext(true)
export function FloatingInteractionScope({ active, children }: { active: boolean; children: ReactNode }) {
  const parentActive = useContext(InteractionScope)
  return <InteractionScope.Provider value={active && parentActive}>{children}</InteractionScope.Provider>
}
type LayerEntry = { parent: string | null; node: HTMLElement; close: () => void; group?: string }
const layers = new Map<string, LayerEntry>()
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))

/** Layout is measured on the untransformed outer layer; motion belongs to its child. */
export function useFloatingLayerPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  layerRef: RefObject<HTMLElement | null>,
  { placement = 'bottom-end', gap = 8, margin = 12, fallbackWidth = 280, fallbackHeight = 120,
    matchAnchorWidth = false, hideWhenAnchorOutOfView = true, anchorPoint, onAnchorOutOfView }: FloatingLayerOptions = {},
) {
  const [position, setPosition] = useState<{ placement: FloatingPlacement; style: CSSProperties } | null>(null)
  const lockedSideRef = useRef<Side | null>(null)
  const outOfViewNotifiedRef = useRef(false)
  const outOfViewCallbackRef = useRef(onAnchorOutOfView)
  outOfViewCallbackRef.current = onAnchorOutOfView
  const x = anchorPoint?.x
  const y = anchorPoint?.y
  useLayoutEffect(() => {
    lockedSideRef.current = null
    outOfViewNotifiedRef.current = false
  }, [open, placement, x, y])
  const updatePosition = useCallback((syncDom = false) => {
    const anchor = anchorRef.current
    if (!anchor && (x === undefined || y === undefined)) return
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth
    const viewportHeight = window.visualViewport?.height || window.innerHeight
    const point = x !== undefined && y !== undefined
    const rect = point ? { left: x, right: x, top: y, bottom: y, width: 0, height: 0 } : anchor!.getBoundingClientRect()
    const element = layerRef.current
    // offset dimensions are unaffected by the inner element's enter/exit transform.
    const maxViewportWidth = Math.max(0, viewportWidth - margin * 2)
    const minAnchorWidth = matchAnchorWidth && rect.width > 0 ? Math.min(Math.round(rect.width), maxViewportWidth) : 0
    const width = Math.min(Math.max(element?.offsetWidth || fallbackWidth, minAnchorWidth), maxViewportWidth)
    const height = Math.min(element?.offsetHeight || fallbackHeight, Math.max(0, viewportHeight - margin * 2))
    const [preferredSide, align = 'center'] = placement.split('-') as [Side, 'start' | 'center' | 'end' | undefined]
    const distance = point ? 0 : gap
    const available = { top: rect.top - margin - distance, bottom: viewportHeight - rect.bottom - margin - distance,
      left: rect.left - margin - distance, right: viewportWidth - rect.right - margin - distance }
    const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }
    const candidates: Side[] = [preferredSide, opposite[preferredSide]]
    const side = lockedSideRef.current
      ?? (candidates.find((value) => available[value] >= (value === 'top' || value === 'bottom' ? height : width)) ?? preferredSide)
    if (!lockedSideRef.current && (element || point)) lockedSideRef.current = side
    let left = rect.left
    let top = rect.top
    if (point) {
      left = rect.left + width > viewportWidth - margin ? rect.left - width : rect.left
      top = rect.top + height > viewportHeight - margin ? rect.top - height : rect.top
    } else if (side === 'top' || side === 'bottom') {
      top = side === 'top' ? rect.top - height - distance : rect.bottom + distance
      left = align === 'start' ? rect.left : align === 'end' ? rect.right - width : rect.left + (rect.width - width) / 2
    } else {
      left = side === 'left' ? rect.left - width - distance : rect.right + distance
      top = align === 'start' ? rect.top : align === 'end' ? rect.bottom - height : rect.top + (rect.height - height) / 2
    }
    let minLeft = margin
    let maxLeft = viewportWidth - width - margin
    let visible = point || !hideWhenAnchorOutOfView || (rect.width === 0 && rect.height === 0)
      || (rect.right > 0 && rect.left < viewportWidth && rect.bottom > 0 && rect.top < viewportHeight)
    if (visible && !point && hideWhenAnchorOutOfView && anchor && rect.width > 0) {
      const modalScope = anchor.closest('[role="dialog"][aria-modal="true"]')
      for (let parent = anchor.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const css = window.getComputedStyle(parent)
        if (/(auto|scroll|hidden|clip)/.test(`${css.overflow}${css.overflowX}${css.overflowY}`)) {
          const boundary = parent.getBoundingClientRect()
          if (rect.right <= boundary.left || rect.left >= boundary.right || rect.bottom <= boundary.top || rect.top >= boundary.bottom) visible = false
          const nextMinLeft = Math.max(minLeft, Math.round(boundary.left) + margin)
          const nextMaxLeft = Math.min(maxLeft, Math.round(boundary.right) - width - margin)
          if (nextMinLeft <= nextMaxLeft) {
            minLeft = nextMinLeft
            maxLeft = nextMaxLeft
          }
        }
        // Fixed modals escape background scrolling containers, but their own clipping still applies.
        if (parent === modalScope) break
      }
    }
    const resolvedPlacement = (align === 'center' ? side : `${side}-${align}`) as FloatingPlacement
    const resolvedLeft = clamp(Math.round(left), minLeft, maxLeft)
    const resolvedTop = point || side === 'left' || side === 'right'
      ? clamp(Math.round(top), margin, viewportHeight - height - margin)
      : Math.round(top)
    const availableHeight = side === 'top' || side === 'bottom'
      ? Math.max(160, Math.floor(available[side]))
      : Math.max(160, Math.floor(viewportHeight - margin * 2))
    const nextStyle: CSSProperties = {
      position: 'fixed' as const,
      left: resolvedLeft,
      top: resolvedTop,
      minWidth: minAnchorWidth > 0 ? minAnchorWidth : undefined,
      visibility: visible ? undefined : 'hidden' as const,
      zIndex: 'var(--trada-z-popover)',
      '--trada-floating-available-height': `${availableHeight}px`,
    } as CSSProperties
    if (syncDom && element) {
      element.dataset.placement = resolvedPlacement
      element.style.left = `${resolvedLeft}px`
      element.style.top = `${resolvedTop}px`
      element.style.minWidth = minAnchorWidth > 0 ? `${minAnchorWidth}px` : ''
      element.style.visibility = visible ? '' : 'hidden'
      element.style.setProperty('--trada-floating-available-height', `${availableHeight}px`)
    }
    if (!visible) {
      if (!outOfViewNotifiedRef.current) {
        outOfViewNotifiedRef.current = true
        outOfViewCallbackRef.current?.()
      }
    } else {
      outOfViewNotifiedRef.current = false
    }
    const next = { placement: resolvedPlacement, style: nextStyle }
    setPosition((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
  }, [anchorRef, layerRef, placement, gap, margin, fallbackWidth, fallbackHeight, matchAnchorWidth, hideWhenAnchorOutOfView, x, y])

  useLayoutEffect(() => { if (open) updatePosition() }, [open, updatePosition])
  useEffect(() => {
    if (!open) return
    let frame = 0
    const updateOnScroll = () => updatePosition(true)
    const update = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => { frame = 0; updatePosition(true) })
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', updateOnScroll, true)
    window.visualViewport?.addEventListener('resize', update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => updatePosition())
    if (anchorRef.current) observer?.observe(anchorRef.current)
    if (layerRef.current) observer?.observe(layerRef.current)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', updateOnScroll, true)
      window.visualViewport?.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [open, anchorRef, layerRef, updatePosition])
  return { placement: position?.placement ?? placement, style: position?.style ?? {
    position: 'fixed' as const, left: 0, top: 0, visibility: 'hidden' as const, zIndex: 'var(--trada-z-popover)',
  }, updatePosition }
}

/** Keep only inert pixels during exit. Logical close, permission and business state update immediately. */
export function useFloatingPresence(open: boolean) {
  const [present, setPresent] = useState(open)
  useLayoutEffect(() => {
    if (open) { setPresent(true); return }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setPresent(false); return }
    const timer = window.setTimeout(() => setPresent(false), EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])
  return { present: open || present, state: open ? 'open' as const : 'closed' as const }
}

function containsLayer(id: string, target: Node): boolean {
  for (const [candidate, layer] of layers) {
    if (!layer.node.contains(target)) continue
    let current: string | null = candidate
    while (current) {
      if (current === id) return true
      current = layers.get(current)?.parent ?? null
    }
  }
  return false
}

function topLayerId() {
  // React mounts child layout effects before parents, so insertion order alone
  // cannot identify the visually topmost nested portal.
  return Array.from(layers.keys()).reverse().find((id) => !Array.from(layers.values()).some((entry) => entry.parent === id))
}

const menuItems = (node: HTMLElement) => Array.from(node.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'))
  .filter((item) => !item.matches(':disabled,[aria-disabled="true"],[hidden]') && !item.closest('[hidden],[inert]'))

export function useMenuKeyboardNavigation({ onClose }: { onClose?: () => void } = {}) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  return useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return
    if (event.key === 'Tab') {
      closeRef.current?.()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = menuItems(event.currentTarget)
    if (items.length === 0) return
    event.preventDefault()
    const current = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (current + 1) % items.length
      : (current <= 0 ? items.length : current) - 1
    items[next]?.focus({ preventScroll: true })
    items[next]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [])
}

export interface FloatingPopoverProps extends Omit<HTMLAttributes<HTMLElement>, 'role'> {
  open: boolean
  onClose: () => void
  anchorRef?: RefObject<HTMLElement | null>
  anchorPoint?: FloatingPoint
  placement?: FloatingPlacement
  width?: number | 'auto'
  matchAnchorWidth?: boolean
  role?: 'dialog' | 'menu' | 'tooltip'
  label: string
  initialFocus?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  exclusiveGroup?: string
  contentRef?: RefObject<HTMLDivElement | null>
  /** Present as an accessible bottom sheet on narrow mobile screens (<= 767px). */
  mobileSheet?: boolean
  children: ReactNode
}

export function FloatingPopover({ open: requestedOpen, onClose, anchorRef, anchorPoint, placement = 'bottom-end', width = 320, matchAnchorWidth = false,
  role = 'dialog', label, initialFocus = false, returnFocusRef, exclusiveGroup, contentRef, mobileSheet = false,
  children, className = '', style, onKeyDown, ...props }: FloatingPopoverProps) {
  const id = useId()
  const parent = useContext(ParentLayer)
  const ancestorActive = useContext(InteractionScope)
  const [ancestorDismissed, setAncestorDismissed] = useState(false)
  const open = requestedOpen && ancestorActive && !ancestorDismissed
  const emptyAnchor = useRef<HTMLElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const initialFocusDone = useRef<string | null>(null)
  const closeRef = useRef(onClose)
  const previousChildren = useRef(children)
  const { present, state } = useFloatingPresence(open)
  const position = useFloatingLayerPosition(open, anchorRef ?? emptyAnchor, rootRef, {
    placement, fallbackWidth: width === 'auto' ? 220 : width, anchorPoint, matchAnchorWidth,
    onAnchorOutOfView: () => {
      if (rootRef.current?.contains(document.activeElement)) return
      closeRef.current()
    },
  })
  useLayoutEffect(() => { closeRef.current = onClose; if (open) previousChildren.current = children })
  useLayoutEffect(() => {
    if (!requestedOpen) { setAncestorDismissed(false); return }
    if (!ancestorActive) { setAncestorDismissed(true); closeRef.current() }
  }, [requestedOpen, ancestorActive])

  useLayoutEffect(() => {
    if (!open || !rootRef.current) return
    openerRef.current = returnFocusRef?.current ?? anchorRef?.current
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    if (exclusiveGroup) for (const [otherId, entry] of layers) {
      if (otherId !== parent && entry.parent === parent && entry.group === exclusiveGroup) entry.close()
    }
    layers.set(id, { parent, node: rootRef.current, close: () => closeRef.current(), group: exclusiveGroup })
    return () => {
      const node = rootRef.current
      const focusWasInside = node?.contains(document.activeElement)
      layers.delete(id)
      const opener = returnFocusRef ? returnFocusRef.current : openerRef.current
      if (focusWasInside && opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [open, id, parent, exclusiveGroup, role, returnFocusRef, anchorRef])

  useLayoutEffect(() => {
    if (!open) { initialFocusDone.current = null; return }
    // Browsers reject focus while the first measurement still hides the layer.
    if (!initialFocus || role === 'tooltip' || initialFocusDone.current === role || position.style.visibility === 'hidden') return
    if (document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])')) return
    const node = innerRef.current
    const first = node && (role === 'menu' ? menuItems(node)[0] : node.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]'))
    ;(first ?? node)?.focus({ preventScroll: true })
    initialFocusDone.current = role
  }, [open, initialFocus, role, position.style.visibility])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (anchorRef?.current?.contains(target) || containsLayer(id, target)) return
      closeRef.current()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Escape' || topLayerId() !== id) return
      // A stale business popover must never intercept the session hard gate.
      if (document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])')) return
      const focusWasInside = document.activeElement instanceof Node && containsLayer(id, document.activeElement)
      event.preventDefault()
      event.stopImmediatePropagation()
      closeRef.current()
      const opener = returnFocusRef ? returnFocusRef.current : openerRef.current
      if (role !== 'tooltip' && (focusWasInside || document.activeElement === document.body)) opener?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [open, anchorRef, returnFocusRef, id, role])

  const handleMenuKeyDown = useMenuKeyboardNavigation({ onClose: () => closeRef.current() })
  if (!present || typeof document === 'undefined') return null
  return createPortal(
    <ParentLayer.Provider value={id}>
      <FloatingInteractionScope active={open}>
      {mobileSheet ? (
        <div
          aria-hidden="true"
          className="trada-floating-sheet-backdrop"
          data-state={state}
          onClick={() => closeRef.current()}
        />
      ) : null}
      <div ref={rootRef} className="trada-floating-layer" data-trada-floating-root={id} data-placement={position.placement}
        data-mobile-sheet={mobileSheet ? 'true' : undefined}
        data-state={state} aria-hidden={!open || undefined} inert={!open || undefined}
        style={{ ...position.style, width: position.style.width ?? (width === 'auto' ? 'fit-content' : `min(${width}px, calc(100vw - 24px))`) }}>
        <ScrollArea {...props} ref={(viewport) => {
          const surface = viewport?.closest<HTMLDivElement>('.trada-floating-surface') ?? null
          innerRef.current = surface
          if (contentRef) contentRef.current = surface
        }}
          viewportClassName="trada-floating-surface__viewport"
          viewportProps={{ tabIndex: role === 'tooltip' ? undefined : -1 }}
          className={`trada-floating-surface trada-floating-surface--${role} ${className}`.trim()}
          role={role} aria-label={label} tabIndex={role === 'tooltip' ? undefined : -1} style={style}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            if (role === 'menu') handleMenuKeyDown(event)
          }}>
          {mobileSheet ? (
            <div className="trada-floating-sheet-header">
              <span aria-hidden="true" className="trada-sheet-handle" />
              <div className="trada-floating-sheet-header__row">
                <strong className="trada-floating-sheet-header__title">{label}</strong>
                <button
                  aria-label={`关闭${label}`}
                  className="icon-button icon-button--light trada-floating-sheet-header__close"
                  type="button"
                  onClick={() => closeRef.current()}
                >
                  <X aria-hidden="true" size={16} />
                </button>
              </div>
            </div>
          ) : null}
          {open ? children : previousChildren.current}
        </ScrollArea>
      </div>
      </FloatingInteractionScope>
    </ParentLayer.Provider>, document.body,
  )
}

/** Long-lived adapters: FormDesk draft actions and Stoka planning tools; no business state lives here. */
export function FloatingToolbar({ label, children, className = '', bare = false, align = 'end' }: { label: string; children: ReactNode; className?: string; bare?: boolean; align?: 'start' | 'end' }) {
  return <div className={`trada-floating-toolbar trada-floating-toolbar--${align}${bare ? ' trada-floating-toolbar--bare' : ''} ${className}`.trim()} role="group" aria-label={label}>{children}</div>
}

export function FloatingAction({ label, icon, active = false, className = '', ref, ...props }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label: string; icon?: ReactNode; active?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <button {...props} ref={ref} type={props.type ?? 'button'} className={`trada-floating-action ${className}`.trim()}
    data-active={active || undefined}>{icon}<span>{label}</span></button>
}
