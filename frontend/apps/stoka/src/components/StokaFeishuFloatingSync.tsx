import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FloatingAction } from '@trada/ui/floating'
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

type LoginSyncResponse = {
  performed: boolean
  outcome: 'skipped' | 'success' | 'partial' | 'failed'
}

function isLoginSyncResponse(value: unknown): value is LoginSyncResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const response = value as Record<string, unknown>
  if (typeof response.performed !== 'boolean') return false
  if (!['skipped', 'success', 'partial', 'failed'].includes(String(response.outcome))) return false
  return response.performed ? response.outcome !== 'skipped' : response.outcome === 'skipped'
}

// A successful Stoka workspace bootstrap asks the server to refresh the shared
// source once.  This deliberately has no visible manual control: the server
// keeps connector configuration and manual sync permissions unchanged.
export function StokaFeishuLoginSync({
  user,
  onSynced,
}: {
  user: User
  onSynced?: () => void | Promise<void>
}) {
  const attemptedUserId = useRef<string | null>(null)
  const mountedUserId = useRef<string | null>(user.id)
  const onSyncedRef = useRef(onSynced)

  useEffect(() => {
    onSyncedRef.current = onSynced
  }, [onSynced])

  useEffect(() => {
    mountedUserId.current = user.id
    return () => {
      if (mountedUserId.current === user.id) mountedUserId.current = null
    }
  }, [user.id])

  useEffect(() => {
    if (attemptedUserId.current === user.id) return
    attemptedUserId.current = user.id
    const canDeliver = () => mountedUserId.current === user.id

    void requestJson<unknown>('/api/feishu-bitable/login-sync', { method: 'POST' })
      .then(async (payload) => {
        if (!isLoginSyncResponse(payload)) {
          throw new Error('自动同步后未返回完整的接入状态与同步结果，请重新读取状态')
        }
        if (!payload.performed) {
          if (canDeliver()) dispatchToast('飞书自动同步未执行：连接尚未完整配置。', 'info')
          return
        }
        if (!canDeliver()) return
        try {
          await onSyncedRef.current?.()
        } catch {
          if (!canDeliver()) return
          dispatchToast(
            payload.outcome === 'partial'
              ? '飞书同步结果已保存，但页面刷新失败，请刷新页面。'
              : payload.outcome === 'failed'
                ? '飞书同步失败，且页面刷新失败，请刷新页面。'
                : '飞书同步已完成，但页面刷新失败，请刷新页面。',
            'error',
          )
          return
        }
        if (!canDeliver()) return
        if (payload.outcome === 'partial') {
          dispatchToast('飞书自动同步已完成，但有待处理记录，请联系管理员检查。', 'error')
        } else if (payload.outcome === 'failed') {
          dispatchToast('飞书自动同步失败，请联系管理员查看同步记录。', 'error')
        }
      })
      .catch((error) => {
        if (canDeliver()) dispatchToast(requestErrorMessage(error, '飞书多维表格自动同步失败'), 'error')
      })
  }, [user.id])

  return null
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
    <FloatingAction
      disabled={syncing}
      icon={<RefreshCw aria-hidden="true" className={syncing ? 'stoka-feishu-floating__icon--spinning' : undefined} size={16} />}
      label={syncing ? '正在同步飞书' : '同步飞书'}
      title={syncing ? '正在连接飞书多维表格同步数据…' : '刷新飞书字段与选项，并同步计划和订单'}
      onClick={() => void handleSync()}
    />
  )
}
