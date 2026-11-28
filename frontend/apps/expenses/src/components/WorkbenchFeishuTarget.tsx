import { requestErrorMessage } from '../errorMessage'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { useFeishuSettings } from '../../../../integrations/feishuIdentity'
import { type Batch } from '../api/client'
import { useWorkbenchFeishuTargets } from './useWorkbenchFeishuTargets'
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
    if (disabled || readOnly || batch?.feishuRevision || writing.current || !connectionId) return
    const batchId = batch?.id
    writing.current = true; setSaving(true); setSaveError('')
    try { await onChange(connectionId) }
    catch (cause) { if (mounted.current && (!batchId || currentBatchId.current === batchId)) setSaveError(requestErrorMessage(cause, '报销流程保存失败，请重试。')) }
    finally { writing.current = false; if (mounted.current) setSaving(false) }
  }
  const locked = readOnly || Boolean(batch?.feishuRevision)
  const activeTarget = state.target ?? state.fallbackTarget
  const identityMessage = activeTarget?.identityReason === 'shared_identity_unavailable' ? '飞书账号绑定暂不可用，请在左下角个人菜单「飞书账号」中查看状态；如有冲突请联系系统管理员核对。' : activeTarget?.verifyOwnIdentityAllowed ? '旧账号绑定需重新确认，请点击下方按钮重新绑定飞书账号；原管理员映射保持不变。' : activeTarget?.selfBindAllowed ? '请点击左下角个人头像菜单 →「飞书账号」或点击下方按钮完成绑定后重试。' : '该组织的飞书账号由系统管理员维护，请联系系统管理员核对。'
  const message = saveError || state.error || (state.invalid ? '原流程已停用或配置已变化，请确认更新为当前流程；票据仍保留。' : state.needsSync ? '当前草稿尚未绑定报销流程，请确认使用当前流程；票据仍保留。' : activeTarget && !activeTarget.bound ? identityMessage : '')
  const confirmTargetId = state.invalid ? (state.target?.enabled ? state.connectionId : state.fallbackTarget?.connectionId ?? '') : state.needsSync ? (state.fallbackTarget?.connectionId ?? '') : ''
  const showBindAction = !locked && Boolean(activeTarget?.enabled && !activeTarget.bound && (activeTarget.selfBindAllowed || activeTarget.verifyOwnIdentityAllowed))
  const showReloadAction = !locked && Boolean(state.error || saveError)
  const showConfirmAction = !locked && Boolean(confirmTargetId)
  const showStatus = saving || (!locked && Boolean(message))
  if (!showBindAction && !showReloadAction && !showConfirmAction && !showStatus) return null
  return <section className="workbench-feishu-target" aria-label="本次报销流程" aria-busy={saving || state.loading}>
    {showStatus ? <small className="workbench-feishu-target__status" role={saveError || state.error || state.invalid ? 'alert' : 'status'}>{saving ? '正在保存报销流程…' : message}</small> : null}
    {showBindAction && activeTarget ? <Button disabled={saving || disabled || !settings} onClick={() => settings?.open({ module: 'expenses', connectionId: activeTarget.connectionId, tenantKey: activeTarget.tenantKey })}>{activeTarget.identityReason === 'shared_identity_unavailable' ? '管理飞书账号' : activeTarget.verifyOwnIdentityAllowed ? '重新绑定' : '绑定飞书账号'}</Button> : null}
    {showReloadAction ? <Button disabled={saving} onClick={() => { setSaveError(''); state.reload() }}>刷新流程</Button> : null}
    {showConfirmAction ? <Button disabled={disabled || saving} onClick={() => void select(confirmTargetId)} loading={saving}>{state.invalid ? '确认使用更新后的流程' : '确认使用当前流程'}</Button> : null}
  </section>
}
