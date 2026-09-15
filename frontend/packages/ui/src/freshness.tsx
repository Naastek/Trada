import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { RefreshCw, Server } from 'lucide-react'
import { FloatingPopover } from './floating'
import { dataFreshnessTime } from './dataFreshnessTime'

export { dataFreshnessTime } from './dataFreshnessTime'

export function DataFreshnessGroup({
  children,
  className,
  label = '数据时效',
}: {
  children: ReactNode
  className?: string
  label?: string
}) {
  return (
    <div
      aria-label={label}
      className={['trada-data-freshness', className].filter(Boolean).join(' ')}
      role="group"
    >
      {children}
    </div>
  )
}

export function FreshnessReadout({
  icon,
  label,
  value,
  description,
  detailsSuspended = false,
}: {
  icon: ReactNode
  label: string
  value: string
  description: string
  detailsSuspended?: boolean
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const id = useId()
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
  }
  const close = () => {
    cancel()
    setOpen(false)
  }
  const show = () => {
    cancel()
    setOpen(true)
  }
  const leave = () => {
    cancel()
    timer.current = setTimeout(() => {
      if (document.activeElement !== anchor.current) setOpen(false)
    }, 120)
  }

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  useEffect(() => {
    if (detailsSuspended) close()
  }, [detailsSuspended])

  return (
    <>
      <button
        ref={anchor}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        aria-label={label}
        className="trada-freshness-readout"
        type="button"
        onBlur={() => setOpen(false)}
        onClick={show}
        onFocus={show}
        onPointerEnter={show}
        onPointerLeave={leave}
      >
        {icon}
        <span className="sr-only">{label}</span>
        <span aria-hidden="true">{value}</span>
      </button>
      <FloatingPopover
        anchorRef={anchor}
        id={id}
        label={label}
        open={open}
        placement="bottom-start"
        role="tooltip"
        width={260}
        onClose={close}
        onPointerEnter={cancel}
        onPointerLeave={leave}
      >
        {description}
      </FloatingPopover>
    </>
  )
}

export function DataSyncStatus({
  loading,
  error,
  lastSyncedAt,
  onRetry,
  description,
  detailsSuspended = false,
  statusLabel = '数据读取状态',
  retryLabel = '重新读取当前数据',
}: {
  loading: boolean
  error: string
  lastSyncedAt: Date | null
  onRetry?: () => void
  description?: string
  detailsSuspended?: boolean
  statusLabel?: string
  retryLabel?: string
}) {
  const failed = Boolean(error)
  const label = loading
    ? '数据读取中'
    : failed
      ? '数据读取失败'
      : lastSyncedAt
        ? `数据读取 ${dataFreshnessTime(lastSyncedAt)}`
        : '等待读取数据'

  return (
    <span
      aria-label={statusLabel}
      className={[
        'data-sync-status',
        loading ? 'data-sync-status--loading' : '',
        failed ? 'data-sync-status--error' : '',
      ].filter(Boolean).join(' ')}
      role="status"
    >
      <FreshnessReadout
        detailsSuspended={detailsSuspended}
        description={description ?? `后端数据：当前视角最近成功读取的时间（北京时间）。${label}`}
        icon={(
          <span className="data-sync-status__icon">
            {loading ? <RefreshCw aria-hidden="true" size={16} /> : <Server aria-hidden="true" size={16} />}
          </span>
        )}
        label={label}
        value={failed ? '失败' : lastSyncedAt ? dataFreshnessTime(lastSyncedAt) : loading ? '读取中' : '—'}
      />
      {failed && onRetry ? (
        <button
          aria-label={retryLabel}
          className="data-sync-status__retry"
          title={retryLabel}
          type="button"
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" size={14} />
        </button>
      ) : null}
    </span>
  )
}
