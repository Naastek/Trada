import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Smartphone,
} from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, IconButton, TextAction } from '@trada/ui/controls'
import { Field, FieldFrame } from '@trada/ui/form'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Drawer, Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import {
  assignAccountRoleTemplate,
  createPermissionDebugLaunch,
  generateAccountTemporaryPassword,
  getBusinessPermissions,
  getCapabilities,
  getModuleAccessStatus,
  listAccountTrustedDevices,
  requestErrorMessage,
  resetAccountPassword,
  setAccountManager,
  setAccountProfile,
  setAccountStatus,
  setCapabilities,
  setFormDeskCustomerPermissions,
  setFormDeskPagePermissions,
  setFormDeskPhone,
  setFormDeskRole,
  setModuleGrant,
  setPactaCustomerGroups,
  setPactaRole,
  setPlatformRoleLabel,
  setRicherPagePermissions,
  setRicherRole,
  setSealPagePermissions,
  setSealRole,
  setSealStatus,
  setStokaBusinessRole,
  setStokaCustomerScope,
  setStokaDefaultManagedCustomers,
  setStokaPagePermissions,
  type AccountType,
  type AccountWithGrants,
  type AppPagePermissionState,
  type BusinessPermissions,
  type CapabilityApp,
  type CapabilityState,
  type FormDeskRole,
  type ModuleAccessStatusResponse,
  type OrgTreeAccount,
  type PactaRole,
  type RicherLocalStatus,
  type RicherRole,
  type RoleTemplate,
  type SealLocalStatus,
  type StokaLocalStatus,
  type StokaRole,
  type TemporaryPasswordCredential,
  type TrustedDevice,
} from '../api'
import { emitPassAuthToast } from '../components/toastEvents'
import { ActivityCell, InlineSwitch } from '../components/PassAuthPrimitives'
import {
  FORMDESK_ROLE_OPTIONS,
  RICHER_ROLE_OPTIONS,
  SEAL_ROLE_OPTIONS,
  STOKA_ROLE_OPTIONS,
  formDeskRoleLabel,
  richerRoleLabel,
  sealRoleLabel,
  stokaRoleLabel,
} from './businessPermissionPresentation'
import { canAssignManager, collectDescendantIds } from './orgRoleModel'
import {
  BUSINESS_APPS,
  PACTA_ROLE_OPTIONS,
  accountDisplayName,
  enabledModulesCount,
  formatFullDateTime,
  isCapabilityModule,
  isModuleEnabledForAccount,
  templateOverrideSummary,
} from './passAuthModel'

export type DrawerTab = 'apps' | 'profile' | 'audit'

interface MemberPermissionDrawerProps {
  open: boolean
  account: AccountWithGrants | null
  allAccounts: AccountWithGrants[]
  templates: RoleTemplate[]
  currentAccount: AccountWithGrants
  initialTab?: DrawerTab
  initialExpandedApp?: ModuleKey | null
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onClose: () => void
  onAccountUpdated: (updated: AccountWithGrants) => void
  onReloadAccounts: () => Promise<void>
}

function toOrgLikeAccounts(accounts: AccountWithGrants[]): OrgTreeAccount[] {
  return accounts.map((acc) => ({
    ...acc,
    managerAccountId: acc.managerAccountId ?? null,
    roleTemplateId: acc.roleTemplateId ?? null,
    directSubordinateCount: 0,
    totalSubordinateCount: 0,
  }))
}

