import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type ModuleKey } from '@trada/shared/moduleAccess'
import { groupAppSwitchOptions } from '@trada/ui/appSwitch'
import { Checkbox } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { ErrorState, SuccessState } from '@trada/ui/states'
import { getBusinessPermissions, getModuleAccessStatus, listAccounts, PassAuthApiError, setModuleGrant, type AccountWithGrants, type ModuleAccessStatusResponse } from '../api'
import { MODULE_OPTIONS } from './accountPermissionModel'

type GrantDraft = Record<ModuleKey, boolean>
type GrantResult = '已保存并核对' | '结果待核对' | '尚未执行'
const BUSINESS_PROFILE_KEYS = new Set<ModuleKey>(['formdesk', 'stoka', 'seal', 'richer'])

function grantValues(account: AccountWithGrants): GrantDraft {
  return Object.fromEntries(MODULE_OPTIONS.map(({ key }) => [
    key,
    account.isPlatformAdmin || account.grants.some((grant) => grant.moduleKey === key && grant.enabled),
  ])) as GrantDraft
}

function changedKeys(saved: GrantDraft, draft: GrantDraft) {
  return MODULE_OPTIONS.map(({ key }) => key).filter((key) => saved[key] !== draft[key])
}

export interface AccountAccessSectionsProps {
  account: AccountWithGrants
  selectedModule?: ModuleKey
  businessDirtyModules: ReadonlySet<ModuleKey>
  onAccountVerified: (account: AccountWithGrants) => void
  onBusyChange: (busy: boolean) => void
  onDirtyChange: (dirty: boolean) => void
  onDraftRevocationsChange: (keys: ReadonlySet<ModuleKey>) => void
  onDiscardBusinessModule: (key: ModuleKey) => boolean
  onRegisterSaveHandler: (handler: (() => Promise<boolean>) | null) => void
}

