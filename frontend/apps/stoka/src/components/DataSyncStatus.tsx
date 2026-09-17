import { RefreshCw, Server } from 'lucide-react'
import { SyncStatusReadout } from '@trada/ui/syncStatus'
import { dataFreshnessTime } from './dataFreshnessTime'

export function DataSyncStatus({
  loading,
  error,
  lastSyncedAt,
  onRetry,
  description,
}: {
  loading: boolean
  error: string
  lastSyncedAt: Date | null
  onRetry?: () => void
  description?: string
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
      aria-label="数据读取状态"
      className={[
        'data-sync-status',
        loading ? 'data-sync-status--loading' : '',
        failed ? 'data-sync-status--error' : '',
      ].filter(Boolean).join(' ')}
      role="status"
    >
      <SyncStatusReadout icon={<><span className="data-sync-status__icon">{loading ? <RefreshCw size={16} aria-hidden="true" /> : <Server size={16} aria-hidden="true" />}</span><span className="stoka-data-source-label" aria-hidden="true">{loading ? '后端读取中' : '后端读取'}</span></>} label={label} tone={failed ? 'danger' : 'default'}
        value={failed ? '失败' : lastSyncedAt ? dataFreshnessTime(lastSyncedAt) : loading ? '读取中' : '—'}
        detail={description ?? `后端数据：当前视角最近成功读取的时间（北京时间）。${label}`} />
      {failed && onRetry ? (
        <button
          aria-label="重新读取当前数据"
          className="data-sync-status__retry"
          title="重新读取当前数据"
          type="button"
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" size={14} />
        </button>
      ) : null}
    </span>
  )
}
