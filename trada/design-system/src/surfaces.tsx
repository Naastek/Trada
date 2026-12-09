import { Children, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, HTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Info, X } from 'lucide-react'
import { Button, HoldConfirmButton, type ButtonVariant } from './controls'
import { isComposingEvent } from './ime'
import { MotionSurface } from './motion'
import {
  createOverlayCloseEvent,
  FloatingInteractionScope,
  FloatingPopover,
  getTopOverlayLayerId,
  OverlayLayerScope,
  registerOverlayLayer,
  useBottomSheetDrag,
  useFloatingPresence,
  useParentOverlayId,
  type OverlayCloseEvent,
  type OverlayCloseReason,
  type OverlayCloseSource,
} from './floating'
import { ScrollArea } from './scrollArea'

const NestedDialogDepthContext = createContext(0)

function classNames(values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ')
}

export function Page({
  eyebrow,
  title,
  description,
  showTitle = false,
  action,
  className,
  children,
}: PageProps) {
  const headerClassName = classNames([
    'workspace-header',
    showTitle ? 'workspace-header--titlebar' : 'workspace-header--actionbar',
    showTitle ? 'stoka-page__titlebar' : 'stoka-page__actionbar',
  ])

  // Page descriptions are visible-title content: pass `showTitle` when a drill-in
  // page needs both title and description. Guard tests enforce this policy.
  const titleContent = showTitle ? (
    <div className="workspace-header__copy">
      {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
      <h1>{title}</h1>
      {showTitle && description ? <p className="workspace-header__description">{description}</p> : null}
    </div>
  ) : (
    <h1 className="sr-only">{title}</h1>
  )

  const header = showTitle || action ? (
    <header className={headerClassName}>
      {titleContent}
      {action ? <div className="page-actions workspace-header__actions">{action}</div> : null}
    </header>
  ) : (
    titleContent
  )

  return (
    <section className={classNames(['workspace', 'stoka-page', className])}>
      {header}
      <div className="workspace-content">{children}</div>
    </section>
  )
}

export interface PageProps {
  eyebrow?: ReactNode
  title: string
  description?: ReactNode
  showTitle?: boolean
  action?: ReactNode
  className?: string
  children: ReactNode
}

export interface SectionProps {
  title: string
  description?: ReactNode
  action?: ReactNode
  id?: string
  className?: string
  children: ReactNode
}

export function Section({
  title,
  description,
  action,
  id,
  className,
  children,
}: SectionProps) {
  return (
    <section className={classNames(['trada-section', className])} id={id}>
      <div className="trada-section__header">
        <div className="trada-section__heading">
          <h2 className="trada-section__title">{title}</h2>
          {description ? <p className="trada-section__description">{description}</p> : null}
        </div>
        {action ? <div className="trada-section__actions">{action}</div> : null}
      </div>
      <div className="trada-section__body stack">{children}</div>
    </section>
  )
}

export function Panel({
  title,
  titleHint,
  hint,
  actions,
  children,
  id,
  className,
  tone = 'default',
  ref,
}: {
  title: string
  titleHint?: string
  hint?: ReactNode
  actions?: ReactNode
  children: ReactNode
  id?: string
  /** 只用于业务布局（网格、间距、容器查询），不改写面板视觉。 */
  className?: string
  /** `attention`：本面板存在待处理的必填/异常项。 */
  tone?: 'default' | 'attention'
  ref?: Ref<HTMLElement>
}) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className={classNames(['panel', tone === 'attention' && 'panel--attention', className])} id={id} ref={ref}>
      <div className="panel-heading">
        <PanelTitle id={titleId} title={title} titleHint={titleHint} />
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {children}
    </section>
  )
}

