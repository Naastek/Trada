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
import { Button, CopyButton, HoldConfirmButton, IconButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FieldFrame } from '@trada/ui/form'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Modal, useConfirmDialog } from '@trada/ui/surfaces'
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
  setAccountModulePermissions,
  setAccountProfile,
  setAccountStatus,
  setCapabilities,
  setFormDeskCustomerPermissions,
  setFormDeskPhone,
  setModuleGrant,
  setPactaCustomerGroups,
  setPlatformRoleLabel,
  setRicherRole,
  setSealStatus,
  setStokaBusinessRole,
  setStokaCustomerScope,
  setStokaDefaultManagedCustomers,
  type AccountType,
  type AccountWithGrants,
  type AppPagePermissionState,
  type BusinessPermissions,
  type CapabilityApp,
  type CapabilityState,
  type ModuleAccessStatusResponse,
  type OrgTreeAccount,
  type RicherLocalStatus,
  type RoleTemplate,
  type SealLocalStatus,
  type StokaLocalStatus,
  type TemporaryPasswordCredential,
  type TrustedDevice,
} from '../api'
import { GranularPermissionChecklist } from '../components/GranularPermissionChecklist'
import { emitPassAuthToast } from '../components/toastEvents'
import { ActivityCell, InlineSwitch } from '../components/PassAuthPrimitives'
import { canAssignManager, collectDescendantIds } from './orgRoleModel'
import {
  BUSINESS_APPS,
  BUSINESS_APP_BY_KEY,
  accountDisplayName,
  enabledModulesCount,
  formatFullDateTime,
  formatModuleGrantToast,
  isCapabilityModule,
  isModuleEnabledForAccount,
  templateOverrideSummary,
} from './passAuthModel'

export type DrawerTab = 'apps' | 'profile' | 'audit'

