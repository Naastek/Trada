import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { HTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react'
import { ChevronDown, ChevronRight, Info, X } from 'lucide-react'
import { Button, type ButtonVariant } from './controls'
import { MotionSurface } from './motion'
import { FloatingInteractionScope, FloatingPopover, useFloatingPresence } from './floating'
import { ScrollArea } from './scrollArea'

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
}: {
  title: string
  titleHint?: string
  hint?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <PanelTitle title={title} titleHint={titleHint} />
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
  actions,
}: {
  title: string
  titleHint?: string
  hint?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  actions?: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="panel collapsible-panel">
      <div className="panel-heading">
        <div className="panel-title-row">
          <button aria-expanded={open} className="collapse-title" type="button" onClick={() => setOpen((value) => !value)}>
            {open ? <ChevronDown aria-hidden="true" size={16} /> : <ChevronRight aria-hidden="true" size={16} />}
            <span>{title}</span>
          </button>
          <PanelTitleHelp title={title} titleHint={titleHint} />
        </div>
        <div className="panel-tools">
          {hint ? <span className="muted">{hint}</span> : null}
          {actions}
        </div>
      </div>
      {open ? children : null}
    </section>
  )
}

function PanelTitle({ title, titleHint }: { title: string; titleHint?: string }) {
  return (
    <div className="panel-title-row">
      <h2>{title}</h2>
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

function modalFocusableElements(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0 && !element.hidden && element.getAttribute('aria-hidden') !== 'true',
  )
}

export function useDialogFocusLifecycle<T extends HTMLElement>({
  open,
  onClose,
  closeOnEscape = true,
  initialFocusRef,
}: {
  open: boolean
  onClose: () => void
  closeOnEscape?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
}) {
  const containerRef = useRef<T>(null)
  const openerRef = useRef<HTMLElement | null>(null)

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

  const handleDialogKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (closeOnEscape) {
        onClose()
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
  }, [closeOnEscape, onClose])

  return { containerRef, handleDialogKeyDown }
}

export interface ModalProps {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  className?: string
  hideCloseButton?: boolean
  closeOnEscape?: boolean
  closeOnBackdrop?: boolean
  titleIcon?: ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  backdropClassName?: string
  backdropProps?: Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className' | 'role'> & {
    [attribute: `data-${string}`]: string | number | boolean | undefined
  }
}

export function Modal({
  title,
  open,
  onClose,
  children,
  className,
  hideCloseButton = false,
  closeOnEscape = !hideCloseButton,
  closeOnBackdrop = !hideCloseButton,
  titleIcon,
  initialFocusRef,
  backdropClassName,
  backdropProps,
}: ModalProps) {
  const { containerRef: backdropRef, handleDialogKeyDown } = useDialogFocusLifecycle<HTMLDivElement>({
    open,
    onClose,
    closeOnEscape,
    initialFocusRef,
  })

  const { present, state } = useFloatingPresence(open)
  const [lastVisual, setLastVisual] = useState({ title, titleIcon, children, className, backdropClassName })
  useLayoutEffect(() => {
    if (open) setLastVisual({ title, titleIcon, children, className, backdropClassName })
  }, [open, title, titleIcon, children, className, backdropClassName])
  const visual = open ? { title, titleIcon, children, className, backdropClassName } : lastVisual
  if (!present) return null
  return (
    <FloatingInteractionScope active={open}>
    <div
      {...backdropProps}
      data-state={state}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      className={classNames(['modal-backdrop', visual.backdropClassName])}
      ref={backdropRef}
      role="presentation"
      onClick={(event) => {
        backdropProps?.onClick?.(event)
        if (!event.defaultPrevented && closeOnBackdrop && event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <MotionSurface
        as="section"
        className={classNames(['modal-panel', visual.className])}
        role="dialog"
        aria-modal="true"
        aria-label={visual.title}
        onKeyDown={handleDialogKeyDown}
        tabIndex={-1}
        variant="dialog"
      >
        <ScrollArea className="modal-panel__scroll" viewportClassName="modal-panel__viewport">
        <div className="modal-heading">
          <div className="modal-heading__title">
            {visual.titleIcon}
            <h2>{visual.title}</h2>
          </div>
          {hideCloseButton ? null : (
            <button className="icon-button icon-button--light" type="button" onClick={onClose} title="关闭" aria-label="关闭弹窗">
              <X aria-hidden="true" size={16} />
            </button>
          )}
        </div>
        {visual.children}
        </ScrollArea>
      </MotionSurface>
    </div>
    </FloatingInteractionScope>
  )
}

export interface ConfirmDialogOptions {
  title: string
  message: ReactNode
  impact?: string[]
  requiredText?: string
  confirmLabel?: string
  cancelLabel?: string
  confirmVariant?: ButtonVariant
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
        <Button
          data-modal-initial-focus={requiredText ? undefined : 'true'}
          disabled={!canConfirm}
          variant={confirmVariant}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button onClick={onCancel}>{cancelLabel}</Button>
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