export function CollapsiblePanel({
  title,
  titleHint,
  hint,
  children,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  actions,
}: {
  title: string
  titleHint?: string
  hint?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  actions?: ReactNode
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const contentId = useId()
  const open = controlledOpen ?? uncontrolledOpen
  const toggleOpen = () => {
    const next = !open
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  return (
    <section className="panel collapsible-panel" data-open={open ? 'true' : 'false'}>
      <div className="panel-heading collapsible-panel__heading">
        <div className="panel-title-row">
          <button
            aria-controls={contentId}
            aria-expanded={open}
            className="collapse-title"
            type="button"
            onClick={toggleOpen}
          >
            <ChevronDown aria-hidden="true" className="collapse-title__chevron" size={16} />
            <span>{title}</span>
          </button>
          <PanelTitleHelp title={title} titleHint={titleHint} />
        </div>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      <div
        aria-hidden={!open || undefined}
        className="collapsible-panel__grid"
        data-open={open ? 'true' : 'false'}
        id={contentId}
        inert={!open || undefined}
      >
        <div className="collapsible-panel__inner">
          <div className="collapsible-panel__body">{children}</div>
        </div>
      </div>
    </section>
  )
}

function PanelTitle({ id, title, titleHint }: { id?: string; title: string; titleHint?: string }) {
  return (
    <div className="panel-title-row">
      <h2 id={id}>{title}</h2>
      <PanelTitleHelp title={title} titleHint={titleHint} />
    </div>
  )
}

function PanelTitleHelp({ titleHint, title }: { titleHint?: string; title: string }) {
  if (!titleHint) return null
  return <HelpTip content={titleHint} label={`${title}说明`} />
}

/** Short, noninteractive explanations share the same anchored layer as other disclosures. */
export function HelpTip({ content, label, triggerText }: { content: ReactNode; label: string; triggerText?: string }) {
  const text = triggerText?.trim()
  const tooltipId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const triggerFocusedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = null
  }, [])
  const close = useCallback(() => { clearCloseTimer(); setOpen(false) }, [clearCloseTimer])
  const schedulePointerLeaveClose = useCallback(() => {
    if (triggerFocusedRef.current) return
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(close, 100)
  }, [clearCloseTimer, close])
  useEffect(() => () => clearCloseTimer(), [clearCloseTimer])
  return (
    <span className="panel-title-help-wrap" onPointerEnter={() => { clearCloseTimer(); setOpen(true) }} onPointerLeave={schedulePointerLeaveClose}>
      <button aria-controls={open ? tooltipId : undefined} aria-describedby={open ? tooltipId : undefined}
        aria-expanded={open} aria-label={label} className={text ? 'panel-title-help panel-title-help--text' : 'panel-title-help'} ref={triggerRef} type="button"
        onBlur={() => { triggerFocusedRef.current = false; close() }}
        onClick={() => setOpen(true)}
        onFocus={() => { triggerFocusedRef.current = true; clearCloseTimer(); setOpen(true) }}>
        {text || <Info aria-hidden="true" size={14} />}
      </button>
      <FloatingPopover open={open} onClose={close} anchorRef={triggerRef} role="tooltip" label={label} id={tooltipId}
        placement="bottom" width={280} onPointerEnter={clearCloseTimer} onPointerLeave={schedulePointerLeaveClose}>
        {content}
      </FloatingPopover>
    </span>
  )
}

const MODAL_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function isElementVisibleInDialog(element: HTMLElement, dialog: HTMLElement) {
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  for (let current: HTMLElement | null = element; current && current !== dialog; current = current.parentElement) {
    if (current.style.display === 'none' || current.style.visibility === 'hidden') return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
  }
  if (dialog.getClientRects().length > 0 && element.getClientRects().length === 0) return false
  return true
}

function modalFocusableElements(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0 && isElementVisibleInDialog(element, dialog),
  )
}

