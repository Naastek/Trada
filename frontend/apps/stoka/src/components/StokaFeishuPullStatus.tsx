import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FeishuMark, SyncStatusReadout } from '@trada/ui/syncStatus'
import { requestJson } from '../api/client'
import { isFeishuBitablePublicStatus, type FeishuBitablePublicStatus } from '../feishuBitable'
import { subscribeFeishuSyncStatus } from '../feishuSyncEvents'
import { useAutoDataSync } from '../hooks/useAutoDataSync'
import { hasStokaPermission } from '../navigation'
import type { User } from '../types'
import { dataFreshnessTime } from './dataFreshnessTime'

export function StokaFeishuPullStatus({ user }: { user: User }) {
  const allowed = ['entry.demands.read', 'entry.outbound_registration.read', 'system.parameters.manage']
    .some((permission) => hasStokaPermission(user, permission))
  const [status, setStatus] = useState<FeishuBitablePublicStatus | null>(null)
  const [error, setError] = useState(false)
  const request = useRef({ version: 0 })
  const reload = useCallback(async () => {
    const version = ++request.current.version
    try {
      const payload = await requestJson<unknown>('/api/feishu-bitable/status')
      if (!isFeishuBitablePublicStatus(payload)) throw new Error('Incomplete Feishu status')
      if (request.current.version === version) { setStatus(payload); setError(false) }
    } catch {
      if (request.current.version === version) setError(true)
    }
  }, [])
  useEffect(() => {
    if (!allowed) return
    const sequence = request.current
    void reload()
    const unsubscribe = subscribeFeishuSyncStatus(user.id, (next) => {
      ++request.current.version // A late earlier read must not replace a completed pull.
      setStatus(next)
      setError(false)
    })
    return () => { ++sequence.version; unsubscribe() }
  }, [allowed, reload, user.id])
  useAutoDataSync(reload, { enabled: allowed })

  const outcome = status?.lastSyncStatus
  const result = outcome === 'success' ? '成功' : outcome === 'partial' ? '部分异常' : outcome === 'failed' ? '失败' : '结果待确认'
  const label = !allowed ? '飞书拉取 无查看权限'
    : error ? '飞书状态读取失败'
      : !status ? '飞书状态读取中'
        : status.lastSyncAt ? `飞书拉取 ${dataFreshnessTime(new Date(status.lastSyncAt))} · ${result}`
          : '飞书尚未拉取'
  const failed = error || outcome === 'failed' || outcome === 'partial'
  const value = !allowed ? '无权限' : error ? '读取失败' : !status ? '读取中' : status.lastSyncAt
    ? `${dataFreshnessTime(new Date(status.lastSyncAt))}${outcome === 'success' ? '' : ` · ${outcome === 'partial' ? '异常' : result}`}` : '—'
  const mock = allowed && status?.mode === 'mock' ? '（模拟）' : ''
  return (
    <span className="stoka-feishu-pull-status" role="status" aria-label="飞书拉取状态">
      <SyncStatusReadout icon={<><FeishuMark /><span className="stoka-data-source-label" aria-hidden="true">飞书拉取</span></>} label={`${label}${mock}`} value={`${value}${mock}`} tone={failed ? 'danger' : 'default'}
        detail={`飞书：服务器记录的最近拉取时间与结果（北京时间）。${label}${mock}`} />
      {error ? <button type="button" className="data-sync-status__retry" aria-label="重新读取飞书状态" onClick={() => void reload()}><RefreshCw size={14} aria-hidden="true" /></button> : null}
    </span>
  )
}
