import { getBusinessPermissions, requestErrorMessage, setFormDeskPhone } from '../api'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useCallback, useEffect, useRef, useState } from "react"
import { evaluatePassword } from "@trada/shared/passwordPolicy"
import type { ModuleKey } from "@trada/shared/moduleAccess"
import { Button } from "@trada/ui/controls"
import { Checkbox } from "@trada/ui/checkbox"
import { SelectField } from "@trada/ui/form"
import { Modal, ModalActions } from "@trada/ui/surfaces"
import type { AccountStatus, AccountType, AccountWithGrants, BusinessPermissions } from "../api"
import { PasswordStrength } from "../components/PasswordStrength"
import { ToastMessage } from "../components/Toast"
import { BusinessPermissionPanel } from "./BusinessPermissionPanel"
import { MODULE_OPTIONS } from "./accountPermissionModel"
import { AccountAccessSections } from "./AccountAccessSections"
import { accountDisplayName, accountStatusLabel } from "./idManagerPresentation"

function accountTypeFromAccount(account: AccountWithGrants): AccountType {
  return account.isPlatformAdmin ? 'platform_admin' : 'standard'
}

export type AccountDetailSection = 'profile' | 'modules' | 'business'

const DETAIL_SECTIONS: Array<{ value: AccountDetailSection; label: string }> = [
  { value: 'profile', label: '基本信息' },
  { value: 'modules', label: 'App 开通' },
  { value: 'business', label: '业务权限' },
]

interface AccountDetailPanelProps {
  account: AccountWithGrants | null
  section: AccountDetailSection
  permissionApp?: ModuleKey
  onPermissionAppChange: (key: ModuleKey | undefined) => void
  isCurrentAccount: boolean
  onAccountVerified: (account: AccountWithGrants) => void
  onClose: () => void
  onSectionChange: (section: AccountDetailSection) => void
  onDirtyChange: (dirty: boolean) => void
  onPasswordReset: (
    accountId: string,
    newPassword: string,
    confirmation: string,
    mustChangePassword: boolean,
  ) => Promise<void>
  onProfileChange: (
    account: AccountWithGrants,
    displayName: string,
    accountType: AccountType,
    confirmation?: string,
  ) => Promise<void>
  onRegisterSaveHandler: (handler: (() => Promise<boolean>) | null) => void
  onRoleSnapshot: (accountId: string, permissions: BusinessPermissions) => void
  onStatusChange: (account: AccountWithGrants, status: AccountStatus, confirmation: string) => Promise<void>
}