export function MemberPermissionDrawer({
  open,
  account,
  allAccounts,
  templates,
  currentAccount,
  initialTab = 'apps',
  initialExpandedApp = null,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
  onAccountUpdated,
  onReloadAccounts,
}: MemberPermissionDrawerProps) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const [tab, setTab] = useState<DrawerTab>(initialTab)
  const [expandedApp, setExpandedApp] = useState<ModuleKey | null>(initialExpandedApp)
  const [savingKey, setSavingKey] = useState<string | null>(null)

  // Lazy-loaded per-module details
  const [businessPerms, setBusinessPerms] = useState<Partial<BusinessPermissions>>({})
  const [capabilityStates, setCapabilityStates] = useState<Partial<Record<CapabilityApp, CapabilityState>>>({})
  const [loadingModule, setLoadingModule] = useState<ModuleKey | null>(null)
  const [moduleError, setModuleError] = useState<Partial<Record<ModuleKey, string>>>({})

  // Audit tab state
  const [accessStatuses, setAccessStatuses] = useState<ModuleAccessStatusResponse | null>(null)
  const [trustedDevices, setTrustedDevices] = useState<TrustedDevice[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState('')

  // Profile tab form state
  const [displayNameDraft, setDisplayNameDraft] = useState('')
  const [remarkDraft, setRemarkDraft] = useState('')
  const [accountTypeDraft, setAccountTypeDraft] = useState<AccountType>('standard')
  const [phoneDraft, setPhoneDraft] = useState('')
  const [phoneLoaded, setPhoneLoaded] = useState(false)
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false)
  const [newPasswordDraft, setNewPasswordDraft] = useState('')
  const [resetConfirmation, setResetConfirmation] = useState('')
  const [resetMustChange, setResetMustChange] = useState(true)
  const [tempCredential, setTempCredential] = useState<TemporaryPasswordCredential | null>(null)

  const accountId = account?.id ?? null
  const isSelf = account?.id === currentAccount.id

  useEffect(() => {
    if (!open || !account) return
    setTab(initialTab)
    setExpandedApp(initialExpandedApp)
    setBusinessPerms({})
    setCapabilityStates({})
    setModuleError({})
    setAccessStatuses(null)
    setTrustedDevices([])
    setAuditError('')
    setDisplayNameDraft(account.displayName ?? '')
    setRemarkDraft(account.platformRoleLabel ?? '')
    setAccountTypeDraft(account.isPlatformAdmin ? 'platform_admin' : 'standard')
    setPhoneDraft('')
    setPhoneLoaded(false)
  }, [open, accountId, initialTab, initialExpandedApp])

  const loadModuleDetail = useCallback(
    async (targetId: string, moduleKey: ModuleKey) => {
      setLoadingModule(moduleKey)
      setModuleError((prev) => ({ ...prev, [moduleKey]: '' }))
      try {
        if (isCapabilityModule(moduleKey)) {
          const response = await getCapabilities(targetId, moduleKey)
          setCapabilityStates((prev) => ({ ...prev, [moduleKey]: response.permissions }))
        } else {
          const key = moduleKey as keyof BusinessPermissions
          const response = await getBusinessPermissions(targetId, key)
          setBusinessPerms((prev) => ({ ...prev, [key]: response[key] }))
          if (key === 'formdesk' && response.formdesk?.ok) {
            setPhoneDraft(response.formdesk.data.profile?.phone ?? '')
            setPhoneLoaded(true)
          }
        }
      } catch (error) {
        setModuleError((prev) => ({ ...prev, [moduleKey]: requestErrorMessage(error, '加载权限详情失败') }))
      } finally {
        setLoadingModule((current) => (current === moduleKey ? null : current))
      }
    },
    [],
  )

  useEffect(() => {
    if (!open || !account || !expandedApp) return
    if (isCapabilityModule(expandedApp)) {
      if (!capabilityStates[expandedApp]) {
        void loadModuleDetail(account.id, expandedApp)
      }
    } else {
      const key = expandedApp as keyof BusinessPermissions
      if (!businessPerms[key]) {
        void loadModuleDetail(account.id, expandedApp)
      }
    }
  }, [open, account, expandedApp, businessPerms, capabilityStates, loadModuleDetail])

  // Load FormDesk phone when entering profile tab if FormDesk is enabled
  useEffect(() => {
    if (!open || !account || tab !== 'profile' || phoneLoaded) return
    if (!isModuleEnabledForAccount(account, 'formdesk')) return
    void loadModuleDetail(account.id, 'formdesk')
  }, [open, account, tab, phoneLoaded, loadModuleDetail])

  // Load effective access + trusted devices when entering audit tab
  useEffect(() => {
    if (!open || !account || tab !== 'audit') return
    let active = true
    setAuditLoading(true)
    setAuditError('')
    Promise.all([
      getModuleAccessStatus(account.id),
      listAccountTrustedDevices(account.id).catch(() => ({ devices: [] as TrustedDevice[] })),
    ])
      .then(([statuses, deviceRes]) => {
        if (!active) return
        setAccessStatuses(statuses)
        setTrustedDevices(deviceRes.devices)
      })
      .catch((error) => {
        if (!active) return
        setAuditError(requestErrorMessage(error, '加载生效核查失败'))
      })
      .finally(() => {
        if (active) setAuditLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, account, tab])

  const orgAccounts = useMemo(() => toOrgLikeAccounts(allAccounts), [allAccounts])

  const subordinates = useMemo(() => {
    if (!account) return []
    const ids = collectDescendantIds(orgAccounts, account.id)
    return allAccounts.filter((item) => ids.has(item.id) && item.status === 'active')
  }, [account, allAccounts, orgAccounts])

  const currentTemplate = useMemo(
    () => (account?.roleTemplateId ? templates.find((t) => t.id === account.roleTemplateId) ?? null : null),
    [account?.roleTemplateId, templates],
  )

  const overrides = useMemo(
    () => (account ? templateOverrideSummary(account, currentTemplate) : { count: 0, items: [] }),
    [account, currentTemplate],
  )

  const managerOptions = useMemo(() => {
    if (!account) return []
    return allAccounts
      .filter((candidate) => candidate.id !== account.id && candidate.status === 'active')
      .filter((candidate) => canAssignManager(orgAccounts, account.id, candidate.id))
      .map((candidate) => ({
        value: candidate.id,
        label: `${accountDisplayName(candidate)} (@${candidate.username})`,
      }))
  }, [account, allAccounts, orgAccounts])

  const templateOptions = useMemo(
    () =>
      templates.map((tpl) => ({
        value: tpl.id,
        label: `${tpl.name}（默认 ${tpl.moduleKeys.length} 款）`,
      })),
    [templates],
  )

  if (!account) return null

  const enabledCount = enabledModulesCount(account)
  const canPreview = account.status === 'active' && !isSelf && enabledCount > 0

  async function handleStartReadOnlyPreview(moduleKey?: ModuleKey) {
    if (!account) return
    const targetModule =
      moduleKey ??
      BUSINESS_APPS.find((app) => isModuleEnabledForAccount(account, app.key))?.key
    if (!targetModule) {
      emitPassAuthToast('该账号尚未开通任何可模拟软件', 'error')
      return
    }
    setSavingKey(`preview:${targetModule}`)
    try {
      const { debug } = await createPermissionDebugLaunch(account.id, targetModule)
      emitPassAuthToast(`已开启 ${accountDisplayName(account)} 的 15 分钟只读模拟`)
      window.open(debug.launchUrl, '_blank', 'noopener,noreferrer')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '启动只读模拟失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleAssignTemplate(nextTemplateId: string | null, applyPermissions = true) {
    if (!account) return
    setSavingKey('template')
    try {
      const result = await assignAccountRoleTemplate(account.id, nextTemplateId, applyPermissions)
      onAccountUpdated({ ...account, ...result.account })
      await onReloadAccounts()
      setBusinessPerms({})
      setCapabilityStates({})
      if (result.syncResult.warnings.length > 0) {
        emitPassAuthToast(`岗位已更新，部分模块同步提醒：${result.syncResult.warnings.map((w) => w.message).join('；')}`, 'info')
      } else {
        emitPassAuthToast(nextTemplateId ? '已应用岗位模板并同步对应软件权限' : '已切换为按人单配')
      }
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新岗位模板失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleToggleModule(moduleKey: ModuleKey, nextEnabled: boolean) {
    if (!account || account.isPlatformAdmin) return
    let confirmation: string | undefined
    if (!nextEnabled) {
      const ok = await confirm({
        title: `撤销 ${BUSINESS_APPS.find((a) => a.key === moduleKey)?.label ?? moduleKey} 权限`,
        message: `撤销后，${accountDisplayName(account)} 将无法再打开该软件。请输入目标用户名以确认。`,
        requiredText: account.username,
        confirmLabel: '确认撤销',
        confirmVariant: 'danger',
      })
      if (!ok) return
      confirmation = account.username
    }
    setSavingKey(`grant:${moduleKey}`)
    try {
      const { grant } = await setModuleGrant(account.id, moduleKey, nextEnabled, confirmation)
      const nextGrants = account.grants.some((g) => g.moduleKey === moduleKey)
        ? account.grants.map((g) => (g.moduleKey === moduleKey ? grant : g))
        : [...account.grants, grant]
      onAccountUpdated({ ...account, grants: nextGrants })
      await onReloadAccounts()
      emitPassAuthToast(nextEnabled ? `已开通 ${moduleKey}` : `已关闭 ${moduleKey}`)
      if (nextEnabled && expandedApp === moduleKey) {
        void loadModuleDetail(account.id, moduleKey)
      }
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新软件开通状态失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleSaveProfile() {
    if (!account) return
    const nextAdmin = accountTypeDraft === 'platform_admin'
    const adminChanged = nextAdmin !== account.isPlatformAdmin
    let confirmation: string | undefined
    if (adminChanged) {
      const ok = await confirm({
        title: nextAdmin ? '升级为平台管理员' : '取消平台管理员权限',
        message: nextAdmin
          ? `升级后，${accountDisplayName(account)} 将拥有全部 10 款业务软件的管理员权限及 PassAuth 管理权。`
          : `取消后，${accountDisplayName(account)} 将转为普通账号，仅保留已开通模块的业务权限。`,
        requiredText: account.username,
        confirmLabel: '确认变更',
        confirmVariant: 'danger',
      })
      if (!ok) return
      confirmation = account.username
    }
    setSavingKey('profile')
    try {
      const { account: updated } = await setAccountProfile(account.id, displayNameDraft.trim(), accountTypeDraft, confirmation)
      if (remarkDraft.trim() !== (account.platformRoleLabel ?? '').trim()) {
        await setPlatformRoleLabel(account.id, remarkDraft.trim())
      }
      if (phoneLoaded && isModuleEnabledForAccount(account, 'formdesk')) {
        const currentPhone = businessPerms.formdesk?.ok ? (businessPerms.formdesk.data.profile?.phone ?? '') : ''
        if (phoneDraft.trim() !== currentPhone) {
          await setFormDeskPhone(account.id, phoneDraft.trim())
        }
      }
      onAccountUpdated({ ...account, ...updated, platformRoleLabel: remarkDraft.trim() || undefined })
      await onReloadAccounts()
      emitPassAuthToast('账号资料已保存')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '保存账号资料失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleChangeManager(nextManagerId: string | null) {
    if (!account) return
    setSavingKey('manager')
    try {
      const { account: updated } = await setAccountManager(account.id, nextManagerId, {
        inOrgTree: Boolean(nextManagerId),
      })
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      emitPassAuthToast('直属上级已更新')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新直属上级失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleToggleAccountStatus() {
    if (!account || isSelf) return
    const nextStatus = account.status === 'active' ? 'disabled' : 'active'
    const ok = await confirm({
      title: nextStatus === 'disabled' ? '停用账号' : '重新启用账号',
      message:
        nextStatus === 'disabled'
          ? `停用后，${accountDisplayName(account)} 将立即下线且无法登录任何 Trada 软件。`
          : `启用后，${accountDisplayName(account)} 将恢复登录与已有授权。`,
      requiredText: account.username,
      confirmLabel: nextStatus === 'disabled' ? '确认停用' : '确认启用',
      confirmVariant: nextStatus === 'disabled' ? 'danger' : 'primary',
    })
    if (!ok) return
    setSavingKey('status')
    try {
      const { account: updated } = await setAccountStatus(account.id, nextStatus, account.username)
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      emitPassAuthToast(nextStatus === 'disabled' ? '账号已停用' : '账号已启用')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新账号状态失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleGenerateTempPassword() {
    if (!account || isSelf) return
    setSavingKey('temp-password')
    try {
      const { account: updated, credential } = await generateAccountTemporaryPassword(account.id)
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      setTempCredential(credential)
      emitPassAuthToast('已生成一次性临时密码')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '生成临时密码失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleManualResetPassword() {
    if (!account || isSelf) return
    setSavingKey('reset-password')
    try {
      const { account: updated } = await resetAccountPassword(
        account.id,
        newPasswordDraft,
        resetConfirmation.trim(),
        resetMustChange,
      )
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      setResetPasswordOpen(false)
      setNewPasswordDraft('')
      setResetConfirmation('')
      emitPassAuthToast('密码已重置')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '重置密码失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  function renderAppRowSummary(moduleKey: ModuleKey): { text: string; isOverride: boolean } {
    const enabled = isModuleEnabledForAccount(account!, moduleKey)
    if (account!.status === 'disabled') return { text: '已停用', isOverride: false }
    if (!enabled) {
      const inTemplate = Boolean(currentTemplate?.moduleKeys.includes(moduleKey))
      return { text: '未开通', isOverride: !account!.isPlatformAdmin && inTemplate }
    }
    if (account!.isPlatformAdmin) {
      return { text: '管理员 · 平台继承', isOverride: false }
    }

    const inTemplate = Boolean(currentTemplate?.moduleKeys.includes(moduleKey))
    const grantOverride = Boolean(currentTemplate && !inTemplate)

    if (moduleKey === 'formdesk') {
      const perm = businessPerms.formdesk
      if (perm?.ok && perm.data.profile) {
        const role = formDeskRoleLabel(perm.data.profile.role)
        const count = perm.data.profile.customerIds.length
        const scope = count === 0 ? '全部客户' : `${count} 家客户`
        return { text: `${role} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'stoka') {
      const perm = businessPerms.stoka
      if (perm?.ok && perm.data.profile) {
        const role = stokaRoleLabel(perm.data.profile.role)
        const scopeIds = perm.data.customerScope?.customerIds ?? []
        const scope = scopeIds.length === 0 ? '全部客户' : `${scopeIds.length} 家客户`
        return { text: `${role} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'pacta') {
      const perm = businessPerms.pacta
      if (perm?.ok) {
        const roleVal = perm.data.effectiveRole ?? perm.data.profile?.role ?? 'dispatcher'
        const role = PACTA_ROLE_OPTIONS.find((r) => r.value === roleVal)?.label ?? roleVal
        const groupIds = perm.data.customerScope?.customerGroupIds ?? perm.data.profile?.customerGroupIds ?? []
        const scope = groupIds.length === 0 ? '全部客户集团' : `${groupIds.length} 个客户集团`
        return { text: `${role} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'richer') {
      const perm = businessPerms.richer
      const subText = subordinates.length > 0 ? `本人及 ${subordinates.length} 名下属` : '仅本人'
      if (perm?.ok) {
        const roleVal = perm.data.effectiveRole ?? perm.data.profile?.role ?? 'sales'
        const role = richerRoleLabel(roleVal)
        return { text: `${role} · ${roleVal === 'sales' ? subText : '全局范围'}`, isOverride: grantOverride }
      }
      return { text: `已开通 · ${subText}`, isOverride: grantOverride }
    }
    if (moduleKey === 'seal') {
      const perm = businessPerms.seal
      if (perm?.ok && perm.data.profile) {
        const role = sealRoleLabel(perm.data.profile.role)
        const local = perm.data.profile.status === 'inactive' ? '（本地停用）' : ''
        return { text: `${role}${local}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    const cap = capabilityStates[moduleKey as CapabilityApp]
    if (cap) {
      const denied = cap.deniedKeys.length
      return {
        text: denied === 0 ? '全功能' : `限制 ${denied} 项功能`,
        isOverride: grantOverride || denied > 0,
      }
    }
    return { text: '全功能', isOverride: grantOverride }
  }

  function renderExpandedModuleEditor(moduleKey: ModuleKey) {
    if (!account) return null
    if (loadingModule === moduleKey) {
      return <LoadingState message="正在读取模块权限..." />
    }
    if (moduleError[moduleKey]) {
      return (
        <ErrorState
          message={moduleError[moduleKey]!}
          action={<Button onClick={() => void loadModuleDetail(account.id, moduleKey)}>重试</Button>}
        />
      )
    }

    if (isCapabilityModule(moduleKey)) {
      const state = capabilityStates[moduleKey]
      if (!state) return <LoadingState message="正在读取功能开关..." />
      const locked = state.locked || account.isPlatformAdmin
      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__label">功能权限开关</div>
          <div className="pa-check-grid">
            {state.catalog.map((item) => {
              const checked = state.effectivePermissionKeys.includes(item.key)
              const disabled = locked || Boolean(item.adminOnly && !account.isPlatformAdmin) || savingKey === `cap:${moduleKey}`
              return (
                <Checkbox
                  key={item.key}
                  checked={checked}
                  disabled={disabled}
                  size="compact"
                  onCheckedChange={async (nextChecked) => {
                    const nextDenied = nextChecked
                      ? state.deniedKeys.filter((k) => k !== item.key)
                      : [...new Set([...state.deniedKeys, item.key])]
                    setSavingKey(`cap:${moduleKey}`)
                    try {
                      const res = await setCapabilities(account.id, moduleKey, nextDenied, state.version)
                      setCapabilityStates((prev) => ({ ...prev, [moduleKey]: res.permissions }))
                      emitPassAuthToast('功能开关已保存')
                    } catch (error) {
                      emitPassAuthToast(requestErrorMessage(error, '保存功能开关失败'), 'error')
                    } finally {
                      setSavingKey(null)
                    }
                  }}
                >
                  <span>{item.label}</span>
                </Checkbox>
              )
            })}
          </div>
        </div>
      )
    }

    if (moduleKey === 'formdesk') {
      const res = businessPerms.formdesk
      if (!res) return <LoadingState message="正在读取 FormDesk 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customers, pagePermissions } = res.data
      const currentRole: FormDeskRole = profile?.role ?? 'user'
      const selectedCustomers = profile?.customerIds ?? []
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__label">软件角色</div>
            <div className="pa-pill-row">
              {FORMDESK_ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  className={`pa-role-pill${currentRole === opt.value ? ' is-active' : ''}`}
                  disabled={locked || savingKey === 'fd:role'}
                  type="button"
                  onClick={async () => {
                    setSavingKey('fd:role')
                    try {
                      const updated = await setFormDeskRole(account.id, opt.value)
                      setBusinessPerms((prev) => ({
                        ...prev,
                        formdesk: {
                          ok: true,
                          data: {
                            ...res.data,
                            profile: updated.profile,
                            pagePermissions: updated.pagePermissions ?? res.data.pagePermissions,
                          },
                        },
                      }))
                      emitPassAuthToast('FormDesk 角色已保存')
                    } catch (error) {
                      emitPassAuthToast(requestErrorMessage(error, '保存角色失败'), 'error')
                    } finally {
                      setSavingKey(null)
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {customers.length > 0 ? (
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__head">
                <span className="pa-drawer-subpanel__label">
                  授权客户范围（不选表示全部客户）（已选 {selectedCustomers.length}/{customers.length}）
                </span>
                {!locked ? (
                  <span className="pa-drawer-subpanel__quick">
                    <TextAction
                      onClick={async () => {
                        setSavingKey('fd:customers')
                        try {
                          const updated = await setFormDeskCustomerPermissions(account.id, customers.map((c) => c.id))
                          setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, profile: updated.profile } } }))
                          emitPassAuthToast('客户范围已保存')
                        } catch (error) {
                          emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                        } finally {
                          setSavingKey(null)
                        }
                      }}
                    >
                      全选
                    </TextAction>
                    <TextAction
                      onClick={async () => {
                        setSavingKey('fd:customers')
                        try {
                          const updated = await setFormDeskCustomerPermissions(account.id, [])
                          setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, profile: updated.profile } } }))
                          emitPassAuthToast('已清空客户限制（恢复全部客户）')
                        } catch (error) {
                          emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                        } finally {
                          setSavingKey(null)
                        }
                      }}
                    >
                      清空
                    </TextAction>
                  </span>
                ) : null}
              </div>
              <div className="pa-check-grid">
                {customers.map((customer) => {
                  const checked = selectedCustomers.includes(customer.id)
                  return (
                    <Checkbox
                      key={customer.id}
                      checked={checked}
                      disabled={locked || savingKey === 'fd:customers'}
                      size="compact"
                      onCheckedChange={async (next) => {
                        const nextIds = next
                          ? [...new Set([...selectedCustomers, customer.id])]
                          : selectedCustomers.filter((id) => id !== customer.id)
                        setSavingKey('fd:customers')
                        try {
                          const updated = await setFormDeskCustomerPermissions(account.id, nextIds)
                          setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, profile: updated.profile } } }))
                          emitPassAuthToast('客户范围已保存')
                        } catch (error) {
                          emitPassAuthToast(requestErrorMessage(error, '保存客户范围失败'), 'error')
                        } finally {
                          setSavingKey(null)
                        }
                      }}
                    >
                      <span>{customer.shortName || customer.name}</span>
                    </Checkbox>
                  )
                })}
              </div>
            </div>
          ) : null}

          {pagePermissions ? renderPagePermissionsBlock(account.id, 'formdesk', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}
        </div>
      )
    }

    if (moduleKey === 'stoka') {
      const res = businessPerms.stoka
      if (!res) return <LoadingState message="正在读取 Stoka 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customers, customerScope, pagePermissions } = res.data
      const currentRole: StokaRole = profile?.role ?? 'planner'
      const currentStatus: StokaLocalStatus = profile?.status ?? 'active'
      const scopeIds = customerScope?.customerIds ?? []
      const defaultManagedIds = profile?.defaultManagedCustomerIds ?? []
      const locked = account.isPlatformAdmin || Boolean(customerScope?.locked)

      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__row">
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">软件角色</div>
              <ChoiceSelectControl
                disabled={locked || savingKey === 'stoka:role'}
                label="Stoka 角色"
                options={STOKA_ROLE_OPTIONS}
                selectedValues={[currentRole]}
                showEmptyOption={false}
                sortOptions={false}
                onSelectedValuesChange={async (values) => {
                  const nextRole = values[0] as StokaRole | undefined
                  if (!nextRole || nextRole === currentRole) return
                  setSavingKey('stoka:role')
                  try {
                    const updated = await setStokaBusinessRole(account.id, nextRole, currentStatus)
                    setBusinessPerms((prev) => ({
                      ...prev,
                      stoka: { ok: true, data: { ...res.data, profile: updated.profile } },
                    }))
                    emitPassAuthToast('Stoka 角色已保存')
                  } catch (error) {
                    emitPassAuthToast(requestErrorMessage(error, '保存 Stoka 角色失败'), 'error')
                  } finally {
                    setSavingKey(null)
                  }
                }}
              />
            </div>
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">本地状态</div>
              <div className="pa-pill-row">
                {(['active', 'inactive'] as const).map((st) => (
                  <button
                    key={st}
                    className={`pa-role-pill${currentStatus === st ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'stoka:role'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('stoka:role')
                      try {
                        const updated = await setStokaBusinessRole(account.id, currentRole, st)
                        setBusinessPerms((prev) => ({
                          ...prev,
                          stoka: { ok: true, data: { ...res.data, profile: updated.profile } },
                        }))
                        emitPassAuthToast('Stoka 本地状态已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存状态失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    {st === 'active' ? '启用' : '停用'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {customers.length > 0 ? (
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__head">
                <span className="pa-drawer-subpanel__label">
                  可见客户范围（不选表示全部客户）（已选 {scopeIds.length}/{customers.length}）
                </span>
                {!locked ? (
                  <span className="pa-drawer-subpanel__quick">
                    <TextAction
                      onClick={async () => {
                        setSavingKey('stoka:scope')
                        try {
                          const updated = await setStokaCustomerScope(account.id, customers.map((c) => c.id))
                          setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, customerScope: updated.customerScope } } }))
                          emitPassAuthToast('Stoka 客户范围已保存')
                        } catch (error) {
                          emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                        } finally {
                          setSavingKey(null)
                        }
                      }}
                    >
                      全选
                    </TextAction>
                    <TextAction
                      onClick={async () => {
                        setSavingKey('stoka:scope')
                        try {
                          const updated = await setStokaCustomerScope(account.id, [])
                          setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, customerScope: updated.customerScope } } }))
                          emitPassAuthToast('已清空客户范围限制')
                        } catch (error) {
                          emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                        } finally {
                          setSavingKey(null)
                        }
                      }}
                    >
                      清空
                    </TextAction>
                  </span>
                ) : null}
              </div>
              <div className="pa-check-grid">
                {customers.map((customer) => (
                  <Checkbox
                    key={customer.id}
                    checked={scopeIds.includes(customer.id)}
                    disabled={locked || savingKey === 'stoka:scope'}
                    size="compact"
                    onCheckedChange={async (next) => {
                      const nextIds = next
                        ? [...new Set([...scopeIds, customer.id])]
                        : scopeIds.filter((id) => id !== customer.id)
                      setSavingKey('stoka:scope')
                      try {
                        const updated = await setStokaCustomerScope(account.id, nextIds)
                        setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, customerScope: updated.customerScope } } }))
                        emitPassAuthToast('Stoka 客户范围已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存客户范围失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    <span>{customer.name}</span>
                  </Checkbox>
                ))}
              </div>
            </div>
          ) : null}

          {customers.length > 0 ? (
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">
                默认筛选客户（仅影响进入工作台后的默认勾选，已选 {defaultManagedIds.length}）
              </div>
              <div className="pa-check-grid">
                {customers.map((customer) => (
                  <Checkbox
                    key={customer.id}
                    checked={defaultManagedIds.includes(customer.id)}
                    disabled={locked || savingKey === 'stoka:default'}
                    size="compact"
                    onCheckedChange={async (next) => {
                      const nextIds = next
                        ? [...new Set([...defaultManagedIds, customer.id])]
                        : defaultManagedIds.filter((id) => id !== customer.id)
                      setSavingKey('stoka:default')
                      try {
                        const updated = await setStokaDefaultManagedCustomers(account.id, nextIds)
                        setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, profile: updated.profile } } }))
                        emitPassAuthToast('默认筛选客户已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存默认客户失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    <span>{customer.name}</span>
                  </Checkbox>
                ))}
              </div>
            </div>
          ) : null}

          {pagePermissions ? renderPagePermissionsBlock(account.id, 'stoka', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}
        </div>
      )
    }

    if (moduleKey === 'pacta') {
      const res = businessPerms.pacta
      if (!res) return <LoadingState message="正在读取 Pacta 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customerGroups, customerScope, effectiveRole } = res.data
      const currentRole: PactaRole = effectiveRole ?? profile?.role ?? 'dispatcher'
      const selectedGroups = customerScope?.customerGroupIds ?? profile?.customerGroupIds ?? []
      const locked = account.isPlatformAdmin || Boolean(customerScope?.locked)

      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__label">软件角色</div>
            <div className="pa-pill-row">
              {PACTA_ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  className={`pa-role-pill${currentRole === opt.value ? ' is-active' : ''}`}
                  disabled={locked || savingKey === 'pacta:role'}
                  type="button"
                  onClick={async () => {
                    setSavingKey('pacta:role')
                    try {
                      const updated = await setPactaRole(account.id, opt.value)
                      setBusinessPerms((prev) => ({
                        ...prev,
                        pacta: { ok: true, data: { ...res.data, profile: updated.profile, effectiveRole: updated.profile.role } },
                      }))
                      emitPassAuthToast('Pacta 角色已保存')
                    } catch (error) {
                      emitPassAuthToast(requestErrorMessage(error, '保存 Pacta 角色失败'), 'error')
                    } finally {
                      setSavingKey(null)
                    }
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__head">
              <span className="pa-drawer-subpanel__label">
                授权客户集团（不选表示全部集团）（已选 {selectedGroups.length}/{customerGroups.length}）
              </span>
              {!locked && customerGroups.length > 0 ? (
                <span className="pa-drawer-subpanel__quick">
                  <TextAction
                    onClick={async () => {
                      setSavingKey('pacta:groups')
                      try {
                        const updated = await setPactaCustomerGroups(account.id, customerGroups.map((g) => g.id))
                        setBusinessPerms((prev) => ({
                          ...prev,
                          pacta: {
                            ok: true,
                            data: {
                              ...res.data,
                              profile: updated.profile,
                              customerScope: { customerGroupIds: updated.profile.customerGroupIds, locked: false },
                            },
                          },
                        }))
                        emitPassAuthToast('Pacta 客户集团范围已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    全选
                  </TextAction>
                  <TextAction
                    onClick={async () => {
                      setSavingKey('pacta:groups')
                      try {
                        const updated = await setPactaCustomerGroups(account.id, [])
                        setBusinessPerms((prev) => ({
                          ...prev,
                          pacta: {
                            ok: true,
                            data: {
                              ...res.data,
                              profile: updated.profile,
                              customerScope: { customerGroupIds: [], locked: false },
                            },
                          },
                        }))
                        emitPassAuthToast('已清空集团限制（恢复全部客户集团）')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    清空
                  </TextAction>
                </span>
              ) : null}
            </div>
            {customerGroups.length === 0 ? (
              <p className="pa-muted-note">暂无可配置客户集团</p>
            ) : (
              <div className="pa-check-grid">
                {customerGroups.map((group) => (
                  <Checkbox
                    key={group.id}
                    checked={selectedGroups.includes(group.id)}
                    disabled={locked || savingKey === 'pacta:groups'}
                    size="compact"
                    onCheckedChange={async (next) => {
                      const nextIds = next
                        ? [...new Set([...selectedGroups, group.id])]
                        : selectedGroups.filter((id) => id !== group.id)
                      setSavingKey('pacta:groups')
                      try {
                        const updated = await setPactaCustomerGroups(account.id, nextIds)
                        setBusinessPerms((prev) => ({
                          ...prev,
                          pacta: {
                            ok: true,
                            data: {
                              ...res.data,
                              profile: updated.profile,
                              customerScope: { customerGroupIds: updated.profile.customerGroupIds, locked: false },
                            },
                          },
                        }))
                        emitPassAuthToast('Pacta 客户集团范围已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存集团范围失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    <span>{group.name}</span>
                  </Checkbox>
                ))}
              </div>
            )}
          </div>
        </div>
      )
    }

    if (moduleKey === 'richer') {
      const res = businessPerms.richer
      if (!res) return <LoadingState message="正在读取 Richer 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, effectiveRole, pagePermissions } = res.data
      const currentRole: RicherRole = effectiveRole ?? profile?.role ?? 'sales'
      const currentStatus: RicherLocalStatus = profile?.status ?? 'active'
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__row">
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">软件角色</div>
              <div className="pa-pill-row">
                {RICHER_ROLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    className={`pa-role-pill${currentRole === opt.value ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'richer:role'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('richer:role')
                      try {
                        const updated = await setRicherRole(account.id, opt.value, currentStatus)
                        setBusinessPerms((prev) => ({ ...prev, richer: { ok: true, data: updated } }))
                        emitPassAuthToast('Richer 角色已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存 Richer 角色失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">本地状态</div>
              <div className="pa-pill-row">
                {(['active', 'inactive'] as const).map((st) => (
                  <button
                    key={st}
                    className={`pa-role-pill${currentStatus === st ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'richer:role'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('richer:role')
                      try {
                        const updated = await setRicherRole(account.id, currentRole, st)
                        setBusinessPerms((prev) => ({ ...prev, richer: { ok: true, data: updated } }))
                        emitPassAuthToast('Richer 本地状态已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存状态失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    {st === 'active' ? '启用' : '停用'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__label">汇报树自动联动范围</div>
            <p className="pa-muted-note">
              {currentRole === 'sales'
                ? subordinates.length > 0
                  ? `本人及 ${subordinates.length} 名下属（${subordinates.map((s) => accountDisplayName(s)).join('、')}）`
                  : '仅本人负责的业务（当前无直属下属）'
                : '当前角色可查看全局经营数据'}
            </p>
          </div>

          {pagePermissions ? renderPagePermissionsBlock(account.id, 'richer', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, richer: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}
        </div>
      )
    }

    if (moduleKey === 'seal') {
      const res = businessPerms.seal
      if (!res) return <LoadingState message="正在读取 Seal 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, pagePermissions } = res.data
      const currentRole = profile?.role ?? 'operator'
      const currentStatus: SealLocalStatus = profile?.status ?? 'active'
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          <div className="pa-drawer-subpanel__row">
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">软件角色</div>
              <div className="pa-pill-row">
                {SEAL_ROLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    className={`pa-role-pill${currentRole === opt.value ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'seal:role'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('seal:role')
                      try {
                        const updated = await setSealRole(account.id, opt.value)
                        setBusinessPerms((prev) => ({
                          ...prev,
                          seal: { ok: true, data: { ...res.data, profile: updated.profile, pagePermissions: updated.pagePermissions ?? res.data.pagePermissions } },
                        }))
                        emitPassAuthToast('Seal 角色已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存 Seal 角色失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">本地状态</div>
              <div className="pa-pill-row">
                {(['active', 'inactive'] as const).map((st) => (
                  <button
                    key={st}
                    className={`pa-role-pill${currentStatus === st ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'seal:status'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('seal:status')
                      try {
                        const updated = await setSealStatus(account.id, st)
                        setBusinessPerms((prev) => ({
                          ...prev,
                          seal: { ok: true, data: { ...res.data, profile: updated.profile, pagePermissions: updated.pagePermissions ?? res.data.pagePermissions } },
                        }))
                        emitPassAuthToast('Seal 本地状态已保存')
                      } catch (error) {
                        emitPassAuthToast(requestErrorMessage(error, '保存状态失败'), 'error')
                      } finally {
                        setSavingKey(null)
                      }
                    }}
                  >
                    {st === 'active' ? '启用' : '停用'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {pagePermissions ? renderPagePermissionsBlock(account.id, 'seal', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, seal: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}
        </div>
      )
    }

    return null
  }

  function renderPagePermissionsBlock<R extends string>(
    targetId: string,
    moduleKey: 'formdesk' | 'stoka' | 'seal' | 'richer',
    state: AppPagePermissionState<R>,
    locked: boolean,
    onUpdated: (next: AppPagePermissionState<R>) => void,
  ) {
    if (!state.catalog.length) return null
    const isLocked = locked || state.locked
    return (
      <div className="pa-drawer-subpanel__group">
        <div className="pa-drawer-subpanel__label">页面与功能权限</div>
        <div className="pa-check-grid">
          {state.catalog.map((item) => {
            const checked = state.effectivePermissionKeys.includes(item.key)
            const disabled = isLocked || item.overrideable === false || savingKey === `pp:${moduleKey}`
            return (
              <Checkbox
                key={item.key}
                checked={checked}
                disabled={disabled}
                size="compact"
                onCheckedChange={async (nextChecked) => {
                  const nextEffective = new Set(state.effectivePermissionKeys)
                  if (nextChecked) nextEffective.add(item.key)
                  else nextEffective.delete(item.key)
                  const defaults = new Set(state.roleDefaultPermissionKeys)
                  const allowKeys = [...nextEffective].filter((k) => !defaults.has(k))
                  const denyKeys = [...defaults].filter((k) => !nextEffective.has(k))
                  setSavingKey(`pp:${moduleKey}`)
                  try {
                    const updated =
                      moduleKey === 'formdesk'
                        ? await setFormDeskPagePermissions(targetId, allowKeys, denyKeys)
                        : moduleKey === 'stoka'
                          ? await setStokaPagePermissions(targetId, allowKeys, denyKeys)
                          : moduleKey === 'seal'
                            ? await setSealPagePermissions(targetId, allowKeys, denyKeys)
                            : await setRicherPagePermissions(targetId, allowKeys, denyKeys)
                    onUpdated(updated.pagePermissions as AppPagePermissionState<R>)
                    emitPassAuthToast('页面权限已保存')
                  } catch (error) {
                    emitPassAuthToast(requestErrorMessage(error, '保存页面权限失败'), 'error')
                  } finally {
                    setSavingKey(null)
                  }
                }}
              >
                <span>{item.label}</span>
              </Checkbox>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <>
      <Drawer
        className="pa-member-drawer"
        mobilePlacement="bottom"
        open={open}
        side="right"
        title={`${accountDisplayName(account)}`}
        width={680}
        onClose={onClose}
      >
        <div className="pa-drawer-top">
          <div className="pa-drawer-identity">
            <span className="pa-drawer-username">@{account.username}</span>
            <StatusBadge
              indicator="dot"
              tone={account.status === 'disabled' ? 'neutral' : account.mustChangePassword ? 'warning' : 'ok'}
            >
              {account.status === 'disabled' ? '已停用' : account.mustChangePassword ? '待改密' : '启用'}
            </StatusBadge>
            <ActivityCell account={account} />
          </div>
          <div className="pa-drawer-top-actions">
            {canPreview ? (
              <Button
                icon={<Eye aria-hidden="true" size={14} />}
                loading={Boolean(savingKey?.startsWith('preview:'))}
                onClick={() => void handleStartReadOnlyPreview()}
              >
                只读模拟
              </Button>
            ) : null}
            <div className="pa-drawer-pager">
              <IconButton disabled={!hasPrev} icon={<ChevronLeft size={15} />} label="上一位成员" onClick={onPrev} />
              <IconButton disabled={!hasNext} icon={<ChevronRight size={15} />} label="下一位成员" onClick={onNext} />
            </div>
          </div>
        </div>

        <div className="pa-drawer-tabs" role="tablist" aria-label="成员配置页签">
          <button
            aria-selected={tab === 'apps'}
            className={`pa-drawer-tab${tab === 'apps' ? ' is-active' : ''}`}
            role="tab"
            type="button"
            onClick={() => setTab('apps')}
          >
            软件权限 <span className="pa-drawer-tab__count">{enabledCount}/{BUSINESS_APPS.length}</span>
          </button>
          <button
            aria-selected={tab === 'profile'}
            className={`pa-drawer-tab${tab === 'profile' ? ' is-active' : ''}`}
            role="tab"
            type="button"
            onClick={() => setTab('profile')}
          >
            账号与归属
          </button>
          <button
            aria-selected={tab === 'audit'}
            className={`pa-drawer-tab${tab === 'audit' ? ' is-active' : ''}`}
            role="tab"
            type="button"
            onClick={() => setTab('audit')}
          >
            生效核查
          </button>
        </div>

        {tab === 'apps' ? (
          <div className="pa-drawer-body">
            {!account.isPlatformAdmin && account.status === 'active' ? (
              <div className="pa-drawer-template-bar">
                <div className="pa-drawer-template-bar__left">
                  <span className="pa-drawer-template-bar__label">岗位模板</span>
                  <ChoiceSelectControl
                    allLabel="按人单配"
                    disabled={savingKey === 'template'}
                    label="岗位模板"
                    options={templateOptions}
                    selectedValues={account.roleTemplateId ? [account.roleTemplateId] : []}
                    sortOptions={false}
                    onSelectedValuesChange={(values) => void handleAssignTemplate(values[0] || null, true)}
                  />
                </div>
                {overrides.count > 0 ? (
                  <div className="pa-drawer-template-bar__right">
                    <span className="pa-override-tag" title={overrides.items.join('、')}>
                      +{overrides.count} 项个人微调
                    </span>
                    <TextAction
                      disabled={savingKey === 'template'}
                      icon={<RotateCcw aria-hidden="true" size={13} />}
                      onClick={() => void handleAssignTemplate(account.roleTemplateId ?? null, true)}
                    >
                      恢复模板一致
                    </TextAction>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="pa-hairline-list" role="list" aria-label="业务软件权限列表">
              {BUSINESS_APPS.map((app) => {
                const enabled = isModuleEnabledForAccount(account, app.key)
                const isExpanded = expandedApp === app.key
                const summary = renderAppRowSummary(app.key)

                return (
                  <div key={app.key} className={`pa-hairline-row${isExpanded ? ' is-expanded' : ''}`} role="listitem">
                    <div
                      className="pa-hairline-row__head"
                      onClick={() => {
                        if (!enabled && account.status !== 'disabled') return
                        setExpandedApp((cur) => (cur === app.key ? null : app.key))
                      }}
                    >
                      <InlineSwitch
                        checked={enabled}
                        disabled={account.isPlatformAdmin || account.status === 'disabled' || savingKey === `grant:${app.key}`}
                        label={`${enabled ? '关闭' : '开通'} ${app.label}`}
                        onChange={(next) => void handleToggleModule(app.key, next)}
                      />
                      <span className="pa-hairline-row__app">
                        <strong>{app.label}</strong>
                        <span className="pa-hairline-row__cn">{app.cn}</span>
                      </span>
                      <span className="pa-hairline-row__summary">
                        <span>{summary.text}</span>
                        {summary.isOverride ? <span className="pa-override-tag">微调</span> : null}
                      </span>
                      <button
                        aria-expanded={isExpanded}
                        aria-label={`展开 ${app.label} 详细权限`}
                        className="pa-hairline-row__chevron"
                        disabled={!enabled}
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation()
                          setExpandedApp((cur) => (cur === app.key ? null : app.key))
                        }}
                      >
                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    </div>
                    {isExpanded && enabled ? renderExpandedModuleEditor(app.key) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        {tab === 'profile' ? (
          <div className="pa-drawer-body pa-drawer-profile">
            <div className="pa-form-grid">
              <Field label="显示名" value={displayNameDraft} onChange={setDisplayNameDraft} />
              <FieldFrame label="账号身份">
                <ChoiceSelectControl
                  disabled={isSelf}
                  label="账号身份"
                  options={[
                    { value: 'standard', label: '普通账号' },
                    { value: 'platform_admin', label: '平台管理员' },
                  ]}
                  selectedValues={[accountTypeDraft]}
                  showEmptyOption={false}
                  sortOptions={false}
                  onSelectedValuesChange={(values) => {
                    if (values[0]) setAccountTypeDraft(values[0] as AccountType)
                  }}
                />
              </FieldFrame>
              <Field
                label="显示备注"
                placeholder="如：华北销售负责人、主办会计"
                value={remarkDraft}
                onChange={setRemarkDraft}
              />
              {isModuleEnabledForAccount(account, 'formdesk') ? (
                <Field
                  label="负责人联系电话（FormDesk）"
                  placeholder="用于制单单据显示"
                  value={phoneDraft}
                  onChange={setPhoneDraft}
                />
              ) : null}
              <FieldFrame label="直属汇报上级">
                <ChoiceSelectControl
                  allLabel="独立账号池（无直属上级）"
                  disabled={savingKey === 'manager'}
                  label="直属汇报上级"
                  options={managerOptions}
                  selectedValues={account.managerAccountId ? [account.managerAccountId] : []}
                  onSelectedValuesChange={(values) => void handleChangeManager(values[0] || null)}
                />
              </FieldFrame>
              <FieldFrame label="飞书绑定状态">
                <div className="pa-static-field">
                  <StatusBadge indicator="dot" tone={account.feishuBound ? 'ok' : 'neutral'}>
                    {account.feishuBound ? '已绑定飞书身份' : '未绑定'}
                  </StatusBadge>
                </div>
              </FieldFrame>
            </div>

            <div className="pa-drawer-save-row">
              <Button loading={savingKey === 'profile'} variant="primary" onClick={() => void handleSaveProfile()}>
                保存资料
              </Button>
            </div>

            <div className="pa-danger-zone">
              <div className="pa-danger-zone__title">
                <ShieldAlert aria-hidden="true" size={15} />
                <span>安全与账号状态</span>
              </div>
              {isSelf ? (
                <p className="pa-muted-note">当前登录管理员不能在这里修改自己的账号状态或重置自己的密码。</p>
              ) : (
                <div className="pa-danger-zone__actions">
                  <Button
                    icon={<KeyRound aria-hidden="true" size={14} />}
                    loading={savingKey === 'temp-password'}
                    onClick={() => void handleGenerateTempPassword()}
                  >
                    生成一次性临时密码
                  </Button>
                  <Button onClick={() => setResetPasswordOpen(true)}>
                    重置密码
                  </Button>
                  <Button
                    loading={savingKey === 'status'}
                    variant={account.status === 'active' ? 'danger' : 'secondary'}
                    onClick={() => void handleToggleAccountStatus()}
                  >
                    {account.status === 'active' ? '停用账号' : '启用账号'}
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {tab === 'audit' ? (
          <div className="pa-drawer-body pa-drawer-audit">
            <div className="pa-audit-summary">
              <div>
                <span className="pa-audit-summary__label">最近活跃</span>
                <strong>{formatFullDateTime(account.lastActiveAt)}</strong>
              </div>
              <div>
                <span className="pa-audit-summary__label">上次密码登录</span>
                <strong>{formatFullDateTime(account.lastLoginAt)}</strong>
              </div>
              <div>
                <span className="pa-audit-summary__label">最近登录设备</span>
                <strong>{account.lastLoginDevice || '—'}</strong>
              </div>
            </div>

            {auditLoading ? (
              <LoadingState message="正在核查 10 款软件生效状态..." />
            ) : auditError ? (
              <ErrorState message={auditError} />
            ) : (
              <>
                <div className="pa-audit-section">
                  <div className="pa-drawer-subpanel__label">10 款业务软件生效状态核查</div>
                  <div className="pa-hairline-list">
                    {BUSINESS_APPS.map((app) => {
                      const status = accessStatuses?.[app.key]
                      return (
                        <div key={app.key} className="pa-audit-app-row">
                          <span className="pa-hairline-row__app">
                            <strong>{app.label}</strong>
                            <span className="pa-hairline-row__cn">{app.cn}</span>
                          </span>
                          <span className="pa-audit-app-row__gate">
                            {!status ? (
                              <span className="pa-muted-note">未返回</span>
                            ) : status.canOpen ? (
                              <StatusBadge indicator="dot" tone="ok">可进入</StatusBadge>
                            ) : (
                              <StatusBadge indicator="dot" tone={status.readError ? 'danger' : 'neutral'}>
                                {status.blockingReason || '未开通'}
                              </StatusBadge>
                            )}
                          </span>
                          {status?.canOpen && canPreview ? (
                            <TextAction
                              icon={<Eye aria-hidden="true" size={13} />}
                              onClick={() => void handleStartReadOnlyPreview(app.key)}
                            >
                              模拟
                            </TextAction>
                          ) : <span />}
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="pa-audit-section">
                  <div className="pa-drawer-subpanel__label">
                    <Smartphone aria-hidden="true" size={13} /> 信任设备（{trustedDevices.length}）
                  </div>
                  {trustedDevices.length === 0 ? (
                    <p className="pa-muted-note">当前无已登记的 30 天信任设备。</p>
                  ) : (
                    <div className="pa-hairline-list">
                      {trustedDevices.map((device) => (
                        <div key={device.id} className="pa-audit-device-row">
                          <strong>{device.name}</strong>
                          <span className="pa-muted-note">最近活跃 {formatFullDateTime(device.lastActivityAt)}</span>
                          <span className="pa-muted-note">到期 {formatFullDateTime(device.expiresAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </Drawer>

      <Modal
        open={resetPasswordOpen}
        title={`重置 ${accountDisplayName(account)} 的密码`}
        onClose={() => setResetPasswordOpen(false)}
      >
        <div className="stack">
          <Field
            autoComplete="new-password"
            label="新密码（至少 10 位，含字母与数字）"
            type="password"
            value={newPasswordDraft}
            onChange={setNewPasswordDraft}
          />
          <Field
            label={`请输入目标用户名「${account.username}」确认`}
            value={resetConfirmation}
            onChange={setResetConfirmation}
          />
          <Checkbox checked={resetMustChange} onCheckedChange={setResetMustChange}>
            <span>下次登录强制修改密码</span>
          </Checkbox>
          <ModalActions>
            <Button onClick={() => setResetPasswordOpen(false)}>取消</Button>
            <Button
              disabled={resetConfirmation.trim() !== account.username || newPasswordDraft.length < 10}
              loading={savingKey === 'reset-password'}
              variant="danger"
              onClick={() => void handleManualResetPassword()}
            >
              确认重置
            </Button>
          </ModalActions>
        </div>
      </Modal>

      <Modal
        open={Boolean(tempCredential)}
        title="一次性临时密码已生成"
        onClose={() => setTempCredential(null)}
      >
        {tempCredential ? (
          <div className="stack">
            <p className="pa-muted-note">请将以下临时凭证安全交付给成员，对方首次登录后必须修改密码。</p>
            <div className="pa-credential-box">
              <div><span>用户名</span><strong>{tempCredential.username}</strong></div>
              <div><span>临时密码</span><code>{tempCredential.password}</code></div>
            </div>
            <ModalActions>
              <CopyButton value={`用户名：${tempCredential.username}\n临时密码：${tempCredential.password}`} />
              <Button variant="primary" onClick={() => setTempCredential(null)}>我已保存</Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>

      {confirmDialog}
    </>
  )
}
