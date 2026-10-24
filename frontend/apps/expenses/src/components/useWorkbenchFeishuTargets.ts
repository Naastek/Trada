import { useCallback, useEffect, useState } from 'react'
import { fetchFeishuTargets, type Batch, type FeishuTarget } from '../api/client'

export function workflowTargetLabel(target: FeishuTarget) { return `${target.connectionName}，${target.approvalName || '未命名审批流程'}` }

export function useWorkbenchFeishuTargets(batch?: Batch) {
  const [targets, setTargets] = useState<FeishuTarget[]>([])
  const [loading, setLoading] = useState(true)
  const [defaultConnectionId, setDefaultConnectionId] = useState('')
  const [error, setError] = useState('')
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
  const label = target ? workflowTargetLabel(target) : connectionId ? '原报销流程已不可用' : '尚未选择报销流程'
  return { targets, target, connectionId, label, defaultConnectionId, invalid, loading, error, reload, ready: !loading && !error && !invalid && Boolean(target?.bound) }
}