export function AccountDetailPanel({
  account,
  section,
  isCurrentAccount,
  onAccountVerified,
  onClose,
  onSectionChange,
  onDirtyChange,
  permissionApp,
  onPermissionAppChange,
  onPasswordReset,
  onProfileChange,
  onRegisterSaveHandler,
  onRoleSnapshot,
  onStatusChange,
}: AccountDetailPanelProps) {
  const [draftDisplayName, setDraftDisplayName] = useState('')
  const [savedOperatorPhone, setSavedOperatorPhone] = useState('')
  const [draftOperatorPhone, setDraftOperatorPhone] = useState('')
  const [operatorPhoneLoading, setOperatorPhoneLoading] = useState(false)
  const [operatorPhoneUnavailable, setOperatorPhoneUnavailable] = useState(false)
  const [draftAccountType, setDraftAccountType] = useState<AccountType>('standard')
  const [draftStatus, setDraftStatus] = useState<AccountStatus>('active')
  const [sharedConfirmation, setSharedConfirmation] = useState('')
  const [sharedMessage, setSharedMessage] = useState('')
  const [resetOpen, setResetOpen] = useState(false)
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [requirePasswordChange, setRequirePasswordChange] = useState(true)
  const [resetConfirmation, setResetConfirmation] = useState('')
  const [resetMessage, setResetMessage] = useState('')
  const [isSavingShared, setIsSavingShared] = useState(false)
  const [isResetting, setIsResetting] = useState(false)
  const [businessPermissionDirty, setBusinessPermissionDirty] = useState(false)
  const [businessPermissionSaving, setBusinessPermissionSaving] = useState(false)
  const [businessDirtyModules, setBusinessDirtyModules] = useState<ReadonlySet<ModuleKey>>(() => new Set())
  const [moduleRevocationKeys, setModuleRevocationKeys] = useState<ReadonlySet<ModuleKey>>(() => new Set())
  const [moduleDirty, setModuleDirty] = useState(false)
  const [moduleSaving, setModuleSaving] = useState(false)
  const previousAccountRef = useRef<AccountWithGrants | null>(null)
  const businessSaveHandlerRef = useRef<(() => Promise<boolean>) | null>(null)
  const updateModuleRevocations = useCallback((next: ReadonlySet<ModuleKey>) => {
    setModuleRevocationKeys((current) =>
      current.size === next.size && [...current].every((key) => next.has(key)) ? current : next,
    )
  }, [])
  const moduleSaveHandlerRef = useRef<(() => Promise<boolean>) | null>(null)
  const businessDiscardRef = useRef<((key: ModuleKey) => boolean) | null>(null)
  const onCloseRef = useRef(onClose)
  const accountDetailOpen = account !== null

  useEffect(() => {
    onCloseRef.current = () => {
      if (!isSavingShared && !businessPermissionSaving && !moduleSaving) onClose()
    }
  }, [onClose, isSavingShared, businessPermissionSaving, moduleSaving])

  useEffect(() => {
    if (!account) {
      previousAccountRef.current = null
      setDraftDisplayName('')
      setDraftAccountType('standard')
      setDraftStatus('active')
      setSharedConfirmation('')
      setSharedMessage('')
      return
    }

    const previous = previousAccountRef.current
    const isNewAccount = previous?.id !== account.id
    previousAccountRef.current = account

    setDraftDisplayName((current) => isNewAccount || current.trim() === accountDisplayName(previous!) ? accountDisplayName(account) : current)
    setDraftAccountType((current) => isNewAccount || current === accountTypeFromAccount(previous!) ? accountTypeFromAccount(account) : current)
    setDraftStatus((current) => isNewAccount || current === previous!.status ? account.status : current)

    if (isNewAccount) {
      setResetOpen(false)
      setTemporaryPassword('')
      setRequirePasswordChange(true)
      setResetConfirmation('')
      setResetMessage('')
      setSharedConfirmation('')
      setSharedMessage('')
    }
  }, [account])

  const hasFormDeskAccess = Boolean(
    account && (account.isPlatformAdmin || account.grants.some((grant) => grant.moduleKey === 'formdesk' && grant.enabled)),
  )

  useEffect(() => {
    if (!account || !hasFormDeskAccess) {
      setSavedOperatorPhone('')
      setDraftOperatorPhone('')
      setOperatorPhoneLoading(false)
      setOperatorPhoneUnavailable(false)
      return
    }

    let active = true
    setOperatorPhoneLoading(true)
    setOperatorPhoneUnavailable(false)

    void getBusinessPermissions(account.id, 'formdesk')
      .then((response) => {
        if (!active) return
        const formdesk = response.formdesk
        if (formdesk?.ok && formdesk.data.profile) {
          const phone = (formdesk.data.profile.phone ?? '').trim()
          setSavedOperatorPhone(phone)
          setDraftOperatorPhone(phone)
          setOperatorPhoneUnavailable(false)
        } else {
          setSavedOperatorPhone('')
          setDraftOperatorPhone('')
          setOperatorPhoneUnavailable(true)
        }
      })
      .catch(() => {
        if (!active) return
        setSavedOperatorPhone('')
        setDraftOperatorPhone('')
        setOperatorPhoneUnavailable(true)
      })
      .finally(() => {
        if (active) setOperatorPhoneLoading(false)
      })

    return () => {
      active = false
    }
  }, [account?.id, hasFormDeskAccess])

  const hasDisplayNameChange = Boolean(account && draftDisplayName.trim() !== accountDisplayName(account))
  const hasOperatorPhoneChange = Boolean(
    account &&
      hasFormDeskAccess &&
      !operatorPhoneLoading &&
      !operatorPhoneUnavailable &&
      draftOperatorPhone.trim() !== savedOperatorPhone,
  )
  const hasAccountTypeChange = Boolean(account && draftAccountType !== accountTypeFromAccount(account))
  const hasStatusChange = Boolean(account && !isCurrentAccount && draftStatus !== account.status)
  const hasSharedChanges = hasStatusChange || hasDisplayNameChange || hasAccountTypeChange || hasOperatorPhoneChange
  const requiresSharedConfirmation = Boolean(account && (hasStatusChange || hasAccountTypeChange))

  useEffect(() => {
    onDirtyChange(hasSharedChanges || businessPermissionDirty || moduleDirty)
  }, [businessPermissionDirty, hasSharedChanges, moduleDirty, onDirtyChange])

  const submitSharedChanges = useCallback(async () => {
    if (!account) return false

    const statusChanged = !isCurrentAccount && draftStatus !== account.status
    const displayNameChanged = draftDisplayName.trim() !== accountDisplayName(account)
    const operatorPhoneChanged =
      hasFormDeskAccess &&
      !operatorPhoneLoading &&
      !operatorPhoneUnavailable &&
      draftOperatorPhone.trim() !== savedOperatorPhone
    const accountTypeChanged = draftAccountType !== accountTypeFromAccount(account)
    const profileChanged = displayNameChanged || accountTypeChanged
    const needsConfirmation = statusChanged || accountTypeChanged

    if (!statusChanged && !profileChanged && !operatorPhoneChanged) {
      setSharedMessage('没有未保存的账号设置')
      return true
    }

    if (needsConfirmation && sharedConfirmation !== account.username) {
      setSharedMessage(`请输入 ${account.username} 确认账号设置变更`)
      return false
    }

    setIsSavingShared(true)
    setSharedMessage('')

    try {
      if (profileChanged) {
        await onProfileChange(
          account,
          draftDisplayName.trim(),
          draftAccountType,
          accountTypeChanged ? sharedConfirmation : undefined,
        )
      }

      if (operatorPhoneChanged) {
        const result = await setFormDeskPhone(account.id, draftOperatorPhone.trim())
        const nextPhone = (result.profile.phone ?? '').trim()
        setSavedOperatorPhone(nextPhone)
        setDraftOperatorPhone(nextPhone)
      }

      if (statusChanged) {
        await onStatusChange(account, draftStatus, sharedConfirmation)
      }

      setSharedConfirmation('')
      setSharedMessage('账号设置已保存')
      return true
    } catch (error) {
      setSharedMessage(requestErrorMessage(error, '账号设置保存失败'))
      return false
    } finally {
      setIsSavingShared(false)
    }
  }, [
    account,
    draftAccountType,
    draftDisplayName,
    draftOperatorPhone,
    draftStatus,
    hasFormDeskAccess,
    isCurrentAccount,
    onProfileChange,
    onStatusChange,
    operatorPhoneLoading,
    operatorPhoneUnavailable,
    savedOperatorPhone,
    sharedConfirmation,
  ])

  const registerBusinessSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
    businessSaveHandlerRef.current = handler
  }, [])

  const registerModuleSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
    moduleSaveHandlerRef.current = handler
  }, [])

  const registerBusinessDiscard = useCallback((handler: ((key: ModuleKey) => boolean) | null) => {
    businessDiscardRef.current = handler
  }, [])

  const submitAllChanges = useCallback(async () => {
    if ((hasAccountTypeChange || hasStatusChange) && (businessPermissionDirty || moduleDirty)) {
      setSharedMessage('请先保存或放弃 App 开通与业务权限修改，再单独保存账号类型或状态。')
      return false
    }
    if ([...moduleRevocationKeys].some((key) => businessDirtyModules.has(key))) {
      setSharedMessage('待收回的 App 有未保存业务权限。请先在「App 开通」保存撤权并确认放弃该 App 草稿，再保存其他修改。')
      return false
    }
    if (businessPermissionDirty) {
      const businessSaved = await businessSaveHandlerRef.current?.()
      if (!businessSaved) return false
    }
    if (moduleDirty && !await moduleSaveHandlerRef.current?.()) return false
    if (hasSharedChanges && !await submitSharedChanges()) return false
    return true
  }, [businessDirtyModules, businessPermissionDirty, hasAccountTypeChange, hasSharedChanges, hasStatusChange, moduleDirty, moduleRevocationKeys, submitSharedChanges])

  useEffect(() => {
    onRegisterSaveHandler(submitAllChanges)

    return () => onRegisterSaveHandler(null)
  }, [onRegisterSaveHandler, submitAllChanges])

  if (!account) {
    return null
  }

  const activeAccount = account
  const activeAccountDisplayName = accountDisplayName(activeAccount)
  const canReset = evaluatePassword(temporaryPassword).accepted && resetConfirmation === activeAccount.username && !isResetting
  const canSaveAny =
    (hasSharedChanges || businessPermissionDirty || moduleDirty) &&
    !isSavingShared &&
    !businessPermissionSaving &&
    !moduleSaving &&
    (!requiresSharedConfirmation || sharedConfirmation === activeAccount.username)

  async function submitPasswordReset() {
    setIsResetting(true)
    setResetMessage('')

    try {
      await onPasswordReset(
        activeAccount.id,
        temporaryPassword,
        resetConfirmation,
        requirePasswordChange,
      )
      setResetMessage('密码重置完成')
      setTemporaryPassword('')
      setRequirePasswordChange(true)
      setResetConfirmation('')
    } catch (error) {
      setResetMessage(requestErrorMessage(error, '密码重置失败'))
    } finally {
      setIsResetting(false)
    }
  }

  return (
    <Modal
      className="account-detail-dialog"
      closeOnBackdrop={!isSavingShared && !businessPermissionSaving}
      closeOnEscape={!isSavingShared && !businessPermissionSaving && !moduleSaving}
      hideCloseButton={isSavingShared || businessPermissionSaving || moduleSaving}
      open={accountDetailOpen}
      title={`账号设置：${activeAccountDisplayName}（${activeAccount.username}）`}
      onClose={() => onCloseRef.current()}
    >
      <ScrollArea className="account-detail-tabs-scroll-area" viewportClassName="account-detail-tabs"  viewportProps={{ "role": "tablist", "aria-label": "账号设置分段" }}>
        {DETAIL_SECTIONS.map((option, index) => <Button
          aria-selected={section === option.value}
          key={option.value}
          role="tab"
          tabIndex={section === option.value ? 0 : -1}
          variant={section === option.value ? 'primary' : 'secondary'}
          onClick={() => onSectionChange(option.value)}
          onKeyDown={(event) => {
            const next = event.key === 'ArrowRight' ? (index + 1) % DETAIL_SECTIONS.length
              : event.key === 'ArrowLeft' ? (index - 1 + DETAIL_SECTIONS.length) % DETAIL_SECTIONS.length : null
            if (next === null) return
            event.preventDefault()
            onSectionChange(DETAIL_SECTIONS[next].value)
          }}
        >{option.label}</Button>)}
      </ScrollArea>
      <ScrollArea className="account-detail-dialog-body-scroll-area" viewportClassName="account-detail-dialog-body" >
        <div hidden={section !== 'profile'}>
          <section className="detail-section account-overview-section" aria-labelledby="account-summary-title">
            <div className="panel-heading">
              <div className="panel-title-row">
                <h3 id="account-summary-title">账号摘要</h3>
              </div>
            </div>
            <dl className="field-list account-overview-list">
              <div>
                <dt>显示名</dt>
                <dd>{activeAccountDisplayName}</dd>
              </div>
              <div>
                <dt>用户名</dt>
                <dd>{activeAccount.username}</dd>
              </div>
              <div>
                <dt>账号类型</dt>
                <dd>{activeAccount.isPlatformAdmin ? '平台管理员' : '普通账号'}</dd>
              </div>
              <div>
                <dt>认证用户 ID</dt>
                <dd>{activeAccount.id}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>
                  <span className={`status-pill status-${activeAccount.status}`}>
                    {accountStatusLabel(activeAccount.status)}
                  </span>
                </dd>
              </div>
              <div>
                <dt>密码状态</dt>
                <dd>{activeAccount.mustChangePassword ? '需用户修改密码' : '可直接登录'}</dd>
              </div>
              {hasFormDeskAccess && !operatorPhoneUnavailable ? (
                <div>
                  <dt>负责人联系电话</dt>
                  <dd>{operatorPhoneLoading ? '读取中…' : savedOperatorPhone || '未设置'}</dd>
                </div>
              ) : null}
            </dl>

            <div className="shared-profile-grid">
              <label className="passauth-field">
                显示名
                <input
                  className="passauth-text-input"
                  value={draftDisplayName}
                  onChange={(event) => setDraftDisplayName(event.target.value)}
                />
              </label>
              <SelectField ariaLabel="账号类型" label="账号类型" options={[{ value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]} sortOptions={false} value={draftAccountType} onChange={(value) => setDraftAccountType(value as AccountType)} />
              {hasFormDeskAccess && !operatorPhoneUnavailable ? (
                <label className="passauth-field">
                  负责人联系电话
                  <input
                    className="passauth-text-input"
                    disabled={operatorPhoneLoading}
                    maxLength={40}
                    placeholder="用于制单台提货单底栏"
                    value={draftOperatorPhone}
                    onChange={(event) => setDraftOperatorPhone(event.target.value)}
                  />
                </label>
              ) : null}
            </div>

            {isCurrentAccount ? (
              <p className="summary-copy">账号状态需要由另一位平台管理员处理。</p>
            ) : (
              <SelectField ariaLabel="账号状态" fieldClassName="status-edit-field" label="账号状态" options={[{ value: 'active', label: accountStatusLabel('active') }, { value: 'disabled', label: accountStatusLabel('disabled') }]} sortOptions={false} value={draftStatus} onChange={(value) => setDraftStatus(value as AccountStatus)} />
            )}
            {hasSharedChanges ? <Button onClick={() => {
              setDraftDisplayName(accountDisplayName(activeAccount))
              setDraftOperatorPhone(savedOperatorPhone)
              setDraftAccountType(accountTypeFromAccount(activeAccount))
              setDraftStatus(activeAccount.status)
              setSharedConfirmation('')
              setSharedMessage('')
            }}>放弃基本信息修改</Button> : null}
          </section>

          {requiresSharedConfirmation ? (
            <label className="shared-confirm-field passauth-field">
              输入 {activeAccount.username} 确认账号设置变更
              <input
                className="passauth-text-input"
                value={sharedConfirmation}
                onChange={(event) => setSharedConfirmation(event.target.value)}
              />
            </label>
          ) : null}

          <ToastMessage value={sharedMessage} />

        </div>

        <div hidden={section === 'profile'} className={section === 'business' ? 'account-app-workspace' : undefined}>
          {section === 'business' ? <nav className="account-app-navigation" aria-label="App 权限导航">
            <Button aria-pressed={!permissionApp} onClick={() => onPermissionAppChange(undefined)}>全部 App</Button>
            {MODULE_OPTIONS.map(({ key, label }) => <Button key={key}
              aria-pressed={permissionApp === key}
              variant={permissionApp === key ? 'primary' : 'secondary'}
              onClick={() => onPermissionAppChange(key)}>
              <span>{label}</span><small>{activeAccount.isPlatformAdmin || activeAccount.grants.some(grant => grant.moduleKey === key && grant.enabled) ? '已开通' : '未开通'}{businessDirtyModules.has(key) ? '（待保存）' : ''}</small>
            </Button>)}
          </nav> : null}
          <div className="account-app-content">
          <fieldset className="account-app-editor" hidden={section !== 'modules' && !permissionApp} disabled={businessPermissionSaving || isSavingShared}>
          <AccountAccessSections
            key={`${activeAccount.id}:${activeAccount.isPlatformAdmin}`}
            account={activeAccount}
            selectedModule={section === 'business' ? permissionApp : undefined}
            businessDirtyModules={businessDirtyModules}
            onAccountVerified={onAccountVerified}
            onBusyChange={setModuleSaving}
            onDirtyChange={setModuleDirty}
            onDraftRevocationsChange={updateModuleRevocations}
            onDiscardBusinessModule={(key) => businessDiscardRef.current?.(key) ?? false}
            onRegisterSaveHandler={registerModuleSaveHandler}
          />
          </fieldset>
          <fieldset className="account-app-editor" hidden={section !== 'business'} disabled={moduleSaving || isSavingShared}>
          <BusinessPermissionPanel
            key={`${activeAccount.id}:${activeAccount.isPlatformAdmin}`}
            account={activeAccount}
            selectedModule={permissionApp}
            onBusyChange={setBusinessPermissionSaving}
            onDirtyChange={setBusinessPermissionDirty}
            onDirtyModulesChange={setBusinessDirtyModules}
            onRegisterDiscardHandler={registerBusinessDiscard}
            onRegisterSaveHandler={registerBusinessSaveHandler}
            onRoleSnapshot={onRoleSnapshot}
          />
          </fieldset>
          </div>
        </div>

        <div hidden={section !== 'profile'}>
          {isCurrentAccount ? (
            <section className="detail-section danger-section" aria-labelledby="danger-actions-title">
              <div className="panel-heading">
                <div className="panel-title-row">
                  <h3 id="danger-actions-title">危险操作</h3>
                </div>
              </div>
              <p className="summary-copy">
                当前登录管理员不能在这里修改自己的账号状态。请使用普通密码修改流程，或由另一位平台管理员处理账号状态变更。
              </p>
            </section>
          ) : (
            <section className="detail-section danger-section" aria-labelledby="danger-actions-title">
              <div className="panel-heading">
                <div className="panel-title-row">
                  <h3 id="danger-actions-title">危险操作</h3>
                </div>
              </div>
              <p className="summary-copy">重置密码会立即替换该账号的登录凭据。</p>
              {!resetOpen ? (
                <Button variant="danger" onClick={() => setResetOpen(true)}>
                  重置密码
                </Button>
              ) : (
                <div className="confirm-stack">
                  <label className="passauth-field">
                    新密码
                    <input
                      className="passauth-text-input"
                      type="password"
                      value={temporaryPassword}
                      onChange={(event) => setTemporaryPassword(event.target.value)}
                    />
                  </label>
                  <PasswordStrength password={temporaryPassword} />
                  <Checkbox
                    ariaLabel="要求用户下次登录修改密码"
                    checked={requirePasswordChange}
                    className="checkbox-row"
                    onCheckedChange={setRequirePasswordChange}
                  >
                    要求用户下次登录修改密码
                  </Checkbox>
                  <label className="passauth-field">
                    输入 {activeAccount.username} 确认
                    <input className="passauth-text-input" value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} />
                  </label>
                  <Button
                    disabled={!canReset}
                    variant="danger"
                    onClick={() => void submitPasswordReset()}
                  >
                    确认重置
                  </Button>
                </div>
              )}
              <ToastMessage value={resetMessage} />
            </section>
          )}
        </div>
      </ScrollArea>
      <ModalActions align="end" className="account-detail-dialog-actions">
        <Button disabled={isSavingShared || businessPermissionSaving || moduleSaving} onClick={() => onCloseRef.current()}>
          关闭
        </Button>
        <Button
          disabled={!canSaveAny}
          variant="primary"
          onClick={() => void submitAllChanges()}
         loading={isSavingShared || businessPermissionSaving || moduleSaving}>
          确认保存
        </Button>
      </ModalActions>
    </Modal>
  )
}