export function AccountAccessSections({
  account,
  selectedModule,
  businessDirtyModules,
  onAccountVerified,
  onBusyChange,
  onDirtyChange,
  onDraftRevocationsChange,
  onDiscardBusinessModule,
  onRegisterSaveHandler,
}: AccountAccessSectionsProps) {
  const [saved, setSaved] = useState<GrantDraft>(() => grantValues(account))
  const [draft, setDraft] = useState<GrantDraft>(() => grantValues(account))
  const [access, setAccess] = useState<ModuleAccessStatusResponse | null>(null)
  const [results, setResults] = useState<Partial<Record<ModuleKey, GrantResult>>>({})
  const [pendingKey, setPendingKey] = useState<ModuleKey | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const saveInFlight = useRef(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const dirtyKeys = useMemo(() => changedKeys(saved, draft), [saved, draft])
  const grouped = useMemo(() => groupAppSwitchOptions(MODULE_OPTIONS), [])

  useEffect(() => {
    let current = true
    void getModuleAccessStatus(account.id).then((value) => {
      if (current) setAccess(value)
    }).catch((error: unknown) => {
      if (current) setMessage(error instanceof Error ? error.message : '进入状态暂不可用')
    })
    return () => { current = false }
  }, [account.id])

  useEffect(() => onDirtyChange(dirtyKeys.length > 0 || pendingKey !== null), [dirtyKeys.length, onDirtyChange, pendingKey])
  useEffect(() => onDraftRevocationsChange(new Set(dirtyKeys.filter((key) => !draft[key]))), [dirtyKeys, draft, onDraftRevocationsChange])
  useEffect(() => onBusyChange(busy), [busy, onBusyChange])

  const readBack = useCallback(async (key: ModuleKey, expected: boolean) => {
    const [accountResponse, accessResponse] = await Promise.all([listAccounts(), getModuleAccessStatus(account.id, key)])
    const actualAccount = accountResponse.accounts.find((candidate) => candidate.id === account.id)
    if (!actualAccount || grantValues(actualAccount)[key] !== expected) throw new Error('结果待核对：开通状态尚未与请求一致')
    setAccess(current => ({ ...current, ...accessResponse }))
    setSaved((current) => ({ ...current, [key]: expected }))
    onAccountVerified(actualAccount)
    if (expected && BUSINESS_PROFILE_KEYS.has(key)) {
      const permissions = await getBusinessPermissions(account.id, key as keyof import('../api').BusinessPermissions)
      const result = permissions[key as keyof typeof permissions]
      if (!result.ok || !result.data.profile || result.data.profile.authUserId !== account.id) {
        throw new Error('开通已保存，模块资料待核对；请先重新核对，再配置业务角色')
      }
    }
    setResults((current) => ({ ...current, [key]: '已保存并核对' }))
    setPendingKey(null)
  }, [account.id, onAccountVerified])

  const save = useCallback(async (only?: ModuleKey) => {
    if (saveInFlight.current || pendingKey || account.isPlatformAdmin) return false
    if (dirtyKeys.length === 0) return true
    const accountId = account.id
    const keys = dirtyKeys.filter((key) => !only || key === only)
    const plan = [...keys.filter((key) => draft[key]), ...keys.filter((key) => !draft[key])]
    const nextResults = Object.fromEntries(plan.map((key) => [key, '尚未执行'])) as Partial<Record<ModuleKey, GrantResult>>
    setResults(nextResults)
    setMessage('')
    saveInFlight.current = true
    setBusy(true)
    try {
      for (const key of plan) {
        const expected = draft[key]
        const label = MODULE_OPTIONS.find((option) => option.key === key)?.label ?? key
        if (!expected) {
          const discarding = businessDirtyModules.has(key)
          const agreed = await confirm({
            title: `收回 ${label} 开通`,
            message: discarding ? `该 App 有未保存的业务权限。收回将放弃这部分草稿。` : `收回后，${account.username} 将不能进入 ${label}。`,
            requiredText: account.username,
            confirmLabel: discarding ? '放弃草稿并收回' : '确认收回',
            confirmVariant: 'danger',
          })
          if (!agreed) return false
          if (discarding && !onDiscardBusinessModule(key)) {
            setMessage('该 App 的上次业务权限修改结果待核对；请先在业务权限中重新读取实际权限。')
            return false
          }
        }
        try {
          await setModuleGrant(accountId, key, expected, expected ? undefined : account.username)
        } catch (error) {
          if (!(error instanceof PassAuthApiError) || error.committed !== false || error.retryable !== true) {
            setPendingKey(key)
            setResults((current) => ({ ...current, [key]: '结果待核对' }))
          }
          setMessage(error instanceof Error ? error.message : '开通状态保存失败')
          return false
        }
        try {
          await readBack(key, expected)
        } catch (error) {
          setPendingKey(key)
          setResults((current) => ({ ...current, [key]: '结果待核对' }))
          setMessage(error instanceof Error ? error.message : '结果待核对')
          return false
        }
      }
      setMessage('开通状态已保存并核对')
      return true
    } finally {
      saveInFlight.current = false
      setBusy(false)
    }
  }, [account.id, account.isPlatformAdmin, account.username, businessDirtyModules, confirm, dirtyKeys, draft, onDiscardBusinessModule, pendingKey, readBack])

  useEffect(() => {
    onRegisterSaveHandler(save)
    return () => onRegisterSaveHandler(null)
  }, [onRegisterSaveHandler, save])

  async function recheck() {
    if (!pendingKey || saveInFlight.current) return
    saveInFlight.current = true
    setBusy(true)
    try {
      await readBack(pendingKey, draft[pendingKey])
      setMessage('已重新核对开通状态')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '结果待核对')
    } finally {
      saveInFlight.current = false
      setBusy(false)
    }
  }

  return <section className="detail-section account-access-section" aria-label="App 开通">
    {account.isPlatformAdmin ? <p className="summary-copy">平台管理员始终开通全部 App。</p> : (
      <>
        <div hidden={Boolean(selectedModule)} className="account-access-actions">
          <Button disabled={busy || pendingKey !== null} onClick={() => setDraft(Object.fromEntries(MODULE_OPTIONS.map(({ key }) => [key, true])) as GrantDraft)}>全选</Button>
          <Button disabled={busy || pendingKey !== null} onClick={() => setDraft(Object.fromEntries(MODULE_OPTIONS.map(({ key }) => [key, false])) as GrantDraft)}>清空</Button>
        </div>
        {grouped.filter((group) => !selectedModule || group.options.some((option) => option.key === selectedModule)).map((group) => <div className="account-access-group" key={group.key}>
          <h3>{group.label}</h3>
          <div className="account-access-grid">{group.options.filter((option) => !selectedModule || option.key === selectedModule).map((option) => {
            const state = access?.[option.key as ModuleKey]
            const result = results[option.key as ModuleKey]
            return <div className="account-access-row" key={option.key}>
              <Checkbox
                ariaLabel={option.label}
                checked={draft[option.key as ModuleKey]}
                disabled={busy || pendingKey !== null}
                onCheckedChange={(checked) => setDraft((current) => ({ ...current, [option.key]: checked }))}
              >{option.label}</Checkbox>
              <span className="account-access-state">{result ?? (draft[option.key as ModuleKey] !== saved[option.key as ModuleKey] ? '待保存' : state?.blockingReason ?? (state?.canOpen ? '可进入' : '待检查'))}</span>
            </div>
          })}</div>
        </div>)}
        <div className="account-access-actions">
          <Button disabled={busy || pendingKey !== null || (selectedModule ? !dirtyKeys.includes(selectedModule) : dirtyKeys.length === 0)} variant="primary" onClick={() => void save(selectedModule)} loading={busy && pendingKey === null}>保存开通</Button>
          <Button disabled={busy || pendingKey !== null || (selectedModule ? !dirtyKeys.includes(selectedModule) : dirtyKeys.length === 0)} onClick={() => { setDraft(current => selectedModule ? { ...current, [selectedModule]: saved[selectedModule] } : saved); setResults({}); setMessage('') }}>放弃修改</Button>
          {pendingKey ? <Button disabled={busy} onClick={() => void recheck()}>重新核对</Button> : null}
        </div>
        {message ? message.startsWith('已') || message.startsWith('开通状态已')
          ? <SuccessState message={message} /> : <ErrorState message={message} /> : null}
      </>
    )}
    {confirmDialog}
  </section>
}
