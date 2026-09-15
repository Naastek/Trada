import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { RefreshCw, Server } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { dataFreshnessTime } from './dataFreshnessTime'
import type { FolioSyncSummary } from './types'

function summaryLabel(summary: FolioSyncSummary): string {
  if (summary.loading) return '同步中'
  if (summary.error) return '同步异常'
  if (summary.lastSuccessAt) return `已同步 ${dataFreshnessTime(summary.lastSuccessAt)}`
  return '待同步'
}

export function FolioSyncStatus({
  summary,
  onSync,
  detailsSuspended = false,
}: {
  summary: FolioSyncSummary
  onSync: () => void
  detailsSuspended?: boolean
}) {
  const tooltipId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const triggerFocusedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const label = summaryLabel(summary)
  const tone = summary.error ? 'error' : summary.loading ? 'loading' : 'ready'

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
  useEffect(() => {
    if (detailsSuspended) close()
  }, [close, detailsSuspended])

  return (
    <span className="folio-sync-wrap" onPointerEnter={() => { clearCloseTimer(); setOpen(true) }} onPointerLeave={schedulePointerLeaveClose}>
      <button
        ref={triggerRef}
        aria-controls={open ? tooltipId : undefined}
        aria-describedby={open ? tooltipId : undefined}
        aria-expanded={open}
        aria-label={`资料同步状态：${label}`}
        className={[
          'folio-sync-trigger',
          tone === 'error' ? 'folio-sync-trigger--error' : '',
          tone === 'loading' ? 'folio-sync-trigger--loading' : '',
        ].filter(Boolean).join(' ')}
        type="button"
        onBlur={() => { triggerFocusedRef.current = false; close() }}
        onClick={() => setOpen((value) => !value)}
        onFocus={() => { triggerFocusedRef.current = true; clearCloseTimer(); setOpen(true) }}
      >
        <span className="folio-sync-trigger__icon" aria-hidden="true">
          {summary.loading ? <RefreshCw size={15} /> : <Server size={15} />}
        </span>
        <span className="folio-sync-trigger__label">{label}</span>
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        id={tooltipId}
        label="资料同步详情"
        open={open}
        placement="bottom-start"
        role="tooltip"
        width={280}
        onClose={close}
        onPointerEnter={clearCloseTimer}
        onPointerLeave={schedulePointerLeaveClose}
      >
        <div className="folio-sync-details">
          <strong>资料同步</strong>
          <dl>
            <div>
              <dt>最近成功</dt>
              <dd>{summary.lastSuccessAt ? dataFreshnessTime(summary.lastSuccessAt) : '尚无成功记录'}</dd>
            </div>
            <div>
              <dt>待处理</dt>
              <dd>{summary.pendingCount}</dd>
            </div>
            <div>
              <dt>异常</dt>
              <dd>{summary.errorCount}</dd>
            </div>
          </dl>
          {summary.error ? <p className="folio-sync-details__error">{summary.error}</p> : null}
          <Button
            disabled={summary.loading}
            icon={<RefreshCw size={14} />}
            variant="secondary"
            onClick={onSync}
          >
            {summary.loading ? '正在同步…' : '立即同步'}
          </Button>
        </div>
      </FloatingPopover>
    </span>
  )
}
