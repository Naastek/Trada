import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover } from './floating'

const feishuLogo = new URL('./assets/feishu-logo.ico', import.meta.url).href

/**
 * A compact, progressive-disclosure readout for a caller-owned data source.
 *
 * Long-lived adapters: Stoka data/Feishu reads and Folio source/projection
 * status. Callers supply all status wording, timestamps, icons and business
 * detail; this component only owns the compact trigger and popover behavior.
 */
export function SyncStatusReadout({
  icon,
  label,
  value,
  detail,
  tone = 'default',
  className = '',
  detailsSuspended = false,
}: {
  icon: ReactNode
  label: string
  value: string
  detail: ReactNode
  tone?: 'default' | 'danger'
  className?: string
  detailsSuspended?: boolean
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const id = useId()
  const cancelLeave = () => { if (timer.current) clearTimeout(timer.current) }
  const show = () => { if (detailsSuspended) return; cancelLeave(); setOpen(true) }
  const leave = () => {
    cancelLeave()
    timer.current = setTimeout(() => { if (document.activeElement !== anchor.current) setOpen(false) }, 120)
  }

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  useEffect(() => {
    if (!detailsSuspended) return
    if (timer.current) clearTimeout(timer.current)
    setOpen(false)
  }, [detailsSuspended])

  return <>
    <button
      ref={anchor}
      type="button"
      className={`trada-sync-status-readout ${className}`.trim()}
      aria-label={label}
      data-tone={tone === 'default' ? undefined : tone}
      aria-describedby={open ? id : undefined}
      aria-expanded={open}
      onPointerEnter={show}
      onPointerLeave={leave}
      onFocus={show}
      onBlur={() => setOpen(false)}
      onClick={show}
    >
      {icon}<span className="sr-only">{label}</span><span aria-hidden="true">{value}</span>
    </button>
    <FloatingPopover
      open={open}
      onClose={() => setOpen(false)}
      anchorRef={anchor}
      role="tooltip"
      label={label}
      id={id}
      placement="bottom-start"
      width={280}
      onPointerEnter={cancelLeave}
      onPointerLeave={leave}
    >
      {detail}
    </FloatingPopover>
  </>
}

/** The official colored Feishu mark shared by synchronization adapters. */
export function FeishuMark() {
  return <img src={feishuLogo} width={16} height={16} alt="" aria-hidden="true" draggable={false} />
}

/** Shared compact surface for multiple independent synchronization readouts. */
export function SyncStatusBar({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <div className={`trada-sync-status-bar ${className}`.trim()} role="group" aria-label={label}>{children}</div>
}
