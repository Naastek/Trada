import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FloatingAction } from '@trada/ui/floating'
import { Modal } from '@trada/ui/surfaces'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { notifyDataChanged, requestErrorMessage, requestJson } from '../api/client'
import { publishFeishuInventoryChanged } from '../feishuInventorySyncEvents'
import { dispatchToast } from './toastEvents'
import type { User } from '../types'
import { hasStokaPermission } from '../navigation'
import { isFeishuBitablePublicStatus } from '../feishuBitable'
import { publishFeishuSyncStatus } from '../feishuSyncEvents'

type SourceResult = { status: 'success' | 'failed' | 'skipped' | 'unknown'; message: string; calculationRunId?: string }
type SyncResult = { mode?: 'mock' | 'live'; sources: { plansOrders: SourceResult; inventory: SourceResult } }
type SyncProps = { user: User; onSynced?: () => void | Promise<void> }

function isSourceResult(value: unknown): value is SourceResult {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['success', 'failed', 'skipped', 'unknown'].includes(String(row.status))
    && typeof row.message === 'string'
    && (row.status === 'success'
      ? typeof row.calculationRunId === 'string' && row.calculationRunId.trim().length > 0
      : row.calculationRunId === undefined || typeof row.calculationRunId === 'string')
}

function isSyncResult(value: unknown): value is SyncResult {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  if (!row.sources || typeof row.sources !== 'object') return false
  const sources = row.sources as Record<string, unknown>
  return (row.mode === undefined || row.mode === 'mock' || row.mode === 'live')
    && isSourceResult(sources.plansOrders) && isSourceResult(sources.inventory)
}

export function StokaFeishuFloatingSync(props: SyncProps) {
  return <FeishuSyncControl key={props.user.id} {...props} />
}

function FeishuSyncControl({ user, onSynced }: SyncProps) {
  const [open, setOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [result, setResult] = useState<SyncResult | null>(null)
  const [error, setError] = useState('')
  const active = useRef(false)
  const inFlight = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const handleSync = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setSyncing(true)
    setOpen(true)
    setResult(null)
    setError('')
    try {
      const response = await requestJson<unknown>('/api/feishu-sync/manual', { method: 'POST' })
      if (!active.current) return
      if (!isSyncResult(response)) throw new Error('未收到完整同步结果，请重新读取状态后核对。')
      setResult(response)
      const sources = Object.values(response.sources)
      for (const source of sources) {
        if (source.status === 'success' && source.calculationRunId) notifyDataChanged(source.calculationRunId, 'feishu-sync')
      }
      publishFeishuInventoryChanged(user.id)
      const hasError = sources.some((source) => source.status === 'failed' || source.status === 'unknown')
      dispatchToast(hasError ? '飞书同步存在未完成项，请查看同步结果。' : sources.some((source) => source.status === 'success') ? '飞书同步已完成。' : '尚无可同步的飞书来源。', hasError ? 'error' : 'info')
      const canReadStatus = ['entry.demands.read', 'entry.outbound_registration.read', 'system.parameters.manage']
        .some((permission) => hasStokaPermission(user, permission))
      if (canReadStatus) {
        try {
          const status = await requestJson<unknown>('/api/feishu-bitable/status')
          if (!active.current) return
          if (!isFeishuBitablePublicStatus(status)) throw new Error('状态不完整')
          publishFeishuSyncStatus(status, user.id)
        } catch {
          if (active.current) setError('同步结果已返回，连接状态读取失败，请重新读取状态。')
        }
      }
      if (!active.current) return
      if (sources.some((source) => source.status === 'success')) {
        try { await onSynced?.() } catch {
          if (active.current) setError('同步结果已保存，页面刷新失败，请刷新页面。')
        }
      }
    } catch (cause) {
      if (!active.current) return
      setError(requestErrorMessage(cause, '未能取得同步结果，请核对操作日志后重试。'))
    } finally {
      inFlight.current = false
      if (active.current) setSyncing(false)
    }
  }

  return <>
    <FloatingAction
      className="stoka-feishu-sync-trigger"
      aria-label={syncing ? '正在同步飞书' : '同步飞书'}
      disabled={syncing}
      icon={<RefreshCw aria-hidden="true" className={syncing ? 'stoka-feishu-floating__icon--spinning' : undefined} size={16} />}
      label={syncing ? '正在同步飞书' : '同步飞书'}
      title="同步已配置的计划、订单、库存与在途"
      onClick={() => void handleSync()}
    />
    <Modal open={open} title="飞书同步结果" onClose={() => setOpen(false)}>
      {syncing ? <LoadingState message="正在读取并校验飞书数据，通过后自动更新…" /> : null}
      {error ? <ErrorState message={error} /> : null}
      {result ? <>
        {result.mode === 'mock' ? <p>本地模拟</p> : null}
        {(['plansOrders', 'inventory'] as const).map((key) => {
          const source = result.sources[key]
          const title = key === 'plansOrders' ? '计划与订单' : '库存与在途'
          return source.status === 'success' ? <SuccessState key={key} message={source.message} />
            : source.status === 'skipped' ? <p key={key}>{title}：{source.message}</p>
              : <ErrorState key={key} title={title} message={source.message} />
        })}
      </> : null}
    </Modal>
  </>
}