export function useDialogFocusLifecycle<T extends HTMLElement>({
  open,
  onClose,
  onBeforeClose,
  closeOnEscape = true,
  initialFocusRef,
  kind = 'modal',
}: {
  open: boolean
  onClose: () => void
  onBeforeClose?: (event: OverlayCloseEvent) => void
  closeOnEscape?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  kind?: 'modal' | 'drawer'
}) {
  const overlayId = useId()
  const parentOverlayId = useParentOverlayId()
  const containerRef = useRef<T>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const onBeforeCloseRef = useRef(onBeforeClose)
  onCloseRef.current = onClose
  onBeforeCloseRef.current = onBeforeClose

  const dispatchClose = useCallback((closeEvent: OverlayCloseEvent): boolean => {
    onBeforeCloseRef.current?.(closeEvent)
    if (closeEvent.canceled) return false
    onCloseRef.current()
    return true
  }, [])

  const requestClose = useCallback((
    reason: OverlayCloseReason,
    source: OverlayCloseSource,
    nativeEvent?: Event | { nativeEvent?: Event },
  ): boolean => dispatchClose(createOverlayCloseEvent(reason, source, nativeEvent)), [dispatchClose])

  useLayoutEffect(() => {
    if (!open || !containerRef.current) return undefined
    return registerOverlayLayer({
      id: overlayId,
      kind,
      parent: parentOverlayId,
      node: containerRef.current,
      close: (closeEvent) => dispatchClose(closeEvent ?? createOverlayCloseEvent('programmatic', 'system')),
    })
  }, [dispatchClose, kind, open, overlayId, parentOverlayId])

  useEffect(() => {
    if (!open) return undefined

    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const container = containerRef.current
    const dialog = container?.matches('[role="dialog"]')
      ? container
      : container?.querySelector<HTMLElement>('[role="dialog"]')
    const requestedInitialFocus = initialFocusRef?.current
      ?? dialog?.querySelector<HTMLElement>('[data-modal-initial-focus="true"]:not([disabled])')
    const firstFocusable = dialog ? modalFocusableElements(dialog)[0] : null

    ;(requestedInitialFocus ?? firstFocusable ?? dialog)?.focus()

    return () => {
      const opener = openerRef.current
      openerRef.current = null
      if (opener?.isConnected) {
        opener.focus()
      }
    }
  }, [initialFocusRef, open])

  useEffect(() => {
    if (!open) return undefined
    const onDocumentEscape = (event: KeyboardEvent) => {
      if (isComposingEvent(event) || event.key !== 'Escape') return
      if (getTopOverlayLayerId() !== overlayId) return
      const container = containerRef.current
      const isSessionGate = Boolean(container?.classList.contains('session-expired-backdrop'))
      if (!isSessionGate && document.querySelector('.session-expired-backdrop:not([aria-hidden="true"])')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (closeOnEscape) {
        requestClose('escape-key', 'keyboard', event)
      }
    }
    document.addEventListener('keydown', onDocumentEscape, true)
    return () => {
      document.removeEventListener('keydown', onDocumentEscape, true)
    }
  }, [closeOnEscape, open, overlayId, requestClose])

  const handleDialogKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (isComposingEvent(event)) return
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return
      if (getTopOverlayLayerId() !== overlayId) return
      event.preventDefault()
      event.stopPropagation()
      if (closeOnEscape) {
        requestClose('escape-key', 'keyboard', event)
      }
      return
    }

    if (event.key !== 'Tab') return

    event.stopPropagation()

    const dialog = event.currentTarget
    const focusable = modalFocusableElements(dialog)
    if (focusable.length === 0) {
      event.preventDefault()
      dialog.focus()
      return
    }

    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    const activeIndex = focusable.indexOf(active as HTMLElement)

    if (focusable.length === 1 || activeIndex === -1) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
      return
    }

    if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }, [closeOnEscape, overlayId, requestClose])

  return { containerRef, handleDialogKeyDown, overlayId, requestClose }
}

export interface ModalProps {
  title: string
  open: boolean
  onClose: () => void
  onBeforeClose?: (event: OverlayCloseEvent) => void
  children: ReactNode
  footer?: ReactNode
  className?: string
  hideCloseButton?: boolean
  closeOnEscape?: boolean
  closeOnBackdrop?: boolean
  titleIcon?: ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  backdropClassName?: string
  /** On narrow mobile screens (<= 767px), keep centered 'dialog' or adapt into a bottom 'sheet'. */
  mobilePresentation?: 'dialog' | 'sheet'
  backdropProps?: Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className' | 'role'> & {
    [attribute: `data-${string}`]: string | number | boolean | undefined
  }
}