type InlineSecurityPanel =
  | { kind: 'none' }
  | { kind: 'reset-password' }
  | { kind: 'toggle-status'; nextStatus: 'active' | 'disabled' }
  | { kind: 'temp-password'; credential: TemporaryPasswordCredential; source: 'generated' | 'manual-reset' }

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
  const [securityPanel, setSecurityPanel] = useState<InlineSecurityPanel>({ kind: 'none' })
  const [newPasswordDraft, setNewPasswordDraft] = useState('')
  const [resetConfirmation, setResetConfirmation] = useState('')
  const [resetMustChange, setResetMustChange] = useState(true)
  const [statusConfirmation, setStatusConfirmation] = useState('')

  const accountId = account?.id ?? null
  const isSelf = account?.id === currentAccount.id

  const clearSecurityPanel = useCallback(() => {
    setSecurityPanel({ kind: 'none' })
    setNewPasswordDraft('')
    setResetConfirmation('')
    setResetMustChange(true)
    setStatusConfirmation('')
  }, [])

  const openInlineResetPassword = useCallback(() => {
    setNewPasswordDraft('')
    setResetConfirmation('')
    setResetMustChange(true)
    setStatusConfirmation('')
    setSecurityPanel({ kind: 'reset-password' })
  }, [])

  const openInlineToggleStatus = useCallback((nextStatus: 'active' | 'disabled') => {
    setNewPasswordDraft('')
    setResetConfirmation('')
    setStatusConfirmation('')
    setSecurityPanel({ kind: 'toggle-status', nextStatus })
  }, [])

  useEffect(() => {
    if (!open || !account) {
      clearSecurityPanel()
      return
    }
    clearSecurityPanel()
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
  }, [open, accountId, initialTab, initialExpandedApp, clearSecurityPanel])

  useEffect(() => {
    if (tab !== 'profile') {
      clearSecurityPanel()
    }
  }, [tab, clearSecurityPanel])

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
    if (!open || !accountId || !expandedApp) return
    if (isCapabilityModule(expandedApp)) {
      if (!capabilityStates[expandedApp]) {
        void loadModuleDetail(accountId, expandedApp)
      }
    } else {
      const key = expandedApp as keyof BusinessPermissions
      if (!businessPerms[key]) {
        void loadModuleDetail(accountId, expandedApp)
      }
    }
  }, [open, accountId, expandedApp, businessPerms, capabilityStates, loadModuleDetail])

  // Load FormDesk phone when entering profile tab if FormDesk is enabled
  const formdeskEnabled = Boolean(account && isModuleEnabledForAccount(account, 'formdesk'))
  useEffect(() => {
    if (!open || !accountId || tab !== 'profile' || phoneLoaded || !formdeskEnabled) return
    void loadModuleDetail(accountId, 'formdesk')
  }, [open, accountId, tab, phoneLoaded, formdeskEnabled, loadModuleDetail])

  // Load effective access + trusted devices when entering audit tab
  useEffect(() => {
    if (!open || !accountId || tab !== 'audit') return
    let active = true
    setAuditLoading(true)
    setAuditError('')
    Promise.all([
      getModuleAccessStatus(accountId),
      listAccountTrustedDevices(accountId).catch(() => ({ devices: [] as TrustedDevice[] })),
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
  }, [open, accountId, tab])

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
      emitPassAuthToast(`已开启 ${accountDisplayName(account)} 的 15 分钟只读模拟`, 'success')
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
        emitPassAuthToast(`人员角色已更新，部分模块同步提醒：${result.syncResult.warnings.map((w) => w.message).join('；')}`, 'info')
      } else {
        emitPassAuthToast(nextTemplateId ? '已应用人员角色并同步对应软件细分权限' : '已切换为按人单配', 'success')
      }
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新人员角色失败'), 'error')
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
      const { grant, permissionSync } = await setModuleGrant(account.id, moduleKey, nextEnabled, confirmation)
      const nextGrants = account.grants.some((g) => g.moduleKey === moduleKey)
        ? account.grants.map((g) => (g.moduleKey === moduleKey ? grant : g))
        : [...account.grants, grant]
      onAccountUpdated({ ...account, grants: nextGrants })
      await onReloadAccounts()
      const appLabel = BUSINESS_APP_BY_KEY[moduleKey]?.label ?? moduleKey
      if (nextEnabled) {
        const toast = formatModuleGrantToast(accountDisplayName(account), appLabel, permissionSync)
        emitPassAuthToast(toast.message, toast.tone)
      } else {
        emitPassAuthToast(`已关闭 ${accountDisplayName(account)} 的 ${appLabel}`, 'success')
      }
      if (nextEnabled) {
        if (isCapabilityModule(moduleKey)) {
          setCapabilityStates((prev) => {
            const next = { ...prev }
            delete next[moduleKey]
            return next
          })
        } else {
          setBusinessPerms((prev) => {
            const next = { ...prev }
            delete next[moduleKey as keyof BusinessPermissions]
            return next
          })
        }
      }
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
        title: nextAdmin ? '升级为系统管理员' : '取消系统管理员身份',
        message: nextAdmin
          ? `升级后，${accountDisplayName(account)} 将拥有全部 ${BUSINESS_APPS.length} 款业务软件的管理员权限及 PassAuth 管理权。`
          : `取消后，${accountDisplayName(account)} 将转为普通用户，仅保留已开通模块的细分权限。`,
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
      emitPassAuthToast('账号资料已保存', 'success')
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
      emitPassAuthToast('直属上级已更新', 'success')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '更新直属上级失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleConfirmToggleAccountStatus(nextStatus: 'active' | 'disabled') {
    if (!account || isSelf) return
    setSavingKey('status')
    try {
      const { account: updated } = await setAccountStatus(account.id, nextStatus, statusConfirmation.trim())
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      clearSecurityPanel()
      emitPassAuthToast(nextStatus === 'disabled' ? '账号已停用' : '账号已启用', 'success')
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
      setNewPasswordDraft('')
      setResetConfirmation('')
      setStatusConfirmation('')
      setSecurityPanel({ kind: 'temp-password', credential, source: 'generated' })
      emitPassAuthToast('已生成一次性临时密码', 'success')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '生成临时密码失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  async function handleManualResetPassword() {
    if (!account || isSelf) return
    const submittedPassword = newPasswordDraft
    setSavingKey('reset-password')
    try {
      const { account: updated } = await resetAccountPassword(
        account.id,
        submittedPassword,
        resetConfirmation.trim(),
        resetMustChange,
      )
      onAccountUpdated({ ...account, ...updated })
      await onReloadAccounts()
      setNewPasswordDraft('')
      setResetConfirmation('')
      setResetMustChange(true)
      setStatusConfirmation('')
      setSecurityPanel({
        kind: 'temp-password',
        credential: { username: account.username, password: submittedPassword },
        source: 'manual-reset',
      })
      emitPassAuthToast('密码已重置', 'success')
    } catch (error) {
      emitPassAuthToast(requestErrorMessage(error, '重置密码失败'), 'error')
    } finally {
      setSavingKey(null)
    }
  }

  function formatPermCount(pp: AppPagePermissionState | undefined): string {
    if (!pp || !pp.catalog.length) return '已开通'
    const count = pp.catalog.filter((item) => pp.effectivePermissionKeys.includes(item.key)).length
    return count >= pp.catalog.length ? '全功能' : `已选 ${count}/${pp.catalog.length} 项`
  }

  function renderAppRowSummary(moduleKey: ModuleKey): { text: string; isOverride: boolean } {
    const enabled = isModuleEnabledForAccount(account!, moduleKey)
    if (account!.status === 'disabled') return { text: '已停用', isOverride: false }
    if (!enabled) {
      const inTemplate = Boolean(currentTemplate?.moduleKeys.includes(moduleKey))
      return { text: '未开通', isOverride: !account!.isPlatformAdmin && inTemplate }
    }
    if (account!.isPlatformAdmin) {
      return { text: '系统管理员 · 全部权限', isOverride: false }
    }

    const inTemplate = Boolean(currentTemplate?.moduleKeys.includes(moduleKey))
    const grantOverride = Boolean(currentTemplate && !inTemplate)

    if (moduleKey === 'formdesk') {
      const perm = businessPerms.formdesk
      if (perm?.ok) {
        const permLabel = formatPermCount(perm.data.pagePermissions)
        const hasAll = perm.data.pagePermissions?.effectivePermissionKeys.includes('formdesk.customers.scopeAll') ?? false
        const count = perm.data.profile?.customerIds.length ?? 0
        const scope = hasAll || count === 0 ? '全部客户' : `${count} 家客户`
        return { text: `${permLabel} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'stoka') {
      const perm = businessPerms.stoka
      if (perm?.ok) {
        const permLabel = formatPermCount(perm.data.pagePermissions)
        const hasAll = perm.data.pagePermissions?.effectivePermissionKeys.includes('scope.customers.all') ?? false
        const scopeIds = perm.data.customerScope?.customerIds ?? []
        const scope = hasAll || scopeIds.length === 0 ? '全部客户' : `${scopeIds.length} 家客户`
        return { text: `${permLabel} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'pacta') {
      const perm = businessPerms.pacta
      if (perm?.ok) {
        const permLabel = formatPermCount(perm.data.pagePermissions)
        const hasAll = perm.data.pagePermissions?.effectivePermissionKeys.includes('pacta.customer_scope.all') ?? false
        const groupIds = perm.data.customerScope?.customerGroupIds ?? perm.data.profile?.customerGroupIds ?? []
        const scope = hasAll || groupIds.length === 0 ? '全部客户集团' : `${groupIds.length} 个客户集团`
        return { text: `${permLabel} · ${scope}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    if (moduleKey === 'richer') {
      const perm = businessPerms.richer
      const subText = subordinates.length > 0 ? `本人及 ${subordinates.length} 名下属` : '仅本人'
      if (perm?.ok) {
        const permLabel = formatPermCount(perm.data.pagePermissions)
        const hasGlobal = perm.data.pagePermissions?.effectivePermissionKeys.includes('data.scope.global') ?? false
        return { text: `${permLabel} · ${hasGlobal ? '全局范围' : subText}`, isOverride: grantOverride }
      }
      return { text: `已开通 · ${subText}`, isOverride: grantOverride }
    }
    if (moduleKey === 'seal') {
      const perm = businessPerms.seal
      if (perm?.ok) {
        const permLabel = formatPermCount(perm.data.pagePermissions)
        const local = perm.data.profile?.status === 'inactive' ? '（本地停用）' : ''
        return { text: `${permLabel}${local}`, isOverride: grantOverride }
      }
      return { text: '已开通', isOverride: grantOverride }
    }
    const cap = capabilityStates[moduleKey as CapabilityApp]
    if (cap) {
      const denied = cap.deniedKeys.length
      return {
        text: denied === 0 ? '全功能' : `已选 ${cap.effectivePermissionKeys.length}/${cap.catalog.length} 项`,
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
      if (!state) return <LoadingState message="正在读取细分权限..." />
      const locked = state.locked || account.isPlatformAdmin
      return (
        <div className="pa-drawer-subpanel">
          <GranularPermissionChecklist
            catalog={state.catalog}
            disabled={locked || savingKey === `cap:${moduleKey}`}
            isPlatformAdmin={account.isPlatformAdmin}
            selectedKeys={state.effectivePermissionKeys}
            onChange={async (nextKeys) => {
              const desiredSet = new Set(nextKeys)
              const nextDenied = state.catalog
                .filter((item) => !item.adminOnly && !desiredSet.has(item.key))
                .map((item) => item.key)
              setSavingKey(`cap:${moduleKey}`)
              try {
                const res = await setCapabilities(account.id, moduleKey, nextDenied, state.version)
                setCapabilityStates((prev) => ({ ...prev, [moduleKey]: res.permissions }))
                emitPassAuthToast('细分权限已保存', 'success')
              } catch (error) {
                emitPassAuthToast(requestErrorMessage(error, '保存细分权限失败'), 'error')
              } finally {
                setSavingKey(null)
              }
            }}
          />
        </div>
      )
    }

    if (moduleKey === 'formdesk') {
      const res = businessPerms.formdesk
      if (!res) return <LoadingState message="正在读取 FormDesk 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customers, pagePermissions } = res.data
      const selectedCustomers = profile?.customerIds ?? []
      const hasAllCustomers = pagePermissions?.effectivePermissionKeys.includes('formdesk.customers.scopeAll') ?? false
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          {pagePermissions ? renderPagePermissionsBlock(account.id, 'formdesk', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}

          {customers.length > 0 ? (
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__head">
                <span className="pa-drawer-subpanel__label">
                  {hasAllCustomers
                    ? '授权客户范围（已勾选「查看全部客户」，当前可看全部客户）'
                    : `授权客户范围（不选表示全部客户）（已选 ${selectedCustomers.length}/${customers.length}）`}
                </span>
                {!locked && !hasAllCustomers ? (
                  <span className="pa-drawer-subpanel__quick">
                    <TextAction
                      onClick={async () => {
                        setSavingKey('fd:customers')
                        try {
                          const updated = await setFormDeskCustomerPermissions(account.id, customers.map((c) => c.id))
                          setBusinessPerms((prev) => ({ ...prev, formdesk: { ok: true, data: { ...res.data, profile: updated.profile } } }))
                          emitPassAuthToast('客户范围已保存', 'success')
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
                          emitPassAuthToast('已清空客户限制（恢复全部客户）', 'success')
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
              {!hasAllCustomers ? (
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
                            emitPassAuthToast('客户范围已保存', 'success')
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
              ) : null}
            </div>
          ) : null}
        </div>
      )
    }

    if (moduleKey === 'stoka') {
      const res = businessPerms.stoka
      if (!res) return <LoadingState message="正在读取 Stoka 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customers, customerScope, pagePermissions } = res.data
      const currentRole = profile?.role ?? 'planner'
      const currentStatus: StokaLocalStatus = profile?.status ?? 'active'
      const scopeIds = customerScope?.customerIds ?? []
      const defaultManagedIds = profile?.defaultManagedCustomerIds ?? []
      const hasAllCustomers = pagePermissions?.effectivePermissionKeys.includes('scope.customers.all') ?? false
      const locked = account.isPlatformAdmin || Boolean(customerScope?.locked)

      return (
        <div className="pa-drawer-subpanel">
          {pagePermissions ? renderPagePermissionsBlock(account.id, 'stoka', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}

          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__label">本地状态</div>
            <div className="pa-pill-row">
              {(['active', 'inactive'] as const).map((st) => (
                <button
                  key={st}
                  className={`pa-role-pill${currentStatus === st ? ' is-active' : ''}`}
                  disabled={locked || savingKey === 'stoka:status'}
                  type="button"
                  onClick={async () => {
                    setSavingKey('stoka:status')
                    try {
                      const updated = await setStokaBusinessRole(account.id, currentRole, st)
                      setBusinessPerms((prev) => ({
                        ...prev,
                        stoka: { ok: true, data: { ...res.data, profile: updated.profile } },
                      }))
                      emitPassAuthToast('Stoka 本地状态已保存', 'success')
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

          {customers.length > 0 ? (
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__head">
                <span className="pa-drawer-subpanel__label">
                  {hasAllCustomers
                    ? '可见客户范围（已勾选「查看全部客户」，当前可看全部客户）'
                    : `可见客户范围（不选表示全部客户）（已选 ${scopeIds.length}/${customers.length}）`}
                </span>
                {!locked && !hasAllCustomers ? (
                  <span className="pa-drawer-subpanel__quick">
                    <TextAction
                      onClick={async () => {
                        setSavingKey('stoka:scope')
                        try {
                          const updated = await setStokaCustomerScope(account.id, customers.map((c) => c.id))
                          setBusinessPerms((prev) => ({ ...prev, stoka: { ok: true, data: { ...res.data, customerScope: updated.customerScope } } }))
                          emitPassAuthToast('Stoka 客户范围已保存', 'success')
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
                          emitPassAuthToast('已清空客户范围限制', 'success')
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
              {!hasAllCustomers ? (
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
                          emitPassAuthToast('Stoka 客户范围已保存', 'success')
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
              ) : null}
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
                        emitPassAuthToast('默认筛选客户已保存', 'success')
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
        </div>
      )
    }

    if (moduleKey === 'pacta') {
      const res = businessPerms.pacta
      if (!res) return <LoadingState message="正在读取 Pacta 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, customerGroups, customerScope, pagePermissions } = res.data
      const selectedGroups = customerScope?.customerGroupIds ?? profile?.customerGroupIds ?? []
      const hasAllGroups = pagePermissions?.effectivePermissionKeys.includes('pacta.customer_scope.all') ?? false
      const locked = account.isPlatformAdmin || Boolean(customerScope?.locked)

      return (
        <div className="pa-drawer-subpanel">
          {pagePermissions ? renderPagePermissionsBlock(account.id, 'pacta', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, pacta: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}

          <div className="pa-drawer-subpanel__group">
            <div className="pa-drawer-subpanel__head">
              <span className="pa-drawer-subpanel__label">
                {hasAllGroups
                  ? '授权客户集团（已勾选「查看全部客户集团」，当前可看全部集团）'
                  : `授权客户集团（不选表示全部集团）（已选 ${selectedGroups.length}/${customerGroups.length}）`}
              </span>
              {!locked && !hasAllGroups && customerGroups.length > 0 ? (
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
                        emitPassAuthToast('Pacta 客户集团范围已保存', 'success')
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
                        emitPassAuthToast('已清空集团限制（恢复全部客户集团）', 'success')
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
            {hasAllGroups ? null : customerGroups.length === 0 ? (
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
                        emitPassAuthToast('Pacta 客户集团范围已保存', 'success')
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
      const currentRole = effectiveRole ?? profile?.role ?? 'sales'
      const currentStatus: RicherLocalStatus = profile?.status ?? 'active'
      const hasGlobal = pagePermissions?.effectivePermissionKeys.includes('data.scope.global') ?? false
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          {pagePermissions ? renderPagePermissionsBlock(account.id, 'richer', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, richer: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}

          <div className="pa-drawer-subpanel__row">
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">数据可见范围</div>
              <p className="pa-muted-note">
                {hasGlobal || locked
                  ? '已开通全局业务与毛利查阅（可查看全公司经营数据）'
                  : subordinates.length > 0
                    ? `本人及 ${subordinates.length} 名下属（${subordinates.map((s) => accountDisplayName(s)).join('、')}）`
                    : '仅本人负责的业务（当前无直属下属）'}
              </p>
            </div>
            <div className="pa-drawer-subpanel__group">
              <div className="pa-drawer-subpanel__label">本地状态</div>
              <div className="pa-pill-row">
                {(['active', 'inactive'] as const).map((st) => (
                  <button
                    key={st}
                    className={`pa-role-pill${currentStatus === st ? ' is-active' : ''}`}
                    disabled={locked || savingKey === 'richer:status'}
                    type="button"
                    onClick={async () => {
                      setSavingKey('richer:status')
                      try {
                        const updated = await setRicherRole(account.id, currentRole, st)
                        setBusinessPerms((prev) => ({ ...prev, richer: { ok: true, data: updated } }))
                        emitPassAuthToast('Richer 本地状态已保存', 'success')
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
        </div>
      )
    }

    if (moduleKey === 'seal') {
      const res = businessPerms.seal
      if (!res) return <LoadingState message="正在读取 Seal 权限..." />
      if (!res.ok) return <ErrorState message={res.error.message} />
      const { profile, pagePermissions } = res.data
      const currentStatus: SealLocalStatus = profile?.status ?? 'active'
      const locked = account.isPlatformAdmin

      return (
        <div className="pa-drawer-subpanel">
          {pagePermissions ? renderPagePermissionsBlock(account.id, 'seal', pagePermissions, locked, (nextPp) => {
            setBusinessPerms((prev) => ({ ...prev, seal: { ok: true, data: { ...res.data, pagePermissions: nextPp } } }))
          }) : null}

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
                      emitPassAuthToast('Seal 本地状态已保存', 'success')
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
      )
    }

    return null
  }

  function renderPagePermissionsBlock<R extends string>(
    targetId: string,
    moduleKey: 'formdesk' | 'stoka' | 'seal' | 'richer' | 'pacta',
    state: AppPagePermissionState<R>,
    locked: boolean,
    onUpdated: (next: AppPagePermissionState<R>) => void,
  ) {
    if (!state.catalog.length) return null
    const isLocked = locked || state.locked
    return (
      <div className="pa-drawer-subpanel__group">
        <GranularPermissionChecklist
          catalog={state.catalog}
          disabled={isLocked || savingKey === `pp:${moduleKey}`}
          isPlatformAdmin={account?.isPlatformAdmin ?? false}
          selectedKeys={state.effectivePermissionKeys}
          onChange={async (nextKeys) => {
            setSavingKey(`pp:${moduleKey}`)
            try {
              const updated = await setAccountModulePermissions(targetId, moduleKey, nextKeys)
              if (updated.pagePermissions) {
                onUpdated(updated.pagePermissions as AppPagePermissionState<R>)
              } else {
                onUpdated({ ...state, effectivePermissionKeys: nextKeys })
              }
              emitPassAuthToast('细分权限已保存', 'success')
            } catch (error) {
              emitPassAuthToast(requestErrorMessage(error, '保存细分权限失败'), 'error')
            } finally {
              setSavingKey(null)
            }
          }}
        />
      </div>
    )
  }

  return (
    <>
      <Modal
        className="pa-member-modal"
        mobilePresentation="sheet"
        open={open}
        title={`${accountDisplayName(account)}`}
        onClose={onClose}
      >
        <div className="pa-drawer-top">
          <div className="pa-drawer-identity">
            <span className="pa-drawer-username">@{account.username}</span>
            <StatusBadge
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

        <div className="pa-drawer-tabs-wrap">
          <SegmentedControl
            ariaLabel="成员配置页签"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'apps', label: `软件权限 (${enabledCount}/${BUSINESS_APPS.length})` },
              { value: 'profile', label: '账号与归属' },
              { value: 'audit', label: '生效核查' },
            ]}
          />
        </div>

        {tab === 'apps' ? (
          <div className="pa-drawer-body">
            {!account.isPlatformAdmin && account.status === 'active' ? (
              <div className="pa-drawer-template-bar">
                <div className="pa-drawer-template-bar__left">
                  <span className="pa-drawer-template-bar__label">人员角色</span>
                  <ChoiceSelectControl
                    allLabel="按人单配"
                    disabled={savingKey === 'template'}
                    label="人员角色"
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
                      恢复角色一致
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
              <FieldFrame label="系统身份">
                <ChoiceSelectControl
                  disabled={isSelf}
                  label="系统身份"
                  options={[
                    { value: 'standard', label: '普通用户' },
                    { value: 'platform_admin', label: '系统管理员' },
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
                  <StatusBadge tone={account.feishuBound ? 'ok' : 'neutral'}>
                    {account.feishuBound ? '已绑定' : '未绑定'}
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
                <>
                  <div className="pa-danger-zone__actions">
                    <Button
                      icon={<KeyRound aria-hidden="true" size={14} />}
                      loading={savingKey === 'temp-password'}
                      onClick={() => void handleGenerateTempPassword()}
                    >
                      生成一次性临时密码
                    </Button>
                    <Button
                      aria-expanded={securityPanel.kind === 'reset-password'}
                      variant="danger-subtle"
                      onClick={() => {
                        if (securityPanel.kind === 'reset-password') clearSecurityPanel()
                        else openInlineResetPassword()
                      }}
                    >
                      重置密码
                    </Button>
                    <Button
                      aria-expanded={securityPanel.kind === 'toggle-status'}
                      loading={savingKey === 'status'}
                      variant={account.status === 'active' ? 'danger-subtle' : 'secondary'}
                      onClick={() => {
                        const nextStatus = account.status === 'active' ? 'disabled' : 'active'
                        if (securityPanel.kind === 'toggle-status') clearSecurityPanel()
                        else openInlineToggleStatus(nextStatus)
                      }}
                    >
                      {account.status === 'active' ? '停用账号' : '启用账号'}
                    </Button>
                  </div>

                  {securityPanel.kind === 'reset-password' ? (
                    <section
                      aria-label={`重置 ${accountDisplayName(account)} 的密码`}
                      className="pa-inline-security-card"
                    >
                      <div className="pa-inline-security-card__head">
                        <strong>重置 {accountDisplayName(account)} 的密码</strong>
                      </div>
                      <div className="pa-form-grid">
                        <Field
                          autoComplete="new-password"
                          label="新密码（至少 10 位，含字母与数字）"
                          revealable
                          showStrength
                          type="password"
                          value={newPasswordDraft}
                          onChange={setNewPasswordDraft}
                        />
                        <Field
                          label={`请输入目标用户名「${account.username}」确认`}
                          value={resetConfirmation}
                          onChange={setResetConfirmation}
                        />
                      </div>
                      <Checkbox checked={resetMustChange} onCheckedChange={setResetMustChange}>
                        <span>下次登录强制修改密码</span>
                      </Checkbox>
                      <div className="pa-inline-security-card__actions">
                        <Button onClick={clearSecurityPanel}>取消</Button>
                        <HoldConfirmButton
                          disabled={resetConfirmation.trim() !== account.username || newPasswordDraft.length < 10}
                          loading={savingKey === 'reset-password'}
                          variant="danger"
                          onConfirm={() => void handleManualResetPassword()}
                        >
                          确认重置
                        </HoldConfirmButton>
                      </div>
                    </section>
                  ) : null}

                  {securityPanel.kind === 'toggle-status' ? (
                    <section
                      aria-label={securityPanel.nextStatus === 'disabled' ? '停用账号' : '重新启用账号'}
                      className="pa-inline-security-card"
                    >
                      <div className="pa-inline-security-card__head">
                        <strong>{securityPanel.nextStatus === 'disabled' ? '停用账号' : '重新启用账号'}</strong>
                      </div>
                      <p className="pa-muted-note">
                        {securityPanel.nextStatus === 'disabled'
                          ? `停用后，${accountDisplayName(account)} 将立即下线且无法登录任何 Trada 软件。`
                          : `启用后，${accountDisplayName(account)} 将恢复登录与已有授权。`}
                      </p>
                      <Field
                        label={`请输入目标用户名「${account.username}」确认`}
                        value={statusConfirmation}
                        onChange={setStatusConfirmation}
                      />
                      <div className="pa-inline-security-card__actions">
                        <Button onClick={clearSecurityPanel}>取消</Button>
                        <Button
                          disabled={statusConfirmation.trim() !== account.username}
                          loading={savingKey === 'status'}
                          variant={securityPanel.nextStatus === 'disabled' ? 'danger' : 'secondary'}
                          onClick={() => void handleConfirmToggleAccountStatus(securityPanel.nextStatus)}
                        >
                          {securityPanel.nextStatus === 'disabled' ? '确认停用' : '确认启用'}
                        </Button>
                      </div>
                    </section>
                  ) : null}

                  {securityPanel.kind === 'temp-password' ? (
                    <section
                      aria-label="一次性临时密码已生成"
                      className="pa-inline-security-card pa-inline-security-card--credential"
                    >
                      <div className="pa-inline-security-card__head">
                        <strong>一次性临时密码已生成</strong>
                        <span className="pa-muted-note">
                          {securityPanel.source === 'manual-reset'
                            ? '密码已重置，请将以下凭证安全交付给成员。'
                            : '请将以下临时凭证安全交付给成员，对方首次登录后必须修改密码。'}
                        </span>
                      </div>
                      <div className="pa-credential-box pa-credential-box--inline">
                        <div>
                          <span>用户名</span>
                          <strong>{securityPanel.credential.username}</strong>
                        </div>
                        <div>
                          <span>临时密码</span>
                          <code className="pa-credential-code">{securityPanel.credential.password}</code>
                        </div>
                      </div>
                      <div className="pa-inline-security-card__actions">
                        <CopyButton
                          value={`用户名：${securityPanel.credential.username}\n临时密码：${securityPanel.credential.password}`}
                        />
                        <Button onClick={clearSecurityPanel}>我已保存</Button>
                      </div>
                    </section>
                  ) : null}
                </>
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
              <LoadingState motif="sync" message={`正在核查 ${BUSINESS_APPS.length} 款软件生效状态...`} />
            ) : auditError ? (
              <ErrorState message={auditError} />
            ) : (
              <>
                <div className="pa-audit-section">
                  <div className="pa-drawer-subpanel__label">{`${BUSINESS_APPS.length} 款业务软件生效状态核查`}</div>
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
                              <StatusBadge tone="ok">可进入</StatusBadge>
                            ) : (
                              <StatusBadge blocker={Boolean(status.readError)} tone={status.readError ? 'danger' : 'neutral'}>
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
      </Modal>

      {confirmDialog}
    </>
  )
}
