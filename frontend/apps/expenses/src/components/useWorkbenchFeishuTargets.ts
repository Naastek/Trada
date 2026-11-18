import { useCallback, useEffect, useState } from 'react'
import { fetchBatchExpenseTypes, fetchFeishuOptions, fetchFeishuTargets, type Batch, type FeishuTarget } from '../api/client'

export function workflowTargetLabel(target: FeishuTarget) { return `${target.connectionName}，${target.approvalName || '未命名审批流程'}` }

export function useWorkbenchFeishuTargets(batch?: Batch, readOnly = false) {
  const [targets, setTargets] = useState<FeishuTarget[]>([])
  const [loading, setLoading] = useState(true)
  const [defaultConnectionId, setDefaultConnectionId] = useState('')
  const [error, setError] = useState('')
  const [expenseTypes, setExpenseTypes] = useState<{ key: string; labels: string[]; error?: string }>()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    void fetchFeishuTargets(controller.signal).then((result) => {
      if (!result || !Array.isArray(result.targets)) throw new Error('报销流程返回无效，请重试。')
      if (!controller.signal.aborted) { setTargets(result.targets); setDefaultConnectionId(result.defaultConnectionId) }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '报销流程加载失败，请重试。')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [batch?.id, revision])
  useEffect(() => {
    window.addEventListener('trada:feishu-identity-changed', reload)
    return () => window.removeEventListener('trada:feishu-identity-changed', reload)
  }, [reload])
  const connectionId = batch?.feishuRevision?.connectionId || batch?.feishu_target_connection_id || ''
  const target = targets.find((entry) => entry.connectionId === connectionId)
  const invalid = Boolean(connectionId && (!target || !target.enabled || (batch?.feishu_target_approval_code && target.approvalCode !== batch.feishu_target_approval_code)))
  const batchId = batch?.id
  const expenseTypesConnectionId = batchId ? connectionId : defaultConnectionId
  const expenseTypesKey = expenseTypesConnectionId && !readOnly
    ? JSON.stringify([batchId, expenseTypesConnectionId, batch?.feishu_target_approval_code, target?.connectionRevision, revision])
    : ''
  useEffect(() => {
    if (!expenseTypesKey || loading || invalid) return
    const controller = new AbortController()
    void (async () => {
      try {
        const result = batchId ? await fetchBatchExpenseTypes(batchId, controller.signal) : await fetchFeishuOptions(expenseTypesConnectionId, controller.signal)
        if (!controller.signal.aborted) setExpenseTypes({ key: expenseTypesKey, labels: result.categoryOptions.map(({ label }) => label) })
      } catch (cause) {
        if (!controller.signal.aborted) setExpenseTypes({ key: expenseTypesKey, labels: [], error: cause instanceof Error ? cause.message : '费用类型加载失败，请重试。' })
      }
    })()
    return () => controller.abort()
  }, [batchId, expenseTypesConnectionId, expenseTypesKey, invalid, loading])
  const currentExpenseTypes = !invalid && expenseTypes?.key === expenseTypesKey ? expenseTypes : undefined
  const label = target ? workflowTargetLabel(target) : connectionId ? '原报销流程已不可用' : '尚未选择报销流程'
  return { targets, target, connectionId, expenseTypes: currentExpenseTypes, label, defaultConnectionId, invalid, loading, error, reload, ready: !loading && !error && !invalid && Boolean(target?.bound) }
}