function splitModalChildren(children: ReactNode, explicitFooter?: ReactNode) {
  if (explicitFooter !== undefined) {
    return { bodyChildren: children, footerContent: explicitFooter }
  }
  const body: ReactNode[] = []
  const footer: ReactNode[] = []
  Children.forEach(children, (child) => {
    if (isValidElement(child) && child.type === ModalActions) {
      footer.push(child)
    } else {
      body.push(child)
    }
  })
  return {
    bodyChildren: footer.length > 0 ? body : children,
    footerContent: footer.length > 0 ? footer : null,
  }
}

export function Modal({
  title,
  open,
  onClose,
  onBeforeClose,
  children,
  footer,
  className,
  hideCloseButton = false,
  closeOnEscape = !hideCloseButton,
  closeOnBackdrop = !hideCloseButton,
  titleIcon,
  initialFocusRef,
  backdropClassName,
  mobilePresentation = 'dialog',
  backdropProps,
}: ModalProps) {
  const overlayDepth = useContext(NestedDialogDepthContext)
  const { containerRef: backdropRef, handleDialogKeyDown, overlayId, requestClose } = useDialogFocusLifecycle<HTMLDivElement>({
    open,
    onClose,
    onBeforeClose,
    closeOnEscape,
    initialFocusRef,
    kind: 'modal',
  })

  const { present, state } = useFloatingPresence(open)
  const [lastVisual, setLastVisual] = useState({ title, titleIcon, children, footer, className, backdropClassName, mobilePresentation })
  const panelRef = useRef<HTMLElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const pointerDownOnBackdropRef = useRef<boolean | null>(null)
  const [scrollEdge, setScrollEdge] = useState({ top: false, bottom: false })
  const { dragging: sheetDragging, settling: sheetSettling, handlePointerDown: handleSheetPointerDown } = useBottomSheetDrag({
    open,
    enabled: mobilePresentation === 'sheet' && closeOnBackdrop,
    onClose: () => { requestClose('drag-dismiss', 'gesture') },
    sheetRef: panelRef,
    backdropRef,
  })
  useLayoutEffect(() => {
    if (open) setLastVisual({ title, titleIcon, children, footer, className, backdropClassName, mobilePresentation })
  }, [open, title, titleIcon, children, footer, className, backdropClassName, mobilePresentation])

  const updateScrollEdge = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const top = viewport.scrollTop > 1
    const bottom = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1
    setScrollEdge((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
  }, [])

  useEffect(() => {
    if (!open) return
    const viewport = viewportRef.current
    if (!viewport) return
    updateScrollEdge()
    viewport.addEventListener('scroll', updateScrollEdge, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollEdge)
    observer?.observe(viewport)
    return () => {
      viewport.removeEventListener('scroll', updateScrollEdge)
      observer?.disconnect()
    }
  }, [open, updateScrollEdge, children])

  const visual = open ? { title, titleIcon, children, footer, className, backdropClassName, mobilePresentation } : lastVisual
  const { bodyChildren, footerContent } = splitModalChildren(visual.children, visual.footer)
  if (!present || typeof document === 'undefined') return null
  const isSessionGate = Boolean(visual.backdropClassName?.includes('session-expired-backdrop'))
  const nestedZStyle: CSSProperties | undefined = overlayDepth > 0 && !isSessionGate
    ? { zIndex: `calc(var(--trada-z-modal) + ${overlayDepth})` }
    : undefined
  const mergedBackdropStyle: CSSProperties | undefined = nestedZStyle || backdropProps?.style
    ? { ...nestedZStyle, ...backdropProps?.style }
    : undefined
  return createPortal(
    <NestedDialogDepthContext.Provider value={overlayDepth + 1}>
    <OverlayLayerScope id={overlayId}>
    <FloatingInteractionScope active={open}>
    <div
      {...backdropProps}
      style={mergedBackdropStyle}
      data-mobile-presentation={visual.mobilePresentation}
      data-sheet-dragging={sheetDragging ? 'true' : undefined}
      data-sheet-settling={sheetSettling ? 'true' : undefined}
      data-state={state}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      className={classNames(['modal-backdrop', visual.mobilePresentation === 'sheet' && 'modal-backdrop--mobile-sheet', visual.backdropClassName])}
      ref={backdropRef}
      role="presentation"
      onPointerDown={(event) => {
        backdropProps?.onPointerDown?.(event)
        pointerDownOnBackdropRef.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        const startedOnBackdrop = pointerDownOnBackdropRef.current
        pointerDownOnBackdropRef.current = null
        backdropProps?.onClick?.(event)
        if (!event.defaultPrevented && closeOnBackdrop && event.target === event.currentTarget && startedOnBackdrop !== false) {
          requestClose('backdrop-press', 'pointer', event)
        }
      }}
    >
      <MotionSurface
        as="section"
        className={classNames(['modal-panel', visual.mobilePresentation === 'sheet' && 'modal-panel--mobile-sheet', visual.className])}
        data-mobile-presentation={visual.mobilePresentation}
        data-sheet-dragging={sheetDragging ? 'true' : undefined}
        data-sheet-settling={sheetSettling ? 'true' : undefined}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={visual.title}
        onKeyDown={handleDialogKeyDown}
        tabIndex={-1}
        variant="dialog"
      >
        {visual.mobilePresentation === 'sheet' ? (
          <div aria-hidden="true" className="trada-sheet-handle-zone" onPointerDown={handleSheetPointerDown}>
            <span aria-hidden="true" className="trada-sheet-handle modal-sheet-handle" />
          </div>
        ) : null}
        <div className="modal-heading" onPointerDown={visual.mobilePresentation === 'sheet' ? handleSheetPointerDown : undefined}>
          <div className="modal-heading__title">
            {visual.titleIcon}
            <h2>{visual.title}</h2>
          </div>
          {hideCloseButton ? null : (
            <button className="icon-button icon-button--light" type="button" onClick={(event) => { requestClose('close-button', 'pointer', event) }} title="关闭" aria-label="关闭弹窗">
              <X aria-hidden="true" size={16} />
            </button>
          )}
        </div>
        <ScrollArea
          ref={viewportRef}
          className="modal-panel__scroll"
          viewportClassName="modal-panel__viewport"
          data-scroll-top={scrollEdge.top ? 'true' : undefined}
          data-scroll-bottom={scrollEdge.bottom ? 'true' : undefined}
        >
          {bodyChildren}
        </ScrollArea>
        {footerContent ? <div className="modal-footer">{footerContent}</div> : null}
      </MotionSurface>
    </div>
    </FloatingInteractionScope>
    </OverlayLayerScope>
    </NestedDialogDepthContext.Provider>,
    document.body,
  )
}

