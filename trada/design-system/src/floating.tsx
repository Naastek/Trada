import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ButtonHTMLAttributes, type Context, type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref, type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { isComposingEvent } from './ime'
import { ScrollArea } from './scrollArea'

export { isComposingEvent, type KeyboardLikeEvent } from './ime'

export type OverlayCloseReason =
  | 'escape-key'
  | 'outside-press'
  | 'backdrop-press'
  | 'close-button'
  | 'drag-dismiss'
  | 'focus-out'
  | 'anchor-out-of-view'
  | 'ancestor-closed'
  | 'exclusive-group'
  | 'programmatic'

export type OverlayCloseSource = 'keyboard' | 'pointer' | 'gesture' | 'system'

export interface OverlayCloseEvent {
  readonly reason: OverlayCloseReason
  readonly source: OverlayCloseSource
  readonly nativeEvent?: Event | { nativeEvent?: Event }
  cancel: () => void
  readonly canceled: boolean
}

export function createOverlayCloseEvent(
  reason: OverlayCloseReason,
  source: OverlayCloseSource,
  nativeEvent?: Event | { nativeEvent?: Event },
): OverlayCloseEvent {
  let canceled = false
  return {
    reason,
    source,
    nativeEvent,
    cancel() {
      canceled = true
    },
    get canceled() {
      return canceled
    },
  }
}

export type OverlayLayerKind = 'popover' | 'modal' | 'drawer'

export interface OverlayLayerRegistration {
  id: string
  kind: OverlayLayerKind
  parent: string | null
  node: HTMLElement
  close: (event?: OverlayCloseEvent) => boolean | void
  group?: string
}

function triggerSheetHaptic() {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  try { navigator.vibrate(8) } catch { /* silent fallback */ }
}

function rubberBandDistance(delta: number, maxStretch: number) {
  return Math.round((delta * maxStretch) / (delta + maxStretch))
}

export interface BottomSheetDragOptions {
  open: boolean
  enabled: boolean
  alwaysBottom?: boolean
  onClose: () => void
  sheetRef: RefObject<HTMLElement | null>
  backdropRef?: RefObject<HTMLElement | null>
}

export interface BottomSheetDragResult {
  dragging: boolean
  settling: boolean
  handlePointerDown: (event: ReactPointerEvent<HTMLElement>) => void
}

/**
 * Shared touch/pointer drag-to-dismiss physics for bottom sheets (Drawer, Modal sheet,
 * FloatingPopover mobileSheet). Tracks finger 1:1 downward while fading the backdrop,
 * rubber-bands upward over-pull, and snaps back with spring timing when below threshold.
 */
