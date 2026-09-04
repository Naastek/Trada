import { useCallback, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../api/client'
import { dispatchToast } from './toastEvents'
import { hasStokaPermission } from '../navigation'
import type { FeishuBitablePublicStatus, FeishuBitableSyncSummary } from '../feishuBitable'
import type { User } from '../types'

function canSyncFeishu(user: User): boolean {
  if (user.role === 'admin') return true
  return (
    hasStokaPermission(user, 'entry.demands.write', ['admin', 'planner']) ||
    hasStokaPermission(user, 'entry.outbound_registration.write', ['admin', 'sales_assistant'])
  )
}

export function StokaFeishuFloatingSync({
  user,
  onSynced,
}: {
  user: User
  onSynced?: () => void | Promise<void>
}) {
  const [syncing, setSyncing] = useState(false)

  const handleSync = useCallback(async () => {
    if (syncing) return
    setSyncing(true)
    try {
      const response = await requestJson<{ summary: FeishuBitableSyncSummary; status: FeishuBitablePublicStatus }>(
        '/api/feishu-bitable/sync',
        { method: 'POST' },
      )
      const summary = response?.summary
      const issuesCount = summary?.mappingIssues?.length ?? 0
      const plansCount = summary?.plansUpserted ?? 0
      const ordersCount = summary?.ordersUpserted ?? 0

      if (issuesCount > 0) {
        dispatchToast(
          `飞书同步完成，部分数据异常：更新 ${plansCount} 计划、${ordersCount} 订单，有 ${issuesCount} 条记录未能写入。`,
          'error',
        )
      } else {
        dispatchToast(
          `飞书多维表格同步成功：已更新 ${plansCount} 条计划、${ordersCount} 条订单。`,
          'success',
        )
      }
      await onSynced?.()
    } catch (error) {
      dispatchToast(requestErrorMessage(error, '飞书多维表格同步失败'), 'error')
    } finally {
      setSyncing(false)
    }
  }, [onSynced, syncing])

  if (!canSyncFeishu(user)) return null

  return (
    <aside className="stoka-feishu-floating" aria-label="飞书多维表格同步">
      <button
        aria-label={syncing ? '正在同步飞书多维表格...' : '同步飞书多维表格'}
        className={`stoka-feishu-floating__trigger ${syncing ? 'is-syncing' : ''}`}
        disabled={syncing}
        onClick={() => void handleSync()}
        title={syncing ? '正在连接飞书多维表格同步数据...' : '点击重新连接飞书多维表格并刷新数据'}
        type="button"
      >
        <RefreshCw
          aria-hidden="true"
          className={`stoka-feishu-floating__icon ${syncing ? 'stoka-feishu-floating__icon--spinning' : ''}`}
          size={14}
        />
        <strong className="stoka-feishu-floating__label">{syncing ? '正在同步...' : '同步飞书'}</strong>
      </button>
    </aside>
  )
}
