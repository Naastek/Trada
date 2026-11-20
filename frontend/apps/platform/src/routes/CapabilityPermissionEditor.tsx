import { useCallback, useEffect, useRef, useState } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { requestErrorMessage, getCapabilities, setCapabilities, type AccountWithGrants, type CapabilityApp, type CapabilityResponse } from '../api'

export interface CapabilityEditorHandle { dirty: boolean; busy: boolean; save(): Promise<boolean>; discard(): boolean }
const same = (a: string[], b: string[]) => [...a].sort().join('|') === [...b].sort().join('|')
export function CapabilityPermissionEditor({ account, app, label, active, onChange }: {
  account: AccountWithGrants; app: CapabilityApp; label: string; active: boolean
  onChange(app: CapabilityApp, handle: CapabilityEditorHandle | null): void
}) {
  const [snapshot, setSnapshot] = useState<CapabilityResponse | null>(null)
  const [denied, setDenied] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const generation = useRef(0)
  const inFlight = useRef(false)
  const dirty = pending || Boolean(snapshot && !same(denied, snapshot.permissions.deniedKeys))
  const enabled = account.isPlatformAdmin || account.grants.some(grant => grant.moduleKey === app && grant.enabled)
  const locked = !snapshot || snapshot.permissions.locked || !enabled || account.status !== 'active'
  const reload = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    const current = ++generation.current
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await getCapabilities(account.id, app)
      if (current !== generation.current) return
      setSnapshot(result); setDenied(result.permissions.deniedKeys); setPending(false); setConfirmation('')
    } catch (cause) {
      if (current === generation.current) setError(requestErrorMessage(cause, '权限读取失败'))
    } finally { if (current === generation.current) { setBusy(false); inFlight.current = false } }
  }, [account.id, app])
  useEffect(() => () => { generation.current += 1; inFlight.current = false }, [])
  useEffect(() => { if (active && !snapshot && !error) void reload() }, [active, snapshot, error, reload])
  const save = useCallback(async () => {
    if (!dirty) return true
    if (locked || pending || inFlight.current || !snapshot) return false
    if (confirmation !== account.username) { setError(`请输入 ${account.username} 确认`); return false }
    inFlight.current = true; setBusy(true); setSaving(true); setError(''); setMessage('')
    const current = ++generation.current
    try {
      const saved = await setCapabilities(account.id, app, denied, snapshot.permissions.version)
      const verified = await getCapabilities(account.id, app)
      if (current !== generation.current) return false
      if (verified.permissions.version !== saved.permissions.version || !same(verified.permissions.deniedKeys, denied)) {
        setSnapshot(verified); setDenied(verified.permissions.deniedKeys); setConfirmation('')
        setError('权限已被其他管理员修改，已读取最新设置，请重新核对。')
        return false
      }
      setSnapshot(verified); setDenied(verified.permissions.deniedKeys); setConfirmation(''); setMessage('权限已保存并核对'); return true
    } catch (cause) {
      if (current === generation.current) { setPending(true); setError(`${requestErrorMessage(cause, '保存失败')}；请重新读取实际权限后再操作。`) }
      return false
    } finally { if (current === generation.current) { inFlight.current = false; setBusy(false); setSaving(false) } }
  }, [account.id, account.username, app, confirmation, denied, dirty, locked, pending, snapshot])
  const discard = useCallback(() => {
    if (pending || inFlight.current) return false
    if (snapshot) setDenied(snapshot.permissions.deniedKeys)
    setConfirmation(''); setError(''); setMessage(''); return true
  }, [pending, snapshot])
  useEffect(() => { onChange(app, { dirty, busy: saving, save, discard }) }, [app, saving, dirty, discard, onChange, save])
  useEffect(() => () => onChange(app, null), [app, onChange])
  const state = snapshot?.permissions
  const effective = new Set(state?.locked ? state.effectivePermissionKeys : state?.defaultPermissionKeys.filter(key => !denied.includes(key)))
  for (let pass = 0; pass < (state?.catalog.length ?? 0); pass += 1) {
    for (const item of state?.catalog ?? []) if (!state?.locked && item.requires?.some(key => !effective.has(key))) effective.delete(item.key)
  }
  return <section hidden={!active} className="permission-module-card" aria-label={`${label} 模块`}>
    <h4>{label} 功能权限{dirty ? '（待保存）' : ''}</h4>
    <p>{account.isPlatformAdmin ? '管理员（由 PassAuth 派生）' : '普通用户（由 PassAuth 派生）'}</p>
    {busy ? <LoadingState message="正在读取或保存权限…" /> : null}
    {error ? <ErrorState message={error} /> : null}
    {message ? <SuccessState message={message} /> : null}
    {state ? <>
      <p>{snapshot.accessStatus.blockingReason}</p>
      <p className="summary-copy">默认保留原有能力。勾选权限仍受 App 开通状态、账号状态及原有数据范围限制。</p>
      {!enabled || account.status !== 'active' || account.mustChangePassword ? <p className="permission-lock-note">当前账号不可使用此 App；已保存的功能设置会保留。</p> : null}
      <div className="page-permission-groups">{[...new Set(state.catalog.map(item => item.group))].map(group => <fieldset key={group} className="page-permission-group" disabled={locked || busy || pending}>
        <legend>{group}</legend>
        {state.catalog.filter(item => item.group === group).map(item => <Checkbox key={item.key}
          checked={state.locked ? effective.has(item.key) : !item.adminOnly && !denied.includes(item.key)} disabled={item.adminOnly}
          onCheckedChange={checked => { setDenied(current => checked ? current.filter(key => key !== item.key) : [...current, item.key]); setMessage('') }}>
          {item.label}{item.adminOnly ? '（仅平台管理员）' : !denied.includes(item.key) && !effective.has(item.key) ? `（还需：${item.requires?.filter(key => !effective.has(key)).map(key => state.catalog.find(entry => entry.key === key)?.label).join('、')}）` : ''}
        </Checkbox>)}
      </fieldset>)}</div>
      <div className="permission-save-row">
        <input className="passauth-text-input" aria-label={`输入 ${account.username} 确认${label}`} placeholder={`输入 ${account.username} 确认`} value={confirmation} disabled={locked || busy || pending} onChange={event => setConfirmation(event.target.value)} />
        <Button disabled={locked || busy || pending || !dirty || confirmation !== account.username} onClick={() => void save()}>保存{label}权限</Button>
        {dirty ? <Button disabled={busy || pending} onClick={discard}>放弃此 App 修改</Button> : null}
      </div>
    </> : null}
    <Button disabled={busy} onClick={() => void reload()} title="读取已保存设置，替换此 App 草稿">重新读取实际权限</Button>
  </section>
}
