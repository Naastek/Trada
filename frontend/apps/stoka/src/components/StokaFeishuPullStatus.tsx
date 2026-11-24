import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FeishuMark, SyncStatusReadout } from '@trada/ui/syncStatus'
import { requestJson } from '../api/client'
import { subscribeFeishuInventoryChanged } from '../feishuInventorySyncEvents'
import { useAutoDataSync } from '../hooks/useAutoDataSync'
import { hasStokaPermission } from '../navigation'
import type { User } from '../types'
import { dataFreshnessTime } from './dataFreshnessTime'

type InventorySyncStatus = {
  lastSyncAt: string | null
  lastSyncStatus: 'success' | 'failed' | null
}

function isInventorySyncStatus(value: unknown): value is InventorySyncStatus {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  const validTime = row.lastSyncAt === null || typeof row.lastSyncAt === 'string'
  const validStatus = row.lastSyncStatus === null || row.lastSyncStatus === 'success' || row.lastSyncStatus === 'failed'
  return validTime && validStatus
}

export function StokaFeishuPullStatus({ user }: { user: User }) {
  const allowed = hasStokaPermission(user, 'system.settings.read')
    || (hasStokaPermission(user, 'entry.inventory.write') && hasStokaPermission(user, 'entry.shipments.write'))
  const [status, setStatus] = useState<InventorySyncStatus | null>(null)
  const [error, setError] = useState(false)
  const request = useRef({ version: 0 })
  const reload = useCallback(async () => {
    const version = ++request.current.version
    try {
      const payload = await requestJson<unknown>('/api/feishu-inventory/settings')
      if (!isInventorySyncStatus(payload)) throw new Error('Incomplete Feishu status')
      if (request.current.version === version) { setStatus(payload); setError(false) }
    } catch {
      if (request.current.version === version) setError(true)
    }
  }, [])
  useEffect(() => {
    if (!allowed) return
    const sequence = request.current
    void reload()
    const unsubscribe = subscribeFeishuInventoryChanged(user.id, () => {
      void reload()
    })
    return () => { ++sequence.version; unsubscribe() }
  }, [allowed, reload, user.id])
  useAutoDataSync(reload, { enabled: allowed })

  const outcome = status?.lastSyncStatus
  const result = outcome === 'success' ? '成功' : outcome === 'failed' ? '失败' : '结果待确认'
  const label = !allowed ? '飞书拉取 无查看权限'
    : error ? '飞书状态读取失败'
      : !status ? '飞书状态读取中'
        : status.lastSyncAt ? `飞书拉取 ${dataFreshnessTime(new Date(status.lastSyncAt))}，${result}`
          : '飞书尚未拉取'
  const failed = error || outcome === 'failed'
  const value = !allowed ? '无权限' : error ? '读取失败' : !status ? '读取中' : status.lastSyncAt
    ? `${dataFreshnessTime(new Date(status.lastSyncAt))}${outcome === 'success' ? '' : `，${result}`}` : '—'
  return (
    <span className="stoka-feishu-pull-status" role="status" aria-label="飞书拉取状态">
      <SyncStatusReadout icon={<><FeishuMark /><span className="stoka-data-source-label" aria-hidden="true">飞书拉取</span></>} label={label} value={value} tone={failed ? 'danger' : 'default'}
        detail={`飞书：服务器记录的最近拉取时间与结果（北京时间）。${label}`} />
      {error ? <button type="button" className="data-sync-status__retry" aria-label="重新读取飞书状态" onClick={() => void reload()}><RefreshCw size={14} aria-hidden="true" /></button> : null}
    </span>
  )
}