export interface DrawerProps {
  title: string
  open: boolean
  onClose: () => void
  onBeforeClose?: (event: OverlayCloseEvent) => void
  children: ReactNode
  footer?: ReactNode
  side?: 'right' | 'left' | 'bottom'
  /** On narrow mobile screens (<= 767px), adapt side drawers into a bottom sheet by default. */
  mobilePlacement?: 'bottom' | 'side'
  width?: number | string
  maxHeight?: number | string
  className?: string
  hideCloseButton?: boolean
  closeOnEscape?: boolean
  closeOnBackdrop?: boolean
  titleIcon?: ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  backdropClassName?: string
}

export function Drawer({
  title,
  open,
  onClose,
  onBeforeClose,
  children,
  footer,
  side = 'right',
  mobilePlacement = 'bottom',
  width,
  maxHeight,
  className,
  hideCloseButton = false,
  closeOnEscape = !hideCloseButton,
  closeOnBackdrop = !hideCloseButton,
  titleIcon,
  initialFocusRef,
  backdropClassName,
}: DrawerProps) {
  const overlayDepth = useContext(NestedDialogDepthContext)
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const drawerPanelRef = useRef<HTMLElement | null>(null)
  const pointerDownOnBackdropRef = useRef<boolean | null>(null)
  const { containerRef: backdropRef, handleDialogKeyDown, overlayId, requestClose } = useDialogFocusLifecycle<HTMLDivElement>({
    open,
    onClose,
    onBeforeClose,
    closeOnEscape,
    initialFocusRef: initialFocusRef ?? headingRef,
    kind: 'drawer',
  })
  const { present, state } = useFloatingPresence(open)
  const [lastVisual, setLastVisual] = useState({ title, titleIcon, children, footer, className, backdropClassName, side, mobilePlacement, width, maxHeight })
  useLayoutEffect(() => {
    if (open) setLastVisual({ title, titleIcon, children, footer, className, backdropClassName, side, mobilePlacement, width, maxHeight })
  }, [open, title, titleIcon, children, footer, className, backdropClassName, side, mobilePlacement, width, maxHeight])
  const visual = open ? { title, titleIcon, children, footer, className, backdropClassName, side, mobilePlacement, width, maxHeight } : lastVisual
  const canDragBottom = closeOnBackdrop && (visual.side === 'bottom' || visual.mobilePlacement === 'bottom')
  const { dragging: sheetDragging, settling: sheetSettling, handlePointerDown: handleSheetPointerDown } = useBottomSheetDrag({
    open,
    enabled: canDragBottom,
    alwaysBottom: visual.side === 'bottom',
    onClose: () => { requestClose('drag-dismiss', 'gesture') },
    sheetRef: drawerPanelRef,
    backdropRef,
  })

  if (!present || typeof document === 'undefined') return null
  const panelStyle: CSSProperties | undefined = (visual.width !== undefined || visual.maxHeight !== undefined)
    ? {
        ...(visual.width !== undefined ? { '--drawer-width': typeof visual.width === 'number' ? `${visual.width}px` : visual.width } : {}),
        ...(visual.maxHeight !== undefined ? { '--drawer-max-height': typeof visual.maxHeight === 'number' ? `${visual.maxHeight}px` : visual.maxHeight } : {}),
      } as CSSProperties
    : undefined

  return createPortal(
    <NestedDialogDepthContext.Provider value={overlayDepth + 1}>
    <OverlayLayerScope id={overlayId}>
    <FloatingInteractionScope active={open}>
      <div
        aria-hidden={!open || undefined}
        className={classNames([
          'drawer-backdrop',
          visual.side === 'left' && 'drawer-backdrop--left',
          visual.side === 'bottom' && 'drawer-backdrop--bottom',
          visual.backdropClassName,
        ])}
        data-mobile-placement={visual.side === 'bottom' ? 'bottom' : visual.mobilePlacement}
        data-sheet-dragging={sheetDragging ? 'true' : undefined}
        data-sheet-settling={sheetSettling ? 'true' : undefined}
        data-side={visual.side}
        data-state={state}
        inert={!open || undefined}
        ref={backdropRef}
        role="presentation"
        onPointerDown={(event) => {
          pointerDownOnBackdropRef.current = event.target === event.currentTarget
        }}
        onClick={(event) => {
          const startedOnBackdrop = pointerDownOnBackdropRef.current
          pointerDownOnBackdropRef.current = null
          if (closeOnBackdrop && event.target === event.currentTarget && startedOnBackdrop !== false) {
            requestClose('backdrop-press', 'pointer', event)
          }
        }}
      >
        <section
          aria-label={visual.title}
          aria-modal="true"
          className={classNames(['drawer-panel', `drawer-panel--${visual.side}`, visual.className])}
          data-sheet-dragging={sheetDragging ? 'true' : undefined}
          data-sheet-settling={sheetSettling ? 'true' : undefined}
          ref={drawerPanelRef}
          role="dialog"
          style={panelStyle}
          tabIndex={-1}
          onKeyDown={handleDialogKeyDown}
        >
          <div aria-hidden="true" className="trada-sheet-handle-zone" onPointerDown={handleSheetPointerDown}>
            <span aria-hidden="true" className="trada-sheet-handle drawer-sheet-handle" />
          </div>
          <div className="drawer-heading" onPointerDown={handleSheetPointerDown}>
            <div className="drawer-heading__title">
              {visual.titleIcon}
              <h2 ref={headingRef} tabIndex={-1}>{visual.title}</h2>
            </div>
            {hideCloseButton ? null : (
              <button className="icon-button icon-button--light" type="button" onClick={(event) => { requestClose('close-button', 'pointer', event) }} title="关闭" aria-label="关闭抽屉">
                <X aria-hidden="true" size={16} />
              </button>
            )}
          </div>
          <ScrollArea className="drawer-body__scroll" viewportClassName="drawer-body__viewport">
            {visual.children}
          </ScrollArea>
          {visual.footer ? <div className="drawer-footer">{visual.footer}</div> : null}
        </section>
      </div>
    </FloatingInteractionScope>
    </OverlayLayerScope>
    </NestedDialogDepthContext.Provider>,
    document.body,
  )
}

