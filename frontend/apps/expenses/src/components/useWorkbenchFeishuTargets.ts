import { requestErrorMessage } from '../errorMessage'
import { useCallback, useEffect, useState } from 'react'
import { fetchBatchExpenseTypes, fetchFeishuTargets, type Batch, type FeishuTarget } from '../api/client'

export function workflowTargetLabel(target: FeishuTarget) { return `${target.connectionName}，${target.approvalName || '未命名审批流程'}` }

export function useWorkbenchFeishuTargets(batch?: Batch, readOnly = false) {
  const batchId = batch?.id
  const [targetResult, setTargetResult] = useState<{ targets?: FeishuTarget[]; defaultConnectionId?: string; error?: string }>()
  const [expenseTypesCache, setExpenseTypesCache] = useState<Record<string, { labels: string[]; error?: string; revision: number }>>({})
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  const targets = targetResult?.targets ?? []
  const loading = !targetResult
  const error = targetResult?.error ?? ''
  useEffect(() => {
    const controller = new AbortController()
    void fetchFeishuTargets(controller.signal).then((result) => {
      if (!result || !Array.isArray(result.targets)) throw new Error('报销流程返回无效，请重试。')
      if (!controller.signal.aborted) setTargetResult({ targets: result.targets, defaultConnectionId: result.defaultConnectionId })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        const message = requestErrorMessage(cause, '报销流程加载失败，请重试。')
        setTargetResult((current) => current?.targets ? { ...current, error: message } : { error: message })
      }
    })
    return () => controller.abort()
  }, [revision])
  useEffect(() => {
    window.addEventListener('trada:feishu-identity-changed', reload)
    return () => window.removeEventListener('trada:feishu-identity-changed', reload)
  }, [reload])
  const enabledTargets = targets.filter((entry) => entry.enabled)
  const fallbackTarget = enabledTargets.find((entry) => entry.connectionId === targetResult?.defaultConnectionId) ?? enabledTargets[0]
  const explicitConnectionId = batch?.feishuRevision?.connectionId || batch?.feishu_target_connection_id || ''
  const connectionId = explicitConnectionId || (!batch ? fallbackTarget?.connectionId ?? '' : '')
  const target = explicitConnectionId
    ? targets.find((entry) => entry.connectionId === explicitConnectionId)
    : fallbackTarget
  const needsSync = Boolean(batch && !batch.feishuRevision && !explicitConnectionId && !loading && !error && fallbackTarget)
  const invalid = Boolean(!loading && !error && explicitConnectionId && (!target || !target.enabled || (batch?.feishu_target_approval_code && target.approvalCode !== batch.feishu_target_approval_code)))
  const expenseTypesKey = batchId && explicitConnectionId && target && !invalid && !readOnly
    ? JSON.stringify([explicitConnectionId, batch?.feishu_target_approval_code ?? '', target.connectionRevision ?? ''])
    : ''
  const cachedExpenseTypes = expenseTypesKey ? expenseTypesCache[expenseTypesKey] : undefined
  const shouldFetchExpenseTypes = Boolean(
    batchId
    && expenseTypesKey
    && (!cachedExpenseTypes || cachedExpenseTypes.revision !== revision),
  )
  useEffect(() => {
    if (!batchId || !expenseTypesKey || !shouldFetchExpenseTypes) return
    const controller = new AbortController()
    void (async () => {
      try {
        const result = await fetchBatchExpenseTypes(batchId, controller.signal)
        if (!controller.signal.aborted) {
          const labels = result.categoryOptions.map(({ label }) => label)
          setExpenseTypesCache((current) => ({ ...current, [expenseTypesKey]: { labels, revision } }))
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          const message = requestErrorMessage(cause, '费用类型加载失败，请重试。')
          setExpenseTypesCache((current) => {
            const existing = current[expenseTypesKey]
            if (existing && !existing.error && existing.labels.length > 0) {
              return { ...current, [expenseTypesKey]: { ...existing, revision } }
            }
            return { ...current, [expenseTypesKey]: { labels: [], error: message, revision } }
          })
        }
      }
    })()
    return () => controller.abort()
  }, [batchId, expenseTypesKey, revision, shouldFetchExpenseTypes])
  const currentExpenseTypes = cachedExpenseTypes
    ? { key: expenseTypesKey, labels: cachedExpenseTypes.labels, ...(cachedExpenseTypes.error ? { error: cachedExpenseTypes.error } : {}) }
    : undefined
  const label = target ? workflowTargetLabel(target)
    : loading ? '正在加载报销流程…'
      : error ? '报销流程加载失败'
        : explicitConnectionId ? '原报销流程已不可用' : '尚未配置报销流程'
  return { targets, target, fallbackTarget, connectionId, expenseTypes: currentExpenseTypes, label, invalid, needsSync, loading, error, reload, ready: !loading && !error && !invalid && !needsSync && Boolean(explicitConnectionId) && Boolean(target?.bound) }
}