export function useBottomSheetDrag({
  open,
  enabled,
  alwaysBottom = false,
  onClose,
  sheetRef,
  backdropRef,
}: BottomSheetDragOptions): BottomSheetDragResult {
  const [dragging, setDragging] = useState(false)
  const [settling, setSettling] = useState(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const settleTimerRef = useRef<number | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startY: number
    startX: number
    lastY: number
    lastTime: number
    velocityY: number
    offsetY: number
    locked: boolean
    captureTarget: HTMLElement | null
  } | null>(null)

  const clearDragStyles = useCallback(() => {
    const sheet = sheetRef.current
    const backdrop = backdropRef?.current
    if (sheet) {
      sheet.style.removeProperty('--trada-sheet-drag-y')
    }
    if (backdrop) {
      backdrop.style.removeProperty('--trada-sheet-backdrop-opacity')
    }
  }, [backdropRef, sheetRef])

  useEffect(() => {
    if (!open) {
      dragRef.current = null
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
      setDragging(false)
      setSettling(false)
      clearDragStyles()
    }
  }, [open, clearDragStyles])

  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
  }, [])

  const applyDragOffset = useCallback((offsetY: number) => {
    const sheet = sheetRef.current
    const backdrop = backdropRef?.current
    if (sheet) {
      sheet.style.setProperty('--trada-sheet-drag-y', `${offsetY}px`)
    }
    if (backdrop) {
      const sheetHeight = sheet?.offsetHeight || 360
      const progress = offsetY > 0 ? Math.min(1, offsetY / Math.max(180, sheetHeight * 0.65)) : 0
      const opacity = Math.max(0.15, 1 - progress * 0.85)
      backdrop.style.setProperty('--trada-sheet-backdrop-opacity', opacity.toFixed(3))
    }
  }, [backdropRef, sheetRef])

  const finishDrag = useCallback((cancelled: boolean) => {
    const state = dragRef.current
    if (!state) return
    dragRef.current = null
    if (state.captureTarget && typeof state.captureTarget.hasPointerCapture === 'function') {
      try {
        if (state.captureTarget.hasPointerCapture(state.pointerId)) {
          state.captureTarget.releasePointerCapture(state.pointerId)
        }
      } catch { /* ignore */ }
    }
    setDragging(false)

    const sheetHeight = sheetRef.current?.offsetHeight || 360
    const distanceThreshold = Math.min(120, Math.max(72, Math.round(sheetHeight * 0.28)))
    const shouldDismiss = !cancelled && state.locked && (
      state.offsetY >= distanceThreshold
      || (state.offsetY >= 36 && state.velocityY >= 0.45)
    )

    if (shouldDismiss) {
      triggerSheetHaptic()
      clearDragStyles()
      onCloseRef.current()
      return
    }

    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced || !state.locked || state.offsetY === 0) {
      clearDragStyles()
      return
    }

    setSettling(true)
    applyDragOffset(0)
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      setSettling(false)
      clearDragStyles()
    }, 340)
  }, [applyDragOffset, clearDragStyles, sheetRef])

  useEffect(() => {
    if (!dragging) return undefined

    const handleMove = (event: PointerEvent) => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) return
      const rawDy = event.clientY - state.startY
      const rawDx = Math.abs(event.clientX - state.startX)
      if (!state.locked) {
        if (rawDx > 12 && rawDx > Math.abs(rawDy)) {
          finishDrag(true)
          return
        }
        if (Math.abs(rawDy) < 4) return
        state.locked = true
      }
      const now = event.timeStamp || Date.now()
      const dt = now - state.lastTime
      if (dt >= 8) {
        const instantVelocity = (event.clientY - state.lastY) / dt
        state.velocityY = state.velocityY * 0.4 + instantVelocity * 0.6
        state.lastY = event.clientY
        state.lastTime = now
      }
      const offsetY = rawDy >= 0 ? Math.round(rawDy) : -rubberBandDistance(-rawDy, 20)
      state.offsetY = offsetY
      applyDragOffset(offsetY)
    }

    const handleUp = (event: PointerEvent) => {
      if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return
      finishDrag(false)
    }

    const handleCancel = (event: PointerEvent) => {
      if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return
      finishDrag(true)
    }

    window.addEventListener('pointermove', handleMove, { passive: true })
    window.addEventListener('pointerup', handleUp, { passive: true })
    window.addEventListener('pointercancel', handleCancel, { passive: true })
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
    }
  }, [applyDragOffset, dragging, finishDrag])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!open || !enabled) return
    if (event.button !== undefined && event.button !== 0) return
    const isNarrow = alwaysBottom || (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches)
    if (!isNarrow) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a, input, textarea, select, [role="button"]')) return

    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
      setSettling(false)
    }
    const captureTarget = event.currentTarget
    if (typeof captureTarget.setPointerCapture === 'function') {
      try { captureTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      lastY: event.clientY,
      lastTime: event.timeStamp || Date.now(),
      velocityY: 0,
      offsetY: 0,
      locked: false,
      captureTarget,
    }
    setDragging(true)
  }, [alwaysBottom, enabled, open])

  return { dragging, settling, handlePointerDown }
}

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
  anchorKey?: string | number | null
  onAnchorOutOfView?: () => void
}
const EXIT_MS = 120
const OVERLAY_PARENT_KEY = Symbol.for('@trada/ui.overlayParentContext')
const OVERLAY_LAYERS_KEY = Symbol.for('@trada/ui.overlayLayersMap')
const globalRegistry = globalThis as Record<symbol, unknown>
const ParentLayer: Context<string | null> = (
  globalRegistry[OVERLAY_PARENT_KEY] as Context<string | null> | undefined
) ?? (globalRegistry[OVERLAY_PARENT_KEY] = createContext<string | null>(null)) as Context<string | null>
const InteractionScope = createContext(true)
export function FloatingInteractionScope({ active, children }: { active: boolean; children: ReactNode }) {
  const parentActive = useContext(InteractionScope)
  return <InteractionScope.Provider value={active && parentActive}>{children}</InteractionScope.Provider>
}
export function OverlayLayerScope({ id, children }: { id: string; children: ReactNode }) {
  return <ParentLayer.Provider value={id}>{children}</ParentLayer.Provider>
}
export function useParentOverlayId(): string | null {
  return useContext(ParentLayer)
}
const layers: Map<string, OverlayLayerRegistration> = (
  globalRegistry[OVERLAY_LAYERS_KEY] as Map<string, OverlayLayerRegistration> | undefined
) ?? (globalRegistry[OVERLAY_LAYERS_KEY] = new Map<string, OverlayLayerRegistration>()) as Map<string, OverlayLayerRegistration>
export function registerOverlayLayer(entry: OverlayLayerRegistration): () => void {
  layers.set(entry.id, entry)
  return () => {
    if (layers.get(entry.id) === entry) {
      layers.delete(entry.id)
    }
  }
}
export function getTopOverlayLayerId(): string | undefined {
  // React mounts child layout effects before parents, so insertion order alone
  // cannot identify the visually topmost nested portal.
  return Array.from(layers.keys()).reverse().find((id) => !Array.from(layers.values()).some((entry) => entry.parent === id))
}
export function getOverlayStackIds(): string[] {
  return Array.from(layers.keys())
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))