export type ConfirmDialogMode = 'click' | 'hold'

export interface ConfirmDialogOptions {
  title: string
  message: ReactNode
  impact?: string[]
  requiredText?: string
  confirmLabel?: string
  cancelLabel?: string
  confirmVariant?: ButtonVariant
  confirmMode?: ConfirmDialogMode
  holdDurationMs?: number
}

export function ConfirmDialog({
  open,
  title,
  message,
  impact,
  requiredText,
  confirmLabel = '确认',
  cancelLabel = '取消',
  confirmVariant = 'danger',
  confirmMode = 'click',
  holdDurationMs,
  onConfirm,
  onCancel,
}: ConfirmDialogOptions & {
  open: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const [confirmationText, setConfirmationText] = useState('')

  useEffect(() => {
    if (open) setConfirmationText('')
  }, [open])

  const canConfirm = !requiredText || confirmationText === requiredText

  return (
    <Modal className="confirm-dialog" open={open} title={title} onClose={onCancel}>
      <p className="confirm-dialog__message">{message}</p>
      {impact?.length ? (
        <ul className="confirm-dialog__impact">
          {impact.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
        </ul>
      ) : null}
      {requiredText ? (
        <label className="field confirm-dialog__field">
          <span>输入“{requiredText}”后确认</span>
          <input
            data-modal-initial-focus="true"
            value={confirmationText}
            onChange={(event) => setConfirmationText(event.currentTarget.value)}
          />
        </label>
      ) : null}
      <ModalActions align="end">
        <Button onClick={onCancel}>{cancelLabel}</Button>
        {confirmMode === 'hold' ? (
          <HoldConfirmButton
            data-modal-initial-focus={requiredText ? undefined : 'true'}
            disabled={!canConfirm}
            holdDurationMs={holdDurationMs}
            variant={confirmVariant}
            onConfirm={onConfirm}
          >
            {confirmLabel}
          </HoldConfirmButton>
        ) : (
          <Button
            data-modal-initial-focus={requiredText ? undefined : 'true'}
            disabled={!canConfirm}
            variant={confirmVariant}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        )}
      </ModalActions>
    </Modal>
  )
}

export function useConfirmDialog() {
  const [dialog, setDialog] = useState<{
    options: ConfirmDialogOptions
    requestId: number
  } | null>(null)
  const requestIdRef = useRef(0)
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null)

  const finish = useCallback((confirmed: boolean) => {
    resolverRef.current?.(confirmed)
    resolverRef.current = null
    setDialog(null)
  }, [])

  const confirm = useCallback((options: ConfirmDialogOptions) => {
    resolverRef.current?.(false)
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve
      requestIdRef.current += 1
      setDialog({ options, requestId: requestIdRef.current })
    })
  }, [])

  useEffect(() => () => {
    resolverRef.current?.(false)
    resolverRef.current = null
  }, [])

  const confirmDialog = dialog ? (
    <ConfirmDialog
      {...dialog.options}
      key={dialog.requestId}
      open
      onCancel={() => finish(false)}
      onConfirm={() => finish(true)}
    />
  ) : null

  return { confirm, confirmDialog }
}

export function ModalActions({
  align = 'start',
  children,
  className,
}: {
  align?: 'start' | 'center' | 'end'
  children: ReactNode
  className?: string
}) {
  return (
    <div className={classNames(['form-actions', 'modal-actions', `modal-actions--${align}`, className])}>
      {children}
    </div>
  )
}
