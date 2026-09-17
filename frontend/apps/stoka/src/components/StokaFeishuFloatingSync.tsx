import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { FloatingAction } from '@trada/ui/floating'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { FeishuInventorySyncModal } from '../pages/entry/FeishuInventorySyncModal'
import { publishFeishuInventoryChanged } from '../feishuInventorySyncEvents'
import { openFeishuBitableSettings } from '../settingsQuery'
import { requestErrorMessage, requestJson } from '../api/client'
import { dispatchToast } from './toastEvents'
import { publishFeishuSyncStatus } from '../feishuSyncEvents'
import { hasStokaPermission } from '../navigation'
import { isFeishuBitablePublicStatus, isFeishuBitableSyncSummary } from '../feishuBitable'
import type { User } from '../types'

function canSyncFeishu(user: User): boolean {
  return (
    hasStokaPermission(user, 'entry.demands.write', ['admin', 'planner']) ||
    hasStokaPermission(user, 'entry.outbound_registration.write', ['admin', 'sales_assistant'])
  )
}

type SyncProps = { user: User; onSynced?: () => void | Promise<void> }
type PlanSyncResult = { message: string; error: boolean }

export function StokaFeishuFloatingSync(props: SyncProps) {
  return <FeishuSyncControl key={props.user.id} {...props} />
}

function FeishuSyncControl({ user, onSynced }: SyncProps) {
  const [syncing, setSyncing] = useState(false)
  const [inventoryOpen, setInventoryOpen] = useState(false)
  const [planResult, setPlanResult] = useState<PlanSyncResult | null>(null)
  const active = useRef(false)
  const inFlight = useRef(false)
  const canSyncPlans = canSyncFeishu(user)
  const canSyncInventory = hasStokaPermission(user, 'entry.inventory.write', ['admin', 'sales_assistant', 'upstream_china'])
    && hasStokaPermission(user, 'entry.shipments.write', ['admin', 'sales_assistant', 'upstream_singapore'])
  const canManageSettings = hasStokaPermission(user, 'system.parameters.manage', ['admin'])

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const handleSync = useCallback(async () => {
    if (inFlight.current) return
    setPlanResult(null)
    if (canSyncInventory) setInventoryOpen(true)
    if (!canSyncPlans) return
    inFlight.current = true
    setSyncing(true)
    try {
      const response = await requestJson<{ summary?: unknown; status?: unknown }>(
        '/api/feishu-bitable/sync', { method: 'POST' },
      )
      if (!active.current) return
      if (!isFeishuBitablePublicStatus(response?.status) || !isFeishuBitableSyncSummary(response?.summary)) {
        throw new Error('同步后未返回完整的接入状态与同步结果，请重新读取状态')
      }
      publishFeishuSyncStatus(response.status, user.id)
      const summary = response.summary
      const issuesCount = summary.mappingIssues.length
      let message = `${response.status.mode === 'mock' ? '本地模拟 · ' : ''}计划与订单：已更新 ${summary.plansUpserted} 条计划、${summary.ordersUpserted} 条订单。`
      if (issuesCount > 0) message += `另有 ${issuesCount} 项同步问题，请在飞书连接设置中检查。`
      setPlanResult({ message, error: issuesCount > 0 })
      dispatchToast(message, issuesCount > 0 ? 'error' : response.status.mode === 'mock' ? 'info' : 'success')
      try {
        await onSynced?.()
      } catch {
        if (!active.current) return
        const refreshError = `${message} 页面刷新失败，请刷新页面。`
        setPlanResult({ message: refreshError, error: true })
        dispatchToast(refreshError, 'error')
      }
    } catch (error) {
      if (!active.current) return
      const message = `计划与订单：${requestErrorMessage(error, '飞书同步失败，请重试。')}`
      setPlanResult({ message, error: true })
      dispatchToast(message, 'error')
    } finally {
      inFlight.current = false
      if (active.current) setSyncing(false)
    }
  }, [onSynced, canSyncInventory, canSyncPlans, user.id])

  if (!canSyncPlans && !canSyncInventory) return null

  const scope = canSyncPlans && canSyncInventory ? '计划与订单、库存与在途' : canSyncInventory ? '库存与在途' : '计划与订单'
  return <>
    <FloatingAction
      className="stoka-feishu-sync-trigger"
      aria-label={syncing ? '正在同步飞书' : '同步飞书'}
      disabled={syncing || inventoryOpen}
      icon={<RefreshCw aria-hidden="true" className={syncing ? 'stoka-feishu-floating__icon--spinning' : undefined} size={16} />}
      label={syncing ? '正在同步飞书' : '同步飞书'}
      title={`同步${scope}${canSyncInventory ? '，库存与在途核对后确认更新' : ''}`}
      onClick={() => void handleSync()}
    />
    {canSyncInventory ? <FeishuInventorySyncModal
      open={inventoryOpen}
      onClose={() => setInventoryOpen(false)}
      reload={async () => { await onSynced?.() }}
      onCompleted={(message) => dispatchToast(message, message.includes('刷新失败') ? 'error' : 'success')}
      onStatusChanged={() => publishFeishuInventoryChanged(user.id)}
      onOpenSettings={canManageSettings ? () => { setInventoryOpen(false); openFeishuBitableSettings() } : undefined}
      syncPending={syncing}
      headerContent={canSyncPlans ? syncing
        ? <LoadingState message="计划与订单：正在同步…" />
        : planResult ? planResult.error
          ? <ErrorState message={planResult.message} />
          : <SuccessState message={planResult.message} />
        : null : undefined}
    /> : null}
  </>
}