export interface OverlayTriggerOpenOptions {
  trigger?: HTMLElement | null
  triggerId?: string
  anchorPoint?: FloatingPoint
}

export interface OverlayHandleSnapshot<TPayload = unknown> {
  readonly open: boolean
  readonly payload: TPayload | null
  readonly activeTriggerId: string | null
  readonly anchorPoint: FloatingPoint | undefined
  readonly revision: number
}

export interface OverlayHandleStore<TPayload = unknown> {
  readonly anchorRef: RefObject<HTMLElement | null>
  getSnapshot: () => OverlayHandleSnapshot<TPayload>
  subscribe: (listener: () => void) => () => void
  openWith: (payload: TPayload, options?: OverlayTriggerOpenOptions) => void
  toggleWith: (payload: TPayload, options?: OverlayTriggerOpenOptions) => void
  close: (event?: OverlayCloseEvent) => void
  registerTrigger: (triggerId: string, node: HTMLElement | null) => void
  isRegisteredTrigger: (node: Node | null) => boolean
}

export interface OverlayTriggerPropsOptions {
  ariaHaspopup?: 'menu' | 'dialog' | 'listbox' | 'true'
  controlsId?: string
}

export interface OverlayTriggerProps {
  ref: (node: HTMLElement | null) => void
  'aria-expanded': boolean
  'aria-controls'?: string
  'aria-haspopup'?: 'menu' | 'dialog' | 'listbox' | 'true'
  'data-overlay-trigger-id': string
  'data-overlay-active'?: 'true'
  onClick: (event: ReactMouseEvent<HTMLElement>) => void
}

export interface OverlayHandle<TPayload = unknown> {
  readonly open: boolean
  readonly payload: TPayload | null
  readonly activeTriggerId: string | null
  readonly anchorRef: RefObject<HTMLElement | null>
  readonly anchorPoint: FloatingPoint | undefined
  readonly revision: number
  readonly store: OverlayHandleStore<TPayload>
  openWith: (payload: TPayload, options?: OverlayTriggerOpenOptions) => void
  toggleWith: (payload: TPayload, options?: OverlayTriggerOpenOptions) => void
  close: (event?: OverlayCloseEvent) => void
  getTriggerProps: (triggerId: string, payload: TPayload, options?: OverlayTriggerPropsOptions) => OverlayTriggerProps
}

/**
 * Detached single-overlay multi-trigger controller with shared typed payload.
 * Allows dense tables to mount one shared FloatingPopover / Modal / Drawer
 * controlled by any number of row triggers without per-row portal overhead.
 */
