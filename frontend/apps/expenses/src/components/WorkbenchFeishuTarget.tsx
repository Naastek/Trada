import { useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { useFeishuSettings } from '../../../../integrations/feishuIdentity'
import { type Batch } from '../api/client'
import { useWorkbenchFeishuTargets, workflowTargetLabel } from './useWorkbenchFeishuTargets'
import './WorkbenchFeishuTarget.css'

type TargetState = ReturnType<typeof useWorkbenchFeishuTargets>
export function WorkbenchFeishuTarget({ batch, disabled, readOnly, state, onChange }: {
  batch?: Batch; disabled: boolean; readOnly: boolean; state: TargetState; onChange: (connectionId: string) => Promise<void>
}) {
  const settings = useFeishuSettings()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const writing = useRef(false)
  const mounted = useRef(true)
  const currentBatchId = useRef(batch?.id)
  useEffect(() => { currentBatchId.current = batch?.id }, [batch?.id])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setSaveError('') }, [batch?.id])
  async function select(connectionId: string) {
    if (disabled || readOnly || batch?.feishuRevision || writing.current || !connectionId || connectionId === state.connectionId && !state.invalid) return
    const batchId = batch?.id
    writing.current = true; setSaving(true); setSaveError('')
    try { await onChange(connectionId) }
    catch (cause) { if (mounted.current && (!batchId || currentBatchId.current === batchId)) setSaveError(cause instanceof Error ? cause.message : '报销流程保存失败，请重试。') }
    finally { writing.current = false; if (mounted.current) setSaving(false) }
  }
  const options = state.targets.filter((target) => target.enabled).map((target) => ({ value: target.connectionId, label: `${workflowTargetLabel(target)}${target.bound ? '' : '（需授权）'}` }))
  if (state.connectionId && !options.some((option) => option.value === state.connectionId)) options.unshift({ value: state.connectionId, label: state.label })
  const locked = readOnly || Boolean(batch?.feishuRevision)
  const message = saveError || state.error || (state.invalid ? '原流程已停用或配置已变化，请重新选择并确认；票据仍保留。' : !state.connectionId ? '请明确选择本次报销的组织和审批流程。' : !state.target?.bound ? '此组织尚未授权，完成授权后可继续核对。' : '已随本批次保存，修改默认流程不会改变本批次。')
  return <section className="workbench-feishu-target" aria-label="本次报销流程" aria-busy={saving || state.loading}>
    <div className="workbench-feishu-target__selection">
      {locked ? <><strong>报销流程</strong><span>{state.label}</span></> : <SelectField ariaLabel="选择报销流程" label="报销流程" emptyLabel={state.loading ? '正在加载报销流程…' : '请选择组织，审批流程'} disabled={disabled || saving || state.loading} options={options} required sortOptions={false} value={state.connectionId} wrapOptionLabels onChange={(value) => void select(value)} />}
    </div>
    {state.target?.bound ? <span className="workbench-feishu-target__identity">申请人：{state.target.feishuUserName || '已连接的飞书账号'}，飞书已连接{state.connectionId === state.defaultConnectionId ? '，个人默认流程' : ''}</span> : null}
    {!locked && state.target?.enabled && !state.target.bound && state.target.selfBindAllowed ? <Button disabled={saving || disabled || !settings} onClick={() => settings?.open({ module: 'expenses', connectionId: state.target!.connectionId, tenantKey: state.target!.tenantKey })}>授权飞书账号</Button> : null}
    {!locked && state.target && !state.target.bound && !state.target.selfBindAllowed ? <span>请联系管理员匹配该组织的账号</span> : null}
    {!locked && (state.error || saveError) ? <Button disabled={saving} onClick={() => { setSaveError(''); state.reload() }}>刷新流程</Button> : null}
    {!locked && state.invalid && state.target?.enabled ? <Button disabled={disabled || saving} onClick={() => void select(state.connectionId)}>确认使用更新后的流程</Button> : null}
    <small className="workbench-feishu-target__status" role={saveError || state.error || state.invalid ? 'alert' : 'status'}>{saving ? '正在保存报销流程…' : locked ? batch?.feishuRevision ? '沿原审批重新提交，组织和流程不可更换。' : '已提交审批的流程记录。' : message}</small>
  </section>
}
