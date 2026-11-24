import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FloatingAction } from '@trada/ui/floating'
import { Modal } from '@trada/ui/surfaces'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { notifyDataChanged, requestErrorMessage, requestJson } from '../api/client'
import { publishFeishuInventoryChanged } from '../feishuInventorySyncEvents'
import { dispatchToast } from './toastEvents'
import type { User } from '../types'

type SourceResult = { status: 'success' | 'failed' | 'skipped' | 'unknown'; message: string; calculationRunId?: string }
type SyncResult = { mode?: 'mock' | 'live'; sources: { inventory: SourceResult } }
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
    && isSourceResult(sources.inventory)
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
      const source = response.sources.inventory
      if (source.status === 'success' && source.calculationRunId) notifyDataChanged(source.calculationRunId, 'feishu-sync')
      publishFeishuInventoryChanged(user.id)
      const hasError = source.status === 'failed' || source.status === 'unknown'
      dispatchToast(hasError ? '飞书同步存在未完成项，请查看同步结果。' : source.status === 'success' ? '飞书同步已完成。' : '尚无可同步的飞书来源。', hasError ? 'error' : 'info')
      if (!active.current) return
      if (source.status === 'success') {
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
      title="同步已配置的库存与在途"
      onClick={() => void handleSync()}
    />
    <Modal open={open} title="飞书同步结果" onClose={() => setOpen(false)}>
      {syncing ? <LoadingState message="正在读取并校验飞书数据，通过后自动更新…" /> : null}
      {error ? <ErrorState message={error} /> : null}
      {result ? <>
        {result.mode === 'mock' ? <p>本地模拟</p> : null}
        {(() => {
          const source = result.sources.inventory
          const title = '库存与在途'
          return source.status === 'success' ? <SuccessState message={source.message} />
            : source.status === 'skipped' ? <p>{title}：{source.message}</p>
              : <ErrorState title={title} message={source.message} />
        })()}
      </> : null}
    </Modal>
  </>
}