export function createOverlayHandle<TPayload = unknown>(): OverlayHandleStore<TPayload> {
  const anchorRef: { current: HTMLElement | null } = { current: null }
  const triggers = new Map<string, HTMLElement>()
  const listeners = new Set<() => void>()
  let snapshot: OverlayHandleSnapshot<TPayload> = {
    open: false,
    payload: null,
    activeTriggerId: null,
    anchorPoint: undefined,
    revision: 0,
  }

  const emit = () => {
    for (const listener of listeners) listener()
  }

  const openWith = (payload: TPayload, options?: OverlayTriggerOpenOptions) => {
    const triggerId = options?.triggerId ?? null
    const resolvedTrigger = options?.trigger ?? (triggerId ? triggers.get(triggerId) ?? null : null)
    if (resolvedTrigger) {
      anchorRef.current = resolvedTrigger
    } else if (options?.anchorPoint) {
      anchorRef.current = null
    }
    snapshot = {
      open: true,
      payload,
      activeTriggerId: triggerId,
      anchorPoint: options?.anchorPoint,
      revision: snapshot.revision + 1,
    }
    emit()
  }

  const close = (_event?: OverlayCloseEvent) => {
    if (!snapshot.open && snapshot.payload === null && snapshot.activeTriggerId === null) return
    snapshot = {
      open: false,
      payload: null,
      activeTriggerId: null,
      anchorPoint: undefined,
      revision: snapshot.revision + 1,
    }
    emit()
  }

  const toggleWith = (payload: TPayload, options?: OverlayTriggerOpenOptions) => {
    const triggerId = options?.triggerId ?? null
    if (snapshot.open && triggerId !== null && snapshot.activeTriggerId === triggerId) {
      close(createOverlayCloseEvent('programmatic', 'pointer'))
      return
    }
    openWith(payload, options)
  }

  const registerTrigger = (triggerId: string, node: HTMLElement | null) => {
    if (node) {
      triggers.set(triggerId, node)
      if (snapshot.open && snapshot.activeTriggerId === triggerId) {
        anchorRef.current = node
      }
    } else {
      triggers.delete(triggerId)
    }
  }

  const isRegisteredTrigger = (node: Node | null): boolean => {
    if (!node) return false
    for (const element of triggers.values()) {
      if (element.contains(node)) return true
    }
    return false
  }

  return {
    anchorRef,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    openWith,
    toggleWith,
    close,
    registerTrigger,
    isRegisteredTrigger,
  }
}

export function useOverlayHandle<TPayload = unknown>(externalStore?: OverlayHandleStore<TPayload>): OverlayHandle<TPayload> {
  const localStoreRef = useRef<OverlayHandleStore<TPayload> | null>(null)
  if (!externalStore && !localStoreRef.current) {
    localStoreRef.current = createOverlayHandle<TPayload>()
  }
  const store = externalStore ?? localStoreRef.current!
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  const getTriggerProps = useCallback((
    triggerId: string,
    payload: TPayload,
    options?: OverlayTriggerPropsOptions,
  ): OverlayTriggerProps => {
    const active = snapshot.open && snapshot.activeTriggerId === triggerId
    return {
      ref: (node) => store.registerTrigger(triggerId, node),
      'aria-expanded': active,
      'aria-controls': active ? options?.controlsId : undefined,
      'aria-haspopup': options?.ariaHaspopup,
      'data-overlay-trigger-id': triggerId,
      'data-overlay-active': active ? 'true' : undefined,
      onClick: (event) => {
        store.toggleWith(payload, { trigger: event.currentTarget, triggerId })
      },
    }
  }, [snapshot.activeTriggerId, snapshot.open, store])

  return useMemo(() => ({
    open: snapshot.open,
    payload: snapshot.payload,
    activeTriggerId: snapshot.activeTriggerId,
    anchorRef: store.anchorRef,
    anchorPoint: snapshot.anchorPoint,
    revision: snapshot.revision,
    store,
    openWith: store.openWith,
    toggleWith: store.toggleWith,
    close: store.close,
    getTriggerProps,
  }), [getTriggerProps, snapshot.activeTriggerId, snapshot.anchorPoint, snapshot.open, snapshot.payload, snapshot.revision, store])
}

