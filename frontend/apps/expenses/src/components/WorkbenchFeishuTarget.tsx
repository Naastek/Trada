import { requestErrorMessage } from '../errorMessage'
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
    if (disabled || readOnly || batch?.feishuRevision || writing.current || (!batch && !connectionId) || connectionId === state.connectionId && !state.invalid) return
    const batchId = batch?.id
    writing.current = true; setSaving(true); setSaveError('')
    try { await onChange(connectionId) }
    catch (cause) { if (mounted.current && (!batchId || currentBatchId.current === batchId)) setSaveError(requestErrorMessage(cause, '报销流程保存失败，请重试。')) }
    finally { writing.current = false; if (mounted.current) setSaving(false) }
  }
  const options = state.targets.filter((target) => target.enabled).map((target) => ({ value: target.connectionId, label: `${workflowTargetLabel(target)}${target.bound ? '' : '（未绑定）'}` }))
  if (state.connectionId && !options.some((option) => option.value === state.connectionId)) options.unshift({ value: state.connectionId, label: state.label })
  const locked = readOnly || Boolean(batch?.feishuRevision)
  const enabledTargets = state.targets.filter((target) => target.enabled)
  const singleTarget = !locked && !state.loading && !state.error && !state.invalid && enabledTargets.length === 1 && state.connectionId === enabledTargets[0]!.connectionId
  const identityMessage = state.target?.identityReason === 'shared_identity_unavailable' ? '飞书账号绑定暂不可用，请在左下角个人菜单「飞书账号」中查看状态；如有冲突请联系系统管理员核对。' : state.target?.verifyOwnIdentityAllowed ? '旧账号绑定需重新确认，请点击下方按钮重新绑定飞书账号；原管理员映射保持不变。' : state.target?.selfBindAllowed ? '请点击左下角个人头像菜单 →「飞书账号」或点击下方按钮完成绑定后重试。' : '该组织的飞书账号由系统管理员维护，请联系系统管理员核对。'
  const message = saveError || state.error || (state.invalid ? '原流程已停用或配置已变化，请重新选择并确认；票据仍保留。' : state.target && !state.target.bound ? identityMessage : '')
  return <section className="workbench-feishu-target" aria-label="本次报销流程" aria-busy={saving || state.loading}>
    <div className="workbench-feishu-target__selection">
      {locked || singleTarget ? <><strong>报销审批流程</strong><span>{state.label}</span></> : <SelectField ariaLabel="选择报销审批流程" label="报销审批流程" emptyLabel={state.loading ? '正在加载报销流程…' : state.connectionId ? '清空报销流程' : '请选择组织，审批流程'} disabled={disabled || saving || state.loading} options={options} sortOptions={false} value={state.connectionId} wrapOptionLabels onChange={(value) => void select(value)} />}
    </div>
    {state.target?.bound ? <span className="workbench-feishu-target__identity">申请人：{state.target.feishuUserName || '已绑定飞书账号'}</span> : null}
    {!locked && state.target?.enabled && !state.target.bound && (state.target.selfBindAllowed || state.target.verifyOwnIdentityAllowed) ? <Button disabled={saving || disabled || !settings} onClick={() => settings?.open({ module: 'expenses', connectionId: state.target!.connectionId, tenantKey: state.target!.tenantKey })}>{state.target.identityReason === 'shared_identity_unavailable' ? '管理飞书账号' : state.target.verifyOwnIdentityAllowed ? '重新绑定' : '绑定飞书账号'}</Button> : null}
    {!locked && (state.error || saveError) ? <Button disabled={saving} onClick={() => { setSaveError(''); state.reload() }}>刷新流程</Button> : null}
    {!locked && state.invalid && state.target?.enabled ? <Button disabled={disabled || saving} onClick={() => void select(state.connectionId)} loading={saving}>确认使用更新后的流程</Button> : null}
    {saving || !locked && message ? <small className="workbench-feishu-target__status" role={saveError || state.error || state.invalid ? 'alert' : 'status'}>{saving ? '正在保存报销流程…' : message}</small> : null}
  </section>
}
