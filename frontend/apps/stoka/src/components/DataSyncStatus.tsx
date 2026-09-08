import { RefreshCw, Server } from 'lucide-react'
import { dataFreshnessTime } from './dataFreshnessTime'
import { FreshnessReadout } from './FreshnessReadout'

export function DataSyncStatus({
  loading,
  error,
  lastSyncedAt,
  onRetry,
}: {
  loading: boolean
  error: string
  lastSyncedAt: Date | null
  onRetry: () => void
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
      <FreshnessReadout icon={<Server size={16} aria-hidden="true" />} label={label}
        value={loading ? '读取中' : failed ? '失败' : lastSyncedAt ? dataFreshnessTime(lastSyncedAt) : '—'}
        description={`后端数据：当前视角最近成功读取的时间（北京时间）。${label}`} />
      {failed ? (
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
