import { RefreshCw } from 'lucide-react'

function formatSyncTime(value: Date) {
  const hours = String(value.getHours()).padStart(2, '0')
  const minutes = String(value.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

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
    ? '正在同步'
    : failed
      ? '同步失败'
      : lastSyncedAt
        ? `已同步 ${formatSyncTime(lastSyncedAt)}`
        : '等待同步'

  return (
    <span
      aria-label="数据同步状态"
      className={[
        'data-sync-status',
        loading ? 'data-sync-status--loading' : '',
        failed ? 'data-sync-status--error' : '',
      ].filter(Boolean).join(' ')}
      role="status"
    >
      <span className="data-sync-status__dot" aria-hidden="true" />
      <span>{label}</span>
      {failed ? (
        <button
          aria-label="重新同步当前数据"
          className="data-sync-status__retry"
          title="重新同步当前数据"
          type="button"
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" size={14} />
        </button>
      ) : null}
    </span>
  )
}