/** Layout is measured on the untransformed outer layer; motion belongs to its child. */
export function useFloatingLayerPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  layerRef: RefObject<HTMLElement | null>,
  { placement = 'bottom-end', gap = 8, margin = 12, fallbackWidth = 280, fallbackHeight = 120,
    matchAnchorWidth = false, hideWhenAnchorOutOfView = true, anchorPoint, anchorKey, onAnchorOutOfView }: FloatingLayerOptions = {},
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
  }, [open, placement, x, y, anchorKey])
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

  useLayoutEffect(() => { if (open) updatePosition() }, [open, anchorKey, updatePosition])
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

const menuItems = (node: HTMLElement) => Array.from(node.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'))
  .filter((item) => !item.matches(':disabled,[aria-disabled="true"],[hidden]') && !item.closest('[hidden],[inert]'))

export function useMenuKeyboardNavigation({ onClose }: { onClose?: (event?: OverlayCloseEvent) => void } = {}) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  return useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (isComposingEvent(event) || event.defaultPrevented) return
    if (event.key === 'Tab') {
      closeRef.current?.(createOverlayCloseEvent('focus-out', 'keyboard', event))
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
  open?: boolean
  onClose?: () => void
  onBeforeClose?: (event: OverlayCloseEvent) => void
  /** Optional detached multi-trigger handle controlling open/anchor/payload for this single popover. */
  handle?: OverlayHandle<any>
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

export function FloatingPopover({ open: explicitOpen, onClose, onBeforeClose, handle, anchorRef: explicitAnchorRef, anchorPoint: explicitAnchorPoint, placement = 'bottom-end', width = 320, matchAnchorWidth = false,
  role = 'dialog', label, initialFocus = false, returnFocusRef, exclusiveGroup, contentRef, mobileSheet = false,
  children, className = '', style, onKeyDown, ...props }: FloatingPopoverProps) {
  const id = useId()
  const parent = useContext(ParentLayer)
  const ancestorActive = useContext(InteractionScope)
  const [ancestorDismissed, setAncestorDismissed] = useState(false)
  const requestedOpen = explicitOpen ?? handle?.open ?? false
  const anchorRef = explicitAnchorRef ?? handle?.anchorRef
  const anchorPoint = explicitAnchorPoint ?? handle?.anchorPoint
  const anchorKey = handle ? `${handle.activeTriggerId ?? ''}:${handle.revision}` : undefined
  const open = requestedOpen && ancestorActive && !ancestorDismissed
  const emptyAnchor = useRef<HTMLElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const sheetBackdropRef = useRef<HTMLDivElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const initialFocusDone = useRef<string | null>(null)
  const closeRef = useRef(onClose)
  const beforeCloseRef = useRef(onBeforeClose)
  const handleRef = useRef(handle)
  const previousChildren = useRef(children)

  const dispatchClose = useCallback((closeEvent: OverlayCloseEvent): boolean => {
    beforeCloseRef.current?.(closeEvent)
    if (closeEvent.canceled) return false
    if (closeRef.current) {
      closeRef.current()
    } else {
      handleRef.current?.close(closeEvent)
    }
    return true
  }, [])

  const requestClose = useCallback((reason: OverlayCloseReason, source: OverlayCloseSource, nativeEvent?: Event | { nativeEvent?: Event }): boolean => (
    dispatchClose(createOverlayCloseEvent(reason, source, nativeEvent))
  ), [dispatchClose])

  const { present, state } = useFloatingPresence(open)
  const { dragging: sheetDragging, settling: sheetSettling, handlePointerDown: handleSheetPointerDown } = useBottomSheetDrag({
    open,
    enabled: mobileSheet,
    onClose: () => { requestClose('drag-dismiss', 'gesture') },
    sheetRef: innerRef,
    backdropRef: sheetBackdropRef,
  })
  const position = useFloatingLayerPosition(open, anchorRef ?? emptyAnchor, rootRef, {
    placement, fallbackWidth: width === 'auto' ? 220 : width, anchorPoint, anchorKey, matchAnchorWidth,
    onAnchorOutOfView: () => {
      if (rootRef.current?.contains(document.activeElement)) return
      requestClose('anchor-out-of-view', 'system')
    },
  })
  useLayoutEffect(() => {
    closeRef.current = onClose
    beforeCloseRef.current = onBeforeClose
    handleRef.current = handle
    if (open) previousChildren.current = children
  })
  useLayoutEffect(() => {
    if (!requestedOpen) { setAncestorDismissed(false); return }
    if (!ancestorActive) { setAncestorDismissed(true); requestClose('ancestor-closed', 'system') }
  }, [requestedOpen, ancestorActive, requestClose])

  useLayoutEffect(() => {
    if (!open || !rootRef.current) return
    openerRef.current = returnFocusRef?.current ?? anchorRef?.current
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    if (exclusiveGroup) for (const [otherId, entry] of layers) {
      if (otherId !== parent && entry.kind === 'popover' && entry.parent === parent && entry.group === exclusiveGroup) {
        entry.close(createOverlayCloseEvent('exclusive-group', 'system'))
      }
    }
    const unregister = registerOverlayLayer({
      id,
      kind: 'popover',
      parent,
      node: rootRef.current,
      close: (closeEvent) => dispatchClose(closeEvent ?? createOverlayCloseEvent('programmatic', 'system')),
      group: exclusiveGroup,
    })
    return () => {
      const node = rootRef.current
      const focusWasInside = node?.contains(document.activeElement)
      unregister()
      const opener = returnFocusRef ? returnFocusRef.current : openerRef.current
      if (focusWasInside && opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [open, id, parent, exclusiveGroup, role, returnFocusRef, anchorRef, dispatchClose])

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
      if (anchorRef?.current?.contains(target) || handleRef.current?.store.isRegisteredTrigger(target) || containsLayer(id, target)) return
      requestClose('outside-press', 'pointer', event)
    }
    const onEscape = (event: KeyboardEvent) => {
      if (isComposingEvent(event) || event.key !== 'Escape' || getTopOverlayLayerId() !== id) return
      // A stale business popover must never intercept the session hard gate.
      if (document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])')) return
      const focusWasInside = document.activeElement instanceof Node && containsLayer(id, document.activeElement)
      event.preventDefault()
      event.stopImmediatePropagation()
      const closed = requestClose('escape-key', 'keyboard', event)
      if (!closed) return
      const opener = returnFocusRef ? returnFocusRef.current : openerRef.current
      if (role !== 'tooltip' && (focusWasInside || document.activeElement === document.body)) opener?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onEscape, true)
    }
  }, [open, anchorRef, returnFocusRef, id, role, requestClose])

  const handleMenuKeyDown = useMenuKeyboardNavigation({
    onClose: (closeEvent) => { dispatchClose(closeEvent ?? createOverlayCloseEvent('focus-out', 'keyboard')) },
  })
  if (!present || typeof document === 'undefined') return null
  return createPortal(
    <ParentLayer.Provider value={id}>
      <FloatingInteractionScope active={open}>
      {mobileSheet ? (
        <div
          aria-hidden="true"
          className="trada-floating-sheet-backdrop"
          data-sheet-dragging={sheetDragging ? 'true' : undefined}
          data-sheet-settling={sheetSettling ? 'true' : undefined}
          data-state={state}
          ref={sheetBackdropRef}
          onClick={(event) => { requestClose('backdrop-press', 'pointer', event) }}
        />
      ) : null}
      <div ref={rootRef} className="trada-floating-layer" data-trada-floating-root={id} data-placement={position.placement}
        data-mobile-sheet={mobileSheet ? 'true' : undefined}
        data-sheet-dragging={sheetDragging ? 'true' : undefined}
        data-sheet-settling={sheetSettling ? 'true' : undefined}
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
          data-sheet-dragging={sheetDragging ? 'true' : undefined}
          data-sheet-settling={sheetSettling ? 'true' : undefined}
          role={role} aria-label={label} tabIndex={role === 'tooltip' ? undefined : -1} style={style}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            if (role === 'menu') handleMenuKeyDown(event)
          }}>
          {mobileSheet ? (
            <div className="trada-floating-sheet-header" onPointerDown={handleSheetPointerDown}>
              <div aria-hidden="true" className="trada-sheet-handle-zone">
                <span aria-hidden="true" className="trada-sheet-handle" />
              </div>
              <div className="trada-floating-sheet-header__row">
                <strong className="trada-floating-sheet-header__title">{label}</strong>
                <button
                  aria-label={`关闭${label}`}
                  className="icon-button icon-button--light trada-floating-sheet-header__close"
                  type="button"
                  onClick={(event) => { requestClose('close-button', 'pointer', event) }}
                >
                  <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="16">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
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
