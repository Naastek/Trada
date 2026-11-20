import { requestErrorMessage } from '../errorMessage'
import { useCallback, useEffect, useState } from 'react'
import { fetchBatchExpenseTypes, fetchFeishuTargets, type Batch, type FeishuTarget } from '../api/client'

export function workflowTargetLabel(target: FeishuTarget) { return `${target.connectionName}，${target.approvalName || '未命名审批流程'}` }

export function useWorkbenchFeishuTargets(batch?: Batch, readOnly = false) {
  const batchId = batch?.id
  const [targetResult, setTargetResult] = useState<{ key: string; targets?: FeishuTarget[]; error?: string }>()
  const [expenseTypes, setExpenseTypes] = useState<{ key: string; labels: string[]; error?: string }>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  const targetKey = JSON.stringify([batchId, revision])
  const currentTargets = targetResult?.key === targetKey ? targetResult : undefined
  const targets = currentTargets?.targets ?? []
  const loading = !currentTargets
  const error = currentTargets?.error ?? ''
  useEffect(() => {
    const controller = new AbortController()
    void fetchFeishuTargets(controller.signal).then((result) => {
      if (!result || !Array.isArray(result.targets)) throw new Error('报销流程返回无效，请重试。')
      if (!controller.signal.aborted) setTargetResult({ key: targetKey, targets: result.targets })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setTargetResult({ key: targetKey, error: requestErrorMessage(cause, '报销流程加载失败，请重试。') })
    })
    return () => controller.abort()
  }, [targetKey])
  useEffect(() => {
    window.addEventListener('trada:feishu-identity-changed', reload)
    return () => window.removeEventListener('trada:feishu-identity-changed', reload)
  }, [reload])
  const connectionId = batch?.feishuRevision?.connectionId || batch?.feishu_target_connection_id || ''
  const target = targets.find((entry) => entry.connectionId === connectionId)
  const invalid = Boolean(!loading && !error && connectionId && (!target || !target.enabled || (batch?.feishu_target_approval_code && target.approvalCode !== batch.feishu_target_approval_code)))
  const expenseTypesKey = batchId && connectionId && target && !invalid && !readOnly
    ? JSON.stringify([targetKey, connectionId, batch?.feishu_target_approval_code, target.connectionRevision])
    : ''
  useEffect(() => {
    if (!batchId || !expenseTypesKey) return
    const controller = new AbortController()
    void (async () => {
      try {
        const result = await fetchBatchExpenseTypes(batchId, controller.signal)
        if (!controller.signal.aborted) setExpenseTypes({ key: expenseTypesKey, labels: result.categoryOptions.map(({ label }) => label) })
      } catch (cause) {
        if (!controller.signal.aborted) setExpenseTypes({ key: expenseTypesKey, labels: [], error: requestErrorMessage(cause, '费用类型加载失败，请重试。') })
      }
    })()
    return () => controller.abort()
  }, [batchId, expenseTypesKey])
  const currentExpenseTypes = expenseTypes?.key === expenseTypesKey ? expenseTypes : undefined
  const label = target ? workflowTargetLabel(target)
    : !connectionId ? '尚未选择报销流程'
      : loading ? '正在加载报销流程…' : error ? '报销流程加载失败' : '原报销流程已不可用'
  return { targets, target, connectionId, expenseTypes: currentExpenseTypes, label, invalid, loading, error, reload, ready: !loading && !error && !invalid && Boolean(target?.bound) }
}
