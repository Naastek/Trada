import { useCallback, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../api/client'
import { dispatchToast } from './toastEvents'
import { publishFeishuSyncStatus } from '../feishuSyncEvents'
import { hasStokaPermission } from '../navigation'
import { isFeishuBitablePublicStatus, isFeishuBitableSyncSummary } from '../feishuBitable'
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
      const response = await requestJson<{ summary?: unknown; status?: unknown }>(
        '/api/feishu-bitable/sync',
        { method: 'POST' },
      )
      if (!isFeishuBitablePublicStatus(response?.status) || !isFeishuBitableSyncSummary(response?.summary)) {
        throw new Error('同步后未返回完整的接入状态与同步结果，请重新读取状态')
      }
      publishFeishuSyncStatus(response.status, user.id)
      const summary = response?.summary
      const issuesCount = summary?.mappingIssues?.length ?? 0
      const plansCount = summary?.plansUpserted ?? 0
      const ordersCount = summary?.ordersUpserted ?? 0

      if (issuesCount > 0) {
        dispatchToast(
          `已刷新飞书字段与选项，部分数据异常：更新 ${plansCount} 计划、${ordersCount} 订单，有 ${issuesCount} 项同步问题，请在飞书连接设置中检查列映射与新增项目。`,
          'error',
        )
      } else {
        dispatchToast(
          `${response.status.mode === 'mock' ? '本地 Mock（不是真实飞书）' : ''}已刷新飞书字段与选项并同步成功：已更新 ${plansCount} 条计划、${ordersCount} 条订单。`,
          response.status.mode === 'mock' ? 'info' : 'success',
        )
      }
      await onSynced?.()
    } catch (error) {
      dispatchToast(requestErrorMessage(error, '飞书多维表格同步失败'), 'error')
    } finally {
      setSyncing(false)
    }
  }, [onSynced, syncing, user.id])

  if (!canSyncFeishu(user)) return null

  return (
    <aside className="stoka-feishu-floating" aria-label="飞书多维表格同步">
      <button
        aria-label={syncing ? '正在同步飞书多维表格...' : '同步飞书多维表格'}
        className={`stoka-feishu-floating__trigger ${syncing ? 'is-syncing' : ''}`}
        disabled={syncing}
        onClick={() => void handleSync()}
        title={syncing ? '正在连接飞书多维表格同步数据...' : '刷新飞书字段与选项，并同步计划和订单'}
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
