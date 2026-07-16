import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, ServerCog, ShieldCheck, SlidersHorizontal, UserPlus, X } from 'lucide-react'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'
import { Button, IconButton } from '@trada/ui/controls'
import { Modal, ModalActions, Page, Section, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'

import {
  createAccount,
  generateAccountTemporaryPassword,
  getBusinessPermissions,
  getModuleAccessStatus,
  getSystemConnections,
  listAccounts,
  listLoginRecords,
  resetAccountPassword,
  setAccountProfile,
  setFormDeskCustomerPermissions,
  setFormDeskPagePermissions,
  setFormDeskRole,
  setAccountStatus,
  setModuleGrant,
  setPlatformRoleLabel,
  setStokaBusinessRole,
  setStokaCustomerScope,
  setStokaDefaultManagedCustomers,
  setStokaPagePermissions,
  setSealPagePermissions,
  setSealRole,
  type AppPagePermissionState,
  type BusinessPermissionCatalogItem,
  type BusinessPermissionOverride,
  type AccountStatus,
  type AccountType,
  type AccountWithGrants,
  type BusinessPermissions,
  type FormDeskRole,
  type FormDeskBusinessPermissions,
  type LoginRecord,
  type ModuleAccessStatus,
  type ModuleAccessStatusResponse,
  type ModuleConnectionDiagnostic,
  type PublicAccount,
  type SealBusinessPermissions,
  type StokaBusinessPermissions,
  type StokaLocalStatus,
  type StokaRole,
  type StokaRolePermissionItem,
} from '../api'
import { AccountTable } from '../components/AccountTable'
import type { TemporaryPasswordRowState } from '../components/AccountTable'
import { ToastMessage } from '../components/Toast'
import { FAPIAO_SHARED_TOOL, getFapiaoAccessState } from '../sharedToolAccess'

interface IdManagerProps {
  currentAccount: PublicAccount
  onCurrentAccountChange?: (account: AccountWithGrants) => void
}

type ModuleFilter = 'all' | ModuleKey | typeof FAPIAO_SHARED_TOOL.key
type StatusFilter = 'all' | AccountStatus

const STOKA_ROLE_OPTIONS: Array<{ value: StokaRole; label: string }> = [
  { value: 'admin', label: '管理员' },
  { value: 'planner', label: '计划员' },
  { value: 'sales_assistant', label: '销售助理' },
  { value: 'key_account', label: 'KA' },
  { value: 'upstream_china', label: '库存更新员' },
  { value: 'upstream_singapore', label: '船期计划员' },
  { value: 'dashboard_viewer', label: '总览看板' },
]

const FORMDESK_ROLE_OPTIONS: Array<{ value: FormDeskRole; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '可管理制单台资料、客户权限和单据流程' },
  { value: 'user', label: '制单员', description: '按客户权限处理制单、资料和导出' },
  { value: 'guest', label: '访客', description: '只保留受限查看能力' },
]

const SEAL_ROLE_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '可维护用印资料和公共资产' },
  { value: 'operator', label: '用印员', description: '可处理日常用印和归档流程' },
  { value: 'viewer', label: '查阅员', description: '只保留用印记录查阅能力' },
]

const MODULE_LABELS: Record<ModuleKey, string> = {
  formdesk: 'FormDesk',
  stoka: 'Stoka',
  seal: 'Seal',
}

const MODULE_OPTIONS: Array<{ key: ModuleKey; label: string }> = MODULE_KEYS.map((key) => ({
  key,
  label: MODULE_LABELS[key],
}))

type RoleLabelProject =
  | { key: 'passauth'; label: 'PassAuth'; kind: 'platform' }
  | { key: ModuleKey; label: string; kind: 'module'; moduleKey: ModuleKey }

type RoleLabelProjectKey = RoleLabelProject['key']

interface RoleLabelSnapshot {
  isLoadingStokaRole?: boolean
  stokaRole?: StokaRole
  stokaError?: string
}

type RoleLabelSnapshots = Record<string, RoleLabelSnapshot>

const ROLE_LABEL_PROJECTS: RoleLabelProject[] = [
  { key: 'passauth', label: 'PassAuth', kind: 'platform' },
  ...MODULE_OPTIONS.map((module) => ({
    key: module.key,
    label: module.label,
    kind: 'module' as const,
    moduleKey: module.key,
  })),
]

function emptyGrantDraft(): Record<ModuleKey, boolean> {
  return Object.fromEntries(MODULE_KEYS.map((key) => [key, false])) as Record<ModuleKey, boolean>
}

function emptyGrantRoleLabelDraft(): Record<ModuleKey, string> {
  return Object.fromEntries(MODULE_KEYS.map((key) => [key, ''])) as Record<ModuleKey, string>
}

function accountStatusLabel(status: AccountStatus) {
  return status === 'active' ? '启用' : '停用'
}

function accountDisplayName(account: PublicAccount) {
  return account.displayName?.trim() || account.username
}

function accountTypeFromAccount(account: PublicAccount): AccountType {
  return account.isPlatformAdmin ? 'platform_admin' : 'standard'
}

function stokaLocalStatusLabel(status: StokaLocalStatus) {
  return status === 'active' ? '启用' : '停用'
}

function stokaRoleLabel(role: StokaRole) {
  return STOKA_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role
}

function formDeskRoleLabel(role: FormDeskRole | string | undefined) {
  return FORMDESK_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

function formDeskRoleDescription(role: FormDeskRole | string | undefined) {
  return FORMDESK_ROLE_OPTIONS.find((option) => option.value === role)?.description ?? '模块未返回这个角色的说明'
}

function sealRoleLabel(role: string | undefined) {
  return SEAL_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

function sealRoleDescription(role: string | undefined) {
  return SEAL_ROLE_OPTIONS.find((option) => option.value === role)?.description ?? '模块未返回这个角色的说明'
}

function stokaRoleDescription(role: StokaRole | undefined) {
  const label = role ? stokaRoleLabel(role) : '未返回'
  return `${label}：权限由 Stoka 角色默认值叠加用户级 override 得出`
}

function accountMatchesModule(account: AccountWithGrants, moduleFilter: ModuleFilter) {
  if (moduleFilter === 'all') {
    return true
  }

  if (moduleFilter === FAPIAO_SHARED_TOOL.key) {
    return getFapiaoAccessState(account).available
  }

  return account.grants.some((grant) => grant.moduleKey === moduleFilter && grant.enabled)
}

function compareAccountsByType(left: AccountWithGrants, right: AccountWithGrants) {
  if (left.isPlatformAdmin !== right.isPlatformAdmin) {
    return left.isPlatformAdmin ? -1 : 1
  }

  return (
    accountDisplayName(left).localeCompare(accountDisplayName(right), 'zh-CN') ||
    left.username.localeCompare(right.username, 'zh-CN')
  )
}

function accountGrantEnabled(account: AccountWithGrants, moduleKey: ModuleKey) {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ?? false
}

function accountGrantRoleLabel(account: AccountWithGrants, moduleKey: ModuleKey) {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.roleLabel?.trim() ?? ''
}

function platformRoleLabel(account: PublicAccount) {
  return account.platformRoleLabel?.trim() ?? ''
}

function platformDefaultRoleLabel(account: PublicAccount) {
  return account.isPlatformAdmin ? '平台管理员' : '普通用户'
}

function moduleDefaultRoleLabel(account: PublicAccount, moduleKey: ModuleKey, snapshot?: RoleLabelSnapshot) {
  if (moduleKey === 'formdesk') {
    return account.username
  }

  if (moduleKey === 'stoka') {
    if (snapshot?.stokaRole) {
      return stokaRoleLabel(snapshot.stokaRole)
    }

    return snapshot?.isLoadingStokaRole ? '正在读取 Stoka 角色' : 'Stoka 角色未初始化'
  }

  return account.isPlatformAdmin ? '平台管理员 · 公共印章维护' : 'Seal 用户 · 签名维护'
}

function projectDefaultRoleLabel(account: PublicAccount, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return project.kind === 'platform'
    ? platformDefaultRoleLabel(account)
    : moduleDefaultRoleLabel(account, project.moduleKey, snapshots[account.id])
}

function projectRoleLabelOverride(account: AccountWithGrants, project: RoleLabelProject) {
  return project.kind === 'platform' ? platformRoleLabel(account) : accountGrantRoleLabel(account, project.moduleKey)
}

function resolvedProjectRoleLabel(account: AccountWithGrants, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return projectRoleLabelOverride(account, project) || projectDefaultRoleLabel(account, project, snapshots)
}

function roleLabelDraftKey(accountId: string, projectKey: RoleLabelProjectKey) {
  return `${accountId}:${projectKey}`
}

function currentProjectRoleLabelText(account: AccountWithGrants, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return `当前显示：${resolvedProjectRoleLabel(account, project, snapshots)}`
}

function currentModuleRoleLabelText(account: AccountWithGrants, moduleKey: ModuleKey, snapshots: RoleLabelSnapshots) {
  return currentProjectRoleLabelText(account, ROLE_LABEL_PROJECTS.find((project) => project.key === moduleKey)!, snapshots)
}

function sameStringSet(left: string[], right: string[]) {
  if (left.length !== right.length) return false

  const normalizedLeft = [...left].sort()
  const normalizedRight = [...right].sort()

  return normalizedLeft.every((value, index) => value === normalizedRight[index])
}

function emptyPermissionOverride(): BusinessPermissionOverride {
  return { allow: [], deny: [] }
}

function normalizeOverride(overrides: BusinessPermissionOverride | null | undefined): BusinessPermissionOverride {
  return {
    allow: [...new Set(overrides?.allow ?? [])],
    deny: [...new Set(overrides?.deny ?? [])],
  }
}

function samePermissionOverride(left: BusinessPermissionOverride, right: BusinessPermissionOverride) {
  return sameStringSet(left.allow, right.allow) && sameStringSet(left.deny, right.deny)
}

function orderedPermissionItems(
  catalog: BusinessPermissionCatalogItem[],
  keys: string[],
): BusinessPermissionCatalogItem[] {
  const keySet = new Set(keys)
  const fromCatalog = catalog.filter((item) => keySet.has(item.key))
  const catalogKeys = new Set(fromCatalog.map((item) => item.key))
  const missingItems = keys
    .filter((key) => !catalogKeys.has(key))
    .map((key) => ({ key, label: key, group: '其它' }))

  return [...fromCatalog, ...missingItems]
}

function effectivePermissionKeys(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return []
  if (pagePermissions.locked) return pagePermissions.effectivePermissionKeys

  const denyKeys = new Set(overrides.deny)
  const effective = new Set(pagePermissions.roleDefaultPermissionKeys)

  for (const key of overrides.allow) {
    effective.add(key)
  }

  for (const key of denyKeys) {
    effective.delete(key)
  }

  return orderedPermissionItems(pagePermissions.catalog, [...effective]).map((item) => item.key)
}

function pagePermissionEffectiveLabels(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return '未返回'

  const labels = orderedPermissionItems(
    pagePermissions.catalog,
    effectivePermissionKeys(pagePermissions, overrides),
  ).map((item) => item.label)

  return labels.length > 0 ? labels.join('、') : '无'
}

function pagePermissionGroupEntries(catalog: BusinessPermissionCatalogItem[]) {
  const groups = new Map<string, BusinessPermissionCatalogItem[]>()

  for (const item of catalog) {
    const group = item.group || '未分组'
    groups.set(group, [...(groups.get(group) ?? []), item])
  }

  return [...groups.entries()]
}

function updateOverrideValue(
  currentOverride: BusinessPermissionOverride,
  key: string,
  effect: keyof BusinessPermissionOverride,
  enabled: boolean,
) {
  const next = normalizeOverride(currentOverride)
  const oppositeEffect: keyof BusinessPermissionOverride = effect === 'allow' ? 'deny' : 'allow'

  next[effect] = enabled
    ? [...new Set([...next[effect], key])]
    : next[effect].filter((currentKey) => currentKey !== key)
  if (enabled) {
    next[oppositeEffect] = next[oppositeEffect].filter((currentKey) => currentKey !== key)
  }

  return next
}

function mergeGrant(account: AccountWithGrants, grant: ModuleGrant): AccountWithGrants {
  return {
    ...account,
    grants: account.grants.map((currentGrant) =>
      currentGrant.moduleKey === grant.moduleKey
        ? { ...grant, roleLabel: grant.roleLabel?.trim() || undefined }
        : currentGrant,
    ),
  }
}

function rolePermissionDetails(
  permissions: StokaBusinessPermissions | null,
  role: StokaRole,
): StokaRolePermissionItem[] {
  const roleSet = (permissions?.rolePermissions ?? []).find((permissionSet) => permissionSet.role === role)

  if (roleSet) {
    return roleSet.permissions
  }

  const profile = permissions?.profile
  return profile?.modulePermissions.role === role ? profile.modulePermissions.permissions : []
}

function moduleData<T>(result: BusinessPermissions[keyof BusinessPermissions] | null | undefined): T | null {
  return result?.ok ? (result.data as T) : null
}

function moduleErrorMessage(result: BusinessPermissions[keyof BusinessPermissions] | null | undefined) {
  return result && !result.ok ? result.error.message : ''
}

function ModuleUnavailableState({ error, message }: { error?: string; message: string }) {
  return error
    ? <ErrorState message={error} />
    : <EmptyState title={null} message={message} />
}

function moduleAccessFollowUp(status: ModuleAccessStatus | null | undefined) {
  return status?.grantEnabled && !status.profileLinked ? 'PassAuth 会自动初始化模块资料；如果持续出现，请检查模块内部管理连接' : ''
}

function moduleAccessPillLabel(status: ModuleAccessStatus | null | undefined) {
  if (!status) {
    return '待检查'
  }

  return status.canOpen ? '可进入' : '不可进入'
}

function moduleAccessPillClass(status: ModuleAccessStatus | null | undefined) {
  return `status-pill ${status?.canOpen ? 'status-active' : 'status-disabled'}`
}

function moduleAccessReason(status: ModuleAccessStatus | null | undefined) {
  if (!status) {
    return '状态暂未返回'
  }

  return status.blockingReason ?? '已满足进入条件'
}

function connectionStatusLabel(status: ModuleConnectionDiagnostic['status']) {
  if (status === 'ok') return '连接正常'
  if (status === 'unconfigured') return '未配置'
  if (status === 'unauthorized') return '认证失败'
  if (status === 'forbidden') return '权限拒绝'
  if (status === 'not_found') return '接口不存在'
  if (status === 'module_error') return '模块错误'
  return '连接失败'
}

function formatLoginTime(value: string) {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return value
  }

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  const second = String(date.getSeconds()).padStart(2, '0')
  return `${year}/${month}/${day} ${hour}:${minute}:${second}`
}

function formatTemporaryCredential(credential: TemporaryPasswordRowState['credential']) {
  return `username: ${credential.username}\npassword: ${credential.password}`
}

export function IdManager({ currentAccount, onCurrentAccountChange }: IdManagerProps) {
  const [accounts, setAccounts] = useState<AccountWithGrants[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [temporaryPasswords, setTemporaryPasswords] = useState<Record<string, TemporaryPasswordRowState>>({})
  const [resettingAccountId, setResettingAccountId] = useState<string | null>(null)
  const [hasUnsavedDetailChanges, setHasUnsavedDetailChanges] = useState(false)
  const [usernameFilter, setUsernameFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [moduleFilter, setModuleFilter] = useState<ModuleFilter>('all')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  const [roleLabelManagerOpen, setRoleLabelManagerOpen] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newAccountType, setNewAccountType] = useState<AccountType>('standard')
  const [createMessage, setCreateMessage] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [bulkRoleLabelDrafts, setBulkRoleLabelDrafts] = useState<Record<string, string>>({})
  const [bulkRoleLabelDirtyKeys, setBulkRoleLabelDirtyKeys] = useState<Set<string>>(() => new Set())
  const [bulkRoleLabelMessage, setBulkRoleLabelMessage] = useState('')
  const [isSavingBulkRoleLabels, setIsSavingBulkRoleLabels] = useState(false)
  const [roleLabelSnapshots, setRoleLabelSnapshots] = useState<RoleLabelSnapshots>({})
  const saveSelectedAccountRef = useRef<(() => Promise<boolean>) | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  useEffect(() => {
    async function load() {
      setIsLoading(true)
      setError('')

      try {
        const response = await listAccounts()
        setAccounts(response.accounts)
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : '无法加载账号')
      } finally {
        setIsLoading(false)
      }
    }

    void load()
  }, [])

  const filteredAccounts = useMemo(() => {
    const normalizedUsername = usernameFilter.trim().toLowerCase()

    return accounts
      .filter((account) => {
        const matchesUsername = normalizedUsername
          ? `${accountDisplayName(account)} ${account.username}`.toLowerCase().includes(normalizedUsername)
          : true
        const matchesStatus = statusFilter === 'all' || account.status === statusFilter

        return matchesUsername && matchesStatus && accountMatchesModule(account, moduleFilter)
      })
      .sort(compareAccountsByType)
  }, [accounts, moduleFilter, statusFilter, usernameFilter])

  const bulkRoleLabelAccounts = useMemo(() => [...accounts].sort(compareAccountsByType), [accounts])

  const selectedAccount = accounts.find((account) => account.id === selectedAccountId) ?? null

  const updateStokaRoleSnapshot = useCallback((accountId: string, role: StokaRole | null, error = '') => {
    setRoleLabelSnapshots((currentSnapshots) => ({
      ...currentSnapshots,
      [accountId]: {
        isLoadingStokaRole: false,
        ...(role ? { stokaRole: role } : {}),
        ...(!role && error ? { stokaError: error } : {}),
      },
    }))
  }, [])

  const loadRoleLabelSnapshots = useCallback(async (targetAccounts: AccountWithGrants[]) => {
    if (targetAccounts.length === 0) {
      return
    }

    const uniqueAccounts = Array.from(new Map(targetAccounts.map((account) => [account.id, account])).values())

    setRoleLabelSnapshots((currentSnapshots) => {
      const nextSnapshots = { ...currentSnapshots }

      for (const account of uniqueAccounts) {
        nextSnapshots[account.id] = {
          ...nextSnapshots[account.id],
          isLoadingStokaRole: true,
        }
      }

      return nextSnapshots
    })

    const results = await Promise.allSettled(
      uniqueAccounts.map(async (account) => {
        const response = await getBusinessPermissions(account.id)
        const stoka = moduleData<StokaBusinessPermissions>(response.stoka)

        return {
          accountId: account.id,
          error: moduleErrorMessage(response.stoka),
          role: stoka?.profile?.role ?? null,
        }
      }),
    )

    setRoleLabelSnapshots((currentSnapshots) => {
      const nextSnapshots = { ...currentSnapshots }

      results.forEach((result, index) => {
        const accountId = uniqueAccounts[index].id

        if (result.status === 'fulfilled') {
          nextSnapshots[accountId] = {
            isLoadingStokaRole: false,
            ...(result.value.role ? { stokaRole: result.value.role } : {}),
            ...(!result.value.role ? { stokaError: result.value.error || 'Stoka 角色未初始化' } : {}),
          }
          return
        }

        nextSnapshots[accountId] = {
          isLoadingStokaRole: false,
          stokaError: result.reason instanceof Error ? result.reason.message : 'Stoka 角色读取失败',
        }
      })

      return nextSnapshots
    })
  }, [])

  useEffect(() => {
    if (!roleLabelManagerOpen) {
      return
    }

    void loadRoleLabelSnapshots(bulkRoleLabelAccounts)
  }, [bulkRoleLabelAccounts, loadRoleLabelSnapshots, roleLabelManagerOpen])

  useEffect(() => {
    setBulkRoleLabelDrafts((currentDrafts) => {
      const nextDrafts: Record<string, string> = {}

      for (const account of accounts) {
        for (const project of ROLE_LABEL_PROJECTS) {
          const draftKey = roleLabelDraftKey(account.id, project.key)
          const savedRoleLabel = projectRoleLabelOverride(account, project)
          nextDrafts[draftKey] = bulkRoleLabelDirtyKeys.has(draftKey)
            ? currentDrafts[draftKey] ?? savedRoleLabel
            : savedRoleLabel
        }
      }

      return nextDrafts
    })
  }, [accounts, bulkRoleLabelDirtyKeys])

  const bulkRoleLabelChangeCount = useMemo(() => {
    let changeCount = 0

    for (const account of bulkRoleLabelAccounts) {
      for (const project of ROLE_LABEL_PROJECTS) {
        const draftKey = roleLabelDraftKey(account.id, project.key)
        const draftValue = bulkRoleLabelDrafts[draftKey] ?? projectRoleLabelOverride(account, project)

        if (draftValue.trim() !== projectRoleLabelOverride(account, project)) {
          changeCount += 1
        }
      }
    }

    return changeCount
  }, [bulkRoleLabelAccounts, bulkRoleLabelDrafts])

  async function updateGrant(moduleKey: ModuleKey, enabled: boolean, confirmation?: string, roleLabel?: string) {
    if (!selectedAccount) {
      throw new Error('请先选择账号')
    }

    const response = await setModuleGrant(selectedAccount.id, moduleKey, enabled, confirmation, roleLabel)
    setAccounts((currentAccounts) =>
      currentAccounts.map((account) => (account.id === selectedAccount.id ? mergeGrant(account, response.grant) : account)),
    )

    return response.grant
  }

  function updateBulkRoleLabel(account: AccountWithGrants, project: RoleLabelProject, value: string) {
    const draftKey = roleLabelDraftKey(account.id, project.key)
    const savedRoleLabel = projectRoleLabelOverride(account, project)

    setBulkRoleLabelDrafts((currentDrafts) => ({
      ...currentDrafts,
      [draftKey]: value,
    }))
    setBulkRoleLabelDirtyKeys((currentKeys) => {
      const nextKeys = new Set(currentKeys)
      if (value.trim() === savedRoleLabel) {
        nextKeys.delete(draftKey)
      } else {
        nextKeys.add(draftKey)
      }
      return nextKeys
    })
    setBulkRoleLabelMessage('')
  }

  async function saveBulkRoleLabels() {
    const changes: Array<{ account: AccountWithGrants; project: RoleLabelProject; roleLabel: string }> = []

    for (const account of bulkRoleLabelAccounts) {
      for (const project of ROLE_LABEL_PROJECTS) {
        const draftKey = roleLabelDraftKey(account.id, project.key)
        const roleLabel = (bulkRoleLabelDrafts[draftKey] ?? projectRoleLabelOverride(account, project)).trim()

        if (roleLabel !== projectRoleLabelOverride(account, project)) {
          changes.push({ account, project, roleLabel })
        }
      }
    }

    if (changes.length === 0) {
      setBulkRoleLabelMessage('没有未保存的角色文字')
      return
    }

    setIsSavingBulkRoleLabels(true)
    setBulkRoleLabelMessage('')

    try {
      for (const change of changes) {
        if (change.project.kind === 'platform') {
          const response = await setPlatformRoleLabel(change.account.id, change.roleLabel)
          setAccounts((currentAccounts) =>
            currentAccounts.map((account) => (account.id === response.account.id ? response.account : account)),
          )
          if (response.account.id === currentAccount.id) {
            onCurrentAccountChange?.(response.account)
          }
        } else {
          const response = await setModuleGrant(
            change.account.id,
            change.project.moduleKey,
            accountGrantEnabled(change.account, change.project.moduleKey),
            undefined,
            change.roleLabel,
          )
          setAccounts((currentAccounts) =>
            currentAccounts.map((account) => (account.id === change.account.id ? mergeGrant(account, response.grant) : account)),
          )
        }
      }

      setBulkRoleLabelDirtyKeys(new Set())
      setBulkRoleLabelMessage(`已保存 ${changes.length} 项角色文字`)
    } catch (requestError) {
      setBulkRoleLabelMessage(requestError instanceof Error ? requestError.message : '角色文字保存失败')
    } finally {
      setIsSavingBulkRoleLabels(false)
    }
  }

  function updateAccountStatusInState(account: PublicAccount) {
    setAccounts((currentAccounts) =>
      currentAccounts.map((currentAccount) =>
        currentAccount.id === account.id ? { ...currentAccount, ...account } : currentAccount,
      ),
    )
  }

  const registerDetailSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
    saveSelectedAccountRef.current = handler
  }, [])

  async function selectAccount(account: AccountWithGrants) {
    if (selectedAccountId && selectedAccountId !== account.id && hasUnsavedDetailChanges) {
      const shouldSave = await confirm({
        title: '保存未保存的修改？',
        message: '切换账号前保存当前账号的未保存修改。',
        confirmLabel: '保存并继续',
        confirmVariant: 'primary',
      })

      if (!shouldSave) {
        return
      }

      const saved = await saveSelectedAccountRef.current?.()
      if (!saved) {
        return
      }
    }

    setSelectedAccountId(account.id)
    setHasUnsavedDetailChanges(false)
    void loadRoleLabelSnapshots([account])
  }

  async function closeAccountDetail() {
    if (hasUnsavedDetailChanges) {
      const shouldSave = await confirm({
        title: '保存未保存的修改？',
        message: '关闭账号详情前保存当前账号的未保存修改。',
        confirmLabel: '保存并继续',
        confirmVariant: 'primary',
      })

      if (!shouldSave) {
        return
      }

      const saved = await saveSelectedAccountRef.current?.()
      if (!saved) {
        return
      }
    }

    setSelectedAccountId(null)
    setHasUnsavedDetailChanges(false)
  }

  async function submitNewAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCreateMessage('')
    setIsCreating(true)

    try {
      const response = await createAccount(newUsername, newDisplayName, newPassword, newAccountType)
      setAccounts((currentAccounts) => [...currentAccounts, response.account])
      setSelectedAccountId(response.account.id)
      setNewUsername('')
      setNewDisplayName('')
      setNewPassword('')
      setNewAccountType('standard')
      setHasUnsavedDetailChanges(false)
      setCreateMessage('账号已创建。请在详情中开通模块访问和业务权限。')
      setCreateAccountOpen(false)
    } catch (requestError) {
      setCreateMessage(requestError instanceof Error ? requestError.message : '账号创建失败')
    } finally {
      setIsCreating(false)
    }
  }

  async function resetTemporaryPassword(account: AccountWithGrants) {
    setResettingAccountId(account.id)
    setError('')

    try {
      const response = await generateAccountTemporaryPassword(account.id)
      setAccounts((currentAccounts) =>
        currentAccounts.map((currentAccount) =>
          currentAccount.id === response.account.id ? response.account : currentAccount,
        ),
      )
      setTemporaryPasswords((currentPasswords) => ({
        ...currentPasswords,
        [account.id]: {
          credential: response.credential,
          copied: false,
        },
      }))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '临时密码生成失败')
    } finally {
      setResettingAccountId(null)
    }
  }

  async function copyTemporaryPassword(account: AccountWithGrants) {
    const temporaryPassword = temporaryPasswords[account.id]

    if (!temporaryPassword) {
      return
    }

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable')
      }

      await navigator.clipboard.writeText(formatTemporaryCredential(temporaryPassword.credential))
      setTemporaryPasswords((currentPasswords) => ({
        ...currentPasswords,
        [account.id]: {
          ...temporaryPassword,
          copied: true,
        },
      }))
    } catch {
      setError('无法复制临时密码，请手动复制')
    }
  }

  const canCreateAccount = newUsername.trim().length >= 2 && newPassword.length >= 8 && !isCreating

  return (
    <Page
      className="manager-screen"
      title="权限管理"
      action={(
        <div className="admin-header-actions">
          <Button icon={<ServerCog aria-hidden="true" size={15} />} onClick={() => setShowDiagnostics(true)}>
            打开诊断
          </Button>
          <Button icon={<SlidersHorizontal aria-hidden="true" size={15} />} onClick={() => setRoleLabelManagerOpen(true)}>
            编辑用户角色
          </Button>
          <Button
            icon={<UserPlus aria-hidden="true" size={15} />}
            variant="primary"
            onClick={() => {
              setCreateMessage('')
              setCreateAccountOpen(true)
            }}
          >
            新增账号
          </Button>
          <span className="admin-badge">
            <ShieldCheck aria-hidden="true" size={16} />
            平台管理员
          </span>
        </div>
      )}
    >

      <ToastMessage value={createMessage} />

      <section className="filters-bar" aria-label="账号筛选">
        <label className="search-field">
          <Search aria-hidden="true" size={16} />
          <span className="sr-only">按显示名或用户名筛选</span>
          <input
            aria-label="按显示名或用户名筛选"
            placeholder="筛选显示名或用户名"
            value={usernameFilter}
            onChange={(event) => setUsernameFilter(event.target.value)}
          />
        </label>
        <label>
          状态
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
            <option value="all">全部状态</option>
            <option value="active">启用</option>
            <option value="disabled">停用</option>
          </select>
        </label>
        <label>
          模块访问
          <select value={moduleFilter} onChange={(event) => setModuleFilter(event.target.value as ModuleFilter)}>
            <option value="all">全部模块</option>
            {MODULE_OPTIONS.map((module) => (
              <option key={module.key} value={module.key}>
                已开通 {module.label}
              </option>
            ))}
            <option value={FAPIAO_SHARED_TOOL.key}>已开通 {FAPIAO_SHARED_TOOL.label}</option>
          </select>
        </label>
      </section>

      {error ? <ErrorState message={error} /> : null}
      {isLoading ? <LoadingState message="正在加载账号..." /> : null}

      <div className="manager-layout">
        <section className="table-panel" aria-labelledby="account-table-title">
          <div className="panel-heading table-panel-heading">
            <div className="panel-title-row">
              <h2 id="account-table-title">账号列表</h2>
            </div>
          </div>
          <AccountTable
            accounts={filteredAccounts}
            currentAccountId={currentAccount.id}
            resettingAccountId={resettingAccountId}
            selectedAccountId={selectedAccountId}
            temporaryPasswords={temporaryPasswords}
            onCopyTemporaryPassword={(account) => void copyTemporaryPassword(account)}
            onGenerateTemporaryPassword={(account) => void resetTemporaryPassword(account)}
            onSelect={(account) => void selectAccount(account)}
          />
        </section>

        <AccountDetailPanel
          account={selectedAccount}
          isCurrentAccount={selectedAccount?.id === currentAccount.id}
          roleLabelSnapshot={selectedAccount ? roleLabelSnapshots[selectedAccount.id] : undefined}
          onClose={() => void closeAccountDetail()}
          onGrantChange={updateGrant}
          onPasswordReset={async (accountId, newPassword, confirmation, mustChangePassword) => {
            const response = await resetAccountPassword(
              accountId,
              newPassword,
              confirmation,
              mustChangePassword,
            )
            updateAccountStatusInState(response.account)
          }}
          onDirtyChange={setHasUnsavedDetailChanges}
          onStokaRoleSnapshot={updateStokaRoleSnapshot}
          onProfileChange={async (account, displayName, accountType, confirmation) => {
            const response = await setAccountProfile(account.id, displayName, accountType, confirmation)
            updateAccountStatusInState(response.account)
          }}
          onRegisterSaveHandler={registerDetailSaveHandler}
          onStatusChange={async (account, status, confirmation) => {
            const response = await setAccountStatus(account.id, status, confirmation)
            updateAccountStatusInState(response.account)
          }}
        />
      </div>

      {showDiagnostics ? (
        <Section
          title="权限管理诊断"
          description="只读检查登录记录和模块内部管理接口状态。"
        >
          <SystemConnectionsPanel />
          <LoginRecordsPanel />
        </Section>
      ) : null}

      {roleLabelManagerOpen ? (
        <RoleLabelManagerDialog
          accounts={bulkRoleLabelAccounts}
          changeCount={bulkRoleLabelChangeCount}
          drafts={bulkRoleLabelDrafts}
          isSaving={isSavingBulkRoleLabels}
          message={bulkRoleLabelMessage}
          roleLabelSnapshots={roleLabelSnapshots}
          onChange={updateBulkRoleLabel}
          onClose={() => setRoleLabelManagerOpen(false)}
          onSave={() => void saveBulkRoleLabels()}
        />
      ) : null}

      <Modal
        className="create-account-dialog"
        open={createAccountOpen}
        title="新增账号"
        onClose={() => setCreateAccountOpen(false)}
      >
        <p className="eyebrow">PassAuth</p>
        <div className="account-dialog-body create-account-dialog-body">
          <form id="create-account-form" className="create-account-form" onSubmit={(event) => void submitNewAccount(event)}>
            <label>
              用户名
              <input
                autoComplete="username"
                value={newUsername}
                onChange={(event) => setNewUsername(event.target.value)}
              />
            </label>
            <label>
              显示名
              <input
                autoComplete="name"
                value={newDisplayName}
                onChange={(event) => setNewDisplayName(event.target.value)}
              />
            </label>
            <label>
              初始密码
              <input
                autoComplete="new-password"
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </label>
            <label>
              账户类型
              <select value={newAccountType} onChange={(event) => setNewAccountType(event.target.value as AccountType)}>
                <option value="standard">普通账号</option>
                <option value="platform_admin">平台管理员</option>
              </select>
            </label>
          </form>
          <ToastMessage value={createMessage} />
        </div>
        <ModalActions align="end">
          <Button onClick={() => setCreateAccountOpen(false)}>
            取消
          </Button>
          <Button disabled={!canCreateAccount} type="submit" form="create-account-form" variant="primary">
            创建账号
          </Button>
        </ModalActions>
      </Modal>
      {confirmDialog}
    </Page>
  )
}

function LoginRecordsPanel() {
  const [records, setRecords] = useState<LoginRecord[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let isCurrent = true

    async function load() {
      setIsLoading(true)
      setMessage('')

      try {
        const response = await listLoginRecords()
        if (!isCurrent) return
        setRecords(response.records)
      } catch (error) {
        if (!isCurrent) return
        setMessage(error instanceof Error ? error.message : '无法加载登录记录')
      } finally {
        if (isCurrent) {
          setIsLoading(false)
        }
      }
    }

    void load()

    return () => {
      isCurrent = false
    }
  }, [])

  return (
    <section className="login-records-panel" aria-labelledby="login-records-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h2 id="login-records-title">登录记录</h2>
        </div>
        <div className="panel-tools">
          <span className="muted">最近 200 条成功登录</span>
        </div>
      </div>
      {isLoading ? <LoadingState message="正在加载登录记录..." /> : null}
      {message ? <ErrorState message={message} /> : null}
      {!isLoading && !message && records.length === 0 ? (
        <EmptyState title={null} message="暂无登录记录。" />
      ) : null}
      {records.length > 0 ? (
        <div className="table-wrap">
          <table className="account-table login-records-table" aria-label="登录记录">
            <thead>
              <tr>
                <th>登录时间</th>
                <th>账号</th>
                <th>用户代理</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={record.id}>
                  <td>{formatLoginTime(record.loggedInAt)}</td>
                  <td>
                    <span className="account-display-name">{record.displayName || record.username}</span>
                    <span className="account-name">{record.username}</span>
                  </td>
                  <td>{record.userAgent || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  )
}

function SystemConnectionsPanel() {
  const [connections, setConnections] = useState<ModuleConnectionDiagnostic[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let isCurrent = true

    async function load() {
      setIsLoading(true)
      setMessage('')

      try {
        const response = await getSystemConnections()
        if (!isCurrent) return
        setConnections(response.connections)
      } catch (error) {
        if (!isCurrent) return
        setMessage(error instanceof Error ? error.message : '无法加载系统连接状态')
      } finally {
        if (isCurrent) {
          setIsLoading(false)
        }
      }
    }

    void load()

    return () => {
      isCurrent = false
    }
  }, [])

  return (
    <section className="system-connections-panel" aria-labelledby="system-connections-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h2 id="system-connections-title">系统连接</h2>
        </div>
        <div className="panel-tools">
          <span className="muted">只读诊断模块内部管理接口；不会显示 token 或修改连接配置。</span>
        </div>
      </div>
      {isLoading ? <LoadingState message="正在检查系统连接..." /> : null}
      {message ? <ErrorState message={message} /> : null}
      {!isLoading && !message && connections.length === 0 ? (
        <EmptyState title={null} message="暂无系统连接诊断结果。" />
      ) : null}
      {connections.length > 0 ? (
        <div className="system-connection-list">
          {connections.map((connection) => (
            <div className="system-connection-row" key={connection.moduleKey}>
              <div>
                <strong>{connection.label}</strong>
                <span>{connection.baseUrl ? `${connection.baseUrl.origin}${connection.baseUrl.path}` : '内部 URL 未配置'}</span>
              </div>
              <div>
                <span className={`status-pill ${connection.status === 'ok' ? 'status-active' : 'status-disabled'}`}>
                  {connectionStatusLabel(connection.status)}
                </span>
                {connection.message !== connectionStatusLabel(connection.status) ? <span>{connection.message}</span> : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

interface ModuleRoleLabelMatrixProps {
  accounts: AccountWithGrants[]
  changeCount: number
  drafts: Record<string, string>
  isSaving: boolean
  message: string
  roleLabelSnapshots: RoleLabelSnapshots
  onChange: (account: AccountWithGrants, project: RoleLabelProject, value: string) => void
  onSave: () => void
}

interface RoleLabelManagerDialogProps extends ModuleRoleLabelMatrixProps {
  onClose: () => void
}

function RoleLabelManagerDialog({
  accounts,
  changeCount,
  drafts,
  isSaving,
  message,
  roleLabelSnapshots,
  onChange,
  onClose,
  onSave,
}: RoleLabelManagerDialogProps) {
  return (
    <Modal className="role-label-dialog" open title="批量编辑左下角角色文字" onClose={onClose}>
      <p className="eyebrow">批量编辑</p>
      <p className="summary-copy">这些文字只用于各项目侧栏左下角显示，不改变模块业务权限。</p>
      <div className="role-label-dialog-header-actions">
        <span className="summary-copy">{changeCount > 0 ? `${changeCount} 项未保存` : '无未保存修改'}</span>
        <Button disabled={changeCount === 0 || isSaving} variant="primary" onClick={onSave}>
          {isSaving ? '保存中' : '保存角色文字'}
        </Button>
      </div>
      <div className="role-label-dialog-body">
        <ModuleRoleLabelMatrix
          accounts={accounts}
          changeCount={changeCount}
          drafts={drafts}
          isSaving={isSaving}
          message={message}
          roleLabelSnapshots={roleLabelSnapshots}
          onChange={onChange}
          onSave={onSave}
        />
      </div>
      <ModalActions align="end">
        <Button onClick={onClose}>
          关闭
        </Button>
      </ModalActions>
    </Modal>
  )
}

function ModuleRoleLabelMatrix({
  accounts,
  drafts,
  message,
  roleLabelSnapshots,
  onChange,
}: ModuleRoleLabelMatrixProps) {
  return (
    <section className="module-role-label-panel" aria-label="左下角角色文字">
      <div className="table-wrap">
        <table className="account-table module-role-label-table" aria-label="所有用户左下角角色文字">
          <thead>
            <tr>
              <th scope="col">账号</th>
              {ROLE_LABEL_PROJECTS.map((project) => (
                <th key={project.key} scope="col">{project.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <th scope="row">
                  <span className="account-display-name">{accountDisplayName(account)}</span>
                  <span className="account-name">{account.username}</span>
                </th>
                {ROLE_LABEL_PROJECTS.map((project) => {
                  const draftKey = roleLabelDraftKey(account.id, project.key)
                  const savedRoleLabel = projectRoleLabelOverride(account, project)
                  const draftValue = drafts[draftKey] ?? savedRoleLabel
                  const isDirty = draftValue.trim() !== savedRoleLabel
                  const defaultLabel = projectDefaultRoleLabel(account, project, roleLabelSnapshots)

                  return (
                    <td key={project.key}>
                      <label className="module-role-label-cell">
                        <span>{currentProjectRoleLabelText(account, project, roleLabelSnapshots)}</span>
                        <input
                          aria-label={`${account.username} 的 ${project.label} 左下角角色文字`}
                          maxLength={40}
                          placeholder={`留空使用：${defaultLabel}`}
                          value={draftValue}
                          onChange={(event) => onChange(account, project, event.target.value)}
                        />
                        {isDirty ? <strong>未保存</strong> : null}
                      </label>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {accounts.length === 0 ? <EmptyState title={null} message="暂无账号可编辑。" /> : null}
      {message ? <p className="module-role-label-message" role="status">{message}</p> : null}
      <ToastMessage value={message} />
    </section>
  )
}

interface AccountDetailPanelProps {
  account: AccountWithGrants | null
  isCurrentAccount: boolean
  roleLabelSnapshot?: RoleLabelSnapshot
  onClose: () => void
  onGrantChange: (moduleKey: ModuleKey, enabled: boolean, confirmation?: string, roleLabel?: string) => Promise<ModuleGrant>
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
  onStokaRoleSnapshot: (accountId: string, role: StokaRole | null, error?: string) => void
  onStatusChange: (account: AccountWithGrants, status: AccountStatus, confirmation: string) => Promise<void>
}

function AccountDetailPanel({
  account,
  isCurrentAccount,
  roleLabelSnapshot,
  onClose,
  onDirtyChange,
  onGrantChange,
  onPasswordReset,
  onProfileChange,
  onRegisterSaveHandler,
  onStokaRoleSnapshot,
  onStatusChange,
}: AccountDetailPanelProps) {
  const [draftDisplayName, setDraftDisplayName] = useState('')
  const [draftAccountType, setDraftAccountType] = useState<AccountType>('standard')
  const [draftGrantValues, setDraftGrantValues] = useState<Record<ModuleKey, boolean>>(() => emptyGrantDraft())
  const [draftGrantRoleLabels, setDraftGrantRoleLabels] = useState<Record<ModuleKey, string>>(() => emptyGrantRoleLabelDraft())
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
  const previousAccountIdRef = useRef<string | null>(null)
  const businessSaveHandlerRef = useRef<(() => Promise<boolean>) | null>(null)
  const accountDialogRef = useRef<HTMLElement | null>(null)
  const accountDialogOpenerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const accountDetailOpen = account !== null
  const activeAccountId = account?.id ?? null
  const fapiaoAccess = account ? getFapiaoAccessState(account) : null

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!activeAccountId || !accountDialogRef.current) return
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (activeElement && !accountDialogRef.current.contains(activeElement)) {
      accountDialogOpenerRef.current = activeElement
    }
    accountDialogRef.current.querySelector<HTMLButtonElement>('[aria-label="关闭账号详情"]')?.focus()
  }, [activeAccountId])

  useEffect(() => {
    if (!accountDetailOpen) return undefined

    const handleEscape = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (event.key !== 'Escape' || event.defaultPrevented || target?.closest('[aria-modal="true"]')) return
      event.preventDefault()
      onCloseRef.current()
    }
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('keydown', handleEscape)
      const opener = accountDialogOpenerRef.current
      accountDialogOpenerRef.current = null
      if (opener?.isConnected) {
        opener.focus()
      }
    }
  }, [accountDetailOpen])

  useEffect(() => {
    if (!account) {
      previousAccountIdRef.current = null
      setDraftDisplayName('')
      setDraftAccountType('standard')
      setDraftGrantValues(emptyGrantDraft())
      setDraftGrantRoleLabels(emptyGrantRoleLabelDraft())
      setDraftStatus('active')
      setSharedConfirmation('')
      setSharedMessage('')
      return
    }

    const isNewAccount = previousAccountIdRef.current !== account.id
    previousAccountIdRef.current = account.id

    setDraftDisplayName(accountDisplayName(account))
    setDraftAccountType(accountTypeFromAccount(account))
    setDraftGrantValues({
      formdesk: accountGrantEnabled(account, 'formdesk'),
      stoka: accountGrantEnabled(account, 'stoka'),
      seal: accountGrantEnabled(account, 'seal'),
    })
    setDraftGrantRoleLabels({
      formdesk: accountGrantRoleLabel(account, 'formdesk'),
      stoka: accountGrantRoleLabel(account, 'stoka'),
      seal: accountGrantRoleLabel(account, 'seal'),
    })
    setDraftStatus(account.status)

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

  const changedGrantKeys = useMemo(() => {
    if (!account) return []

    return MODULE_OPTIONS.filter(({ key }) => draftGrantValues[key] !== accountGrantEnabled(account, key)).map(
      ({ key }) => key,
    )
  }, [account, draftGrantValues])

  const changedGrantRoleLabelKeys = useMemo(() => {
    if (!account) return []

    return MODULE_OPTIONS.filter(({ key }) => draftGrantRoleLabels[key].trim() !== accountGrantRoleLabel(account, key)).map(
      ({ key }) => key,
    )
  }, [account, draftGrantRoleLabels])

  const hasDisplayNameChange = Boolean(account && draftDisplayName.trim() !== accountDisplayName(account))
  const hasAccountTypeChange = Boolean(account && draftAccountType !== accountTypeFromAccount(account))
  const hasStatusChange = Boolean(account && !isCurrentAccount && draftStatus !== account.status)
  const hasSharedChanges =
    changedGrantKeys.length > 0 ||
    changedGrantRoleLabelKeys.length > 0 ||
    hasStatusChange ||
    hasDisplayNameChange ||
    hasAccountTypeChange
  const requiresSharedConfirmation = Boolean(
    account &&
      (hasStatusChange || hasAccountTypeChange || changedGrantKeys.some((moduleKey) => !draftGrantValues[moduleKey])),
  )

  useEffect(() => {
    onDirtyChange(hasSharedChanges || businessPermissionDirty)
  }, [businessPermissionDirty, hasSharedChanges, onDirtyChange])

  const submitSharedChanges = useCallback(async () => {
    if (!account) return false

    const changedModules = MODULE_OPTIONS.filter(
      ({ key }) =>
        draftGrantValues[key] !== accountGrantEnabled(account, key) ||
        draftGrantRoleLabels[key].trim() !== accountGrantRoleLabel(account, key),
    ).map(({ key }) => key)
    const statusChanged = !isCurrentAccount && draftStatus !== account.status
    const displayNameChanged = draftDisplayName.trim() !== accountDisplayName(account)
    const accountTypeChanged = draftAccountType !== accountTypeFromAccount(account)
    const profileChanged = displayNameChanged || accountTypeChanged
    const needsConfirmation =
      statusChanged || accountTypeChanged || changedGrantKeys.some((moduleKey) => !draftGrantValues[moduleKey])

    if (changedModules.length === 0 && !statusChanged && !profileChanged) {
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

      for (const moduleKey of changedModules) {
        const enabled = draftGrantValues[moduleKey]
        const roleLabel = draftGrantRoleLabels[moduleKey].trim()
        const roleLabelChanged = roleLabel !== accountGrantRoleLabel(account, moduleKey)
        await onGrantChange(
          moduleKey,
          enabled,
          enabled ? undefined : sharedConfirmation,
          roleLabelChanged ? roleLabel : undefined,
        )
      }

      if (statusChanged) {
        await onStatusChange(account, draftStatus, sharedConfirmation)
      }

      setSharedConfirmation('')
      setSharedMessage(changedModules.length > 0 && !statusChanged && !profileChanged ? '模块访问开关已保存' : '账号设置已保存')
      return true
    } catch (error) {
      setSharedMessage(error instanceof Error ? error.message : '账号设置保存失败')
      return false
    } finally {
      setIsSavingShared(false)
    }
  }, [
    account,
    changedGrantKeys,
    draftAccountType,
    draftDisplayName,
    draftGrantRoleLabels,
    draftGrantValues,
    draftStatus,
    isCurrentAccount,
    onGrantChange,
    onProfileChange,
    onStatusChange,
    sharedConfirmation,
  ])

  const registerBusinessSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
    businessSaveHandlerRef.current = handler
  }, [])

  const submitAllChanges = useCallback(async () => {
    if (hasSharedChanges) {
      const sharedSaved = await submitSharedChanges()

      if (!sharedSaved) {
        return false
      }
    }

    if (businessPermissionDirty) {
      const businessSaved = await businessSaveHandlerRef.current?.()

      if (!businessSaved) {
        return false
      }
    }

    return true
  }, [businessPermissionDirty, hasSharedChanges, submitSharedChanges])

  useEffect(() => {
    onRegisterSaveHandler(submitAllChanges)

    return () => onRegisterSaveHandler(null)
  }, [onRegisterSaveHandler, submitAllChanges])

  if (!account) {
    return null
  }

  const activeAccount = account
  const activeAccountDisplayName = accountDisplayName(activeAccount)
  const canReset = temporaryPassword.trim().length >= 8 && resetConfirmation === activeAccount.username && !isResetting
  const canSaveAny =
    (hasSharedChanges || businessPermissionDirty) &&
    !isSavingShared &&
    (!requiresSharedConfirmation || sharedConfirmation === activeAccount.username)

  async function submitPasswordReset() {
    setIsResetting(true)
    setResetMessage('')

    try {
      await onPasswordReset(
        activeAccount.id,
        temporaryPassword.trim(),
        resetConfirmation,
        requirePasswordChange,
      )
      setResetMessage('密码重置完成')
      setTemporaryPassword('')
      setRequirePasswordChange(true)
      setResetConfirmation('')
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : '密码重置失败')
    } finally {
      setIsResetting(false)
    }
  }

  return (
    <div className="account-dialog-layer">
      <aside
        aria-modal="false"
        className="account-dialog trada-motion-surface trada-motion-surface--drawer"
        ref={accountDialogRef}
        role="dialog"
        aria-labelledby="account-detail-title"
      >
        <div className="detail-header">
          <div>
            <p className="eyebrow">账号</p>
            <h2 id="account-detail-title">
              账号设置：{activeAccountDisplayName}（{activeAccount.username}）
            </h2>
          </div>
          <IconButton icon={<X aria-hidden="true" size={16} />} label="关闭账号详情" onClick={onClose} />
        </div>

        <div className="account-dialog-body">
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
            </dl>

            <div className="shared-profile-grid">
              <label>
                显示名
                <input
                  value={draftDisplayName}
                  onChange={(event) => setDraftDisplayName(event.target.value)}
                />
              </label>
              <label>
                账户类型
                <select value={draftAccountType} onChange={(event) => setDraftAccountType(event.target.value as AccountType)}>
                  <option value="standard">普通账号</option>
                  <option value="platform_admin">平台管理员</option>
                </select>
              </label>
            </div>

            {isCurrentAccount ? (
              <p className="summary-copy">账号状态需要由另一位平台管理员处理。</p>
            ) : (
              <label className="status-edit-field">
                账号状态
                <select
                  value={draftStatus}
                  onChange={(event) => setDraftStatus(event.target.value as AccountStatus)}
                >
                  <option value="active">{accountStatusLabel('active')}</option>
                  <option value="disabled">{accountStatusLabel('disabled')}</option>
                </select>
              </label>
            )}
          </section>

          <section className="detail-section" aria-labelledby="module-access-settings-title">
            <div className="panel-heading">
              <div className="panel-title-row">
                <h3 id="module-access-settings-title">模块访问</h3>
              </div>
            </div>
            <div className="grant-list">
              {MODULE_OPTIONS.map((module) => (
                <div className="grant-item grant-item--editable" key={module.key}>
                  <label className="grant-row">
                    <span>
                      {module.label}
                      <span>模块访问</span>
                    </span>
                    <input
                      aria-label={`${module.label} 模块访问`}
                      checked={draftGrantValues[module.key]}
                      role="switch"
                      type="checkbox"
                      onChange={(event) =>
                        setDraftGrantValues((currentValues) => ({
                          ...currentValues,
                          [module.key]: event.currentTarget.checked,
                        }))
                      }
                    />
                  </label>
                  <label className="grant-role-label-field">
                    {module.label} 左下角角色文字
                    <span className="grant-role-label-current">
                      {currentModuleRoleLabelText(activeAccount, module.key, {
                        [activeAccount.id]: roleLabelSnapshot ?? {},
                      })}
                      {draftGrantRoleLabels[module.key].trim() !== accountGrantRoleLabel(activeAccount, module.key)
                        ? ' · 已编辑，保存后生效'
                        : ''}
                    </span>
                    <input
                      aria-label={`${module.label} 左下角角色文字`}
                      maxLength={40}
                      placeholder={`留空使用：${moduleDefaultRoleLabel(activeAccount, module.key, roleLabelSnapshot)}`}
                      value={draftGrantRoleLabels[module.key]}
                      onChange={(event) =>
                        setDraftGrantRoleLabels((currentValues) => ({
                          ...currentValues,
                          [module.key]: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              ))}
              <div className="grant-item grant-item--readonly">
                <div className="grant-row">
                  <span>
                    {FAPIAO_SHARED_TOOL.label}
                    <span>{FAPIAO_SHARED_TOOL.accessDescription}</span>
                  </span>
                  <span
                    className={`status-pill ${fapiaoAccess?.available ? 'status-active' : 'status-disabled'}`}
                  >
                    {fapiaoAccess?.statusLabel}
                  </span>
                </div>
              </div>
            </div>

            {requiresSharedConfirmation ? (
              <label className="shared-confirm-field">
                输入 {activeAccount.username} 确认账号设置变更
                <input
                  value={sharedConfirmation}
                  onChange={(event) => setSharedConfirmation(event.target.value)}
                />
              </label>
            ) : null}

            <ToastMessage value={sharedMessage} />
          </section>

          <BusinessPermissionPanel
            account={activeAccount}
            onDirtyChange={setBusinessPermissionDirty}
            onRegisterSaveHandler={registerBusinessSaveHandler}
            onStokaRoleSnapshot={onStokaRoleSnapshot}
          />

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
                <Button onClick={() => setResetOpen(true)}>
                  重置密码
                </Button>
              ) : (
                <div className="confirm-stack">
                  <label>
                    新密码
                    <input
                      type="password"
                      value={temporaryPassword}
                      onChange={(event) => setTemporaryPassword(event.target.value)}
                    />
                  </label>
                  <label className="checkbox-row">
                    <input
                      checked={requirePasswordChange}
                      type="checkbox"
                      onChange={(event) => setRequirePasswordChange(event.currentTarget.checked)}
                    />
                    要求用户下次登录修改密码
                  </label>
                  <label>
                    输入 {activeAccount.username} 确认
                    <input value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} />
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

        <footer className="account-dialog-footer account-dialog-footer--sticky">
          <Button onClick={onClose}>
            关闭
          </Button>
          <Button
            disabled={!canSaveAny}
            variant="primary"
            onClick={() => void submitAllChanges()}
          >
            确认保存
          </Button>
        </footer>
      </aside>
    </div>
  )
}

interface BusinessPermissionPanelProps {
  account: AccountWithGrants
  onDirtyChange: (dirty: boolean) => void
  onRegisterSaveHandler: (handler: (() => Promise<boolean>) | null) => void
  onStokaRoleSnapshot: (accountId: string, role: StokaRole | null, error?: string) => void
}

interface PagePermissionEditorProps {
  moduleLabel: string
  pagePermissions: AppPagePermissionState | null | undefined
  overrideDraft: BusinessPermissionOverride
  disabled?: boolean
  locked?: boolean
  onOverrideChange: (nextOverride: BusinessPermissionOverride) => void
}

function PagePermissionEditor({
  moduleLabel,
  pagePermissions,
  overrideDraft,
  disabled = false,
  locked = false,
  onOverrideChange,
}: PagePermissionEditorProps) {
  if (!pagePermissions) {
    return <EmptyState title={null} message="模块暂未返回页面/功能权限目录。" />
  }

  const normalizedDraft = normalizeOverride(overrideDraft)
  const defaultKeys = new Set(pagePermissions.roleDefaultPermissionKeys)
  const allowKeys = new Set(normalizedDraft.allow)
  const denyKeys = new Set(normalizedDraft.deny)
  const effectiveKeys = new Set(effectivePermissionKeys(pagePermissions, normalizedDraft))
  const editorDisabled = disabled || locked || pagePermissions.locked

  return (
    <section className="page-permission-editor" aria-label={`${moduleLabel} 页面/功能权限`}>
      {locked || pagePermissions.locked ? (
        <p className="permission-lock-note">模块返回锁定权限，不可修改</p>
      ) : null}
      <div className="page-permission-role-summary">
        <span>角色默认值：{pagePermissions.roleLabel}</span>
        <strong>当前结果 {effectiveKeys.size}/{pagePermissions.catalog.length}</strong>
      </div>
      <div className="page-permission-groups">
        {pagePermissionGroupEntries(pagePermissions.catalog).map(([group, items]) => (
          <fieldset className="page-permission-group" aria-label={`${moduleLabel} ${group} 页面权限`} key={group}>
            <legend>{group}</legend>
            {items.map((item) => {
              const isDefault = defaultKeys.has(item.key)
              const isEffective = effectiveKeys.has(item.key)

              return (
                <div className="page-permission-row" key={item.key}>
                  <div className="page-permission-main">
                    <span>{item.label}</span>
                    <small>{item.key}</small>
                  </div>
                  <span className={isDefault ? 'permission-state-chip permission-state-chip--default' : 'permission-state-chip'}>
                    {isDefault ? '角色默认' : '默认关闭'}
                  </span>
                  <label className="permission-toggle">
                    <input
                      aria-label={`${item.label} 额外允许`}
                      checked={allowKeys.has(item.key)}
                      disabled={editorDisabled}
                      type="checkbox"
                      onChange={(event) =>
                        onOverrideChange(updateOverrideValue(normalizedDraft, item.key, 'allow', event.currentTarget.checked))
                      }
                    />
                    <span>额外允许</span>
                  </label>
                  <label className="permission-toggle">
                    <input
                      aria-label={`${item.label} 禁用`}
                      checked={denyKeys.has(item.key)}
                      disabled={editorDisabled}
                      type="checkbox"
                      onChange={(event) =>
                        onOverrideChange(updateOverrideValue(normalizedDraft, item.key, 'deny', event.currentTarget.checked))
                      }
                    />
                    <span>禁用</span>
                  </label>
                  <span className={isEffective ? 'permission-result permission-result--hit' : 'permission-result'}>
                    {isEffective ? '命中' : '未命中'}
                  </span>
                </div>
              )
            })}
          </fieldset>
        ))}
      </div>
      <p className="page-permission-effective">有效权限：{pagePermissionEffectiveLabels(pagePermissions, normalizedDraft)}</p>
    </section>
  )
}

function InlineModuleMessage({ value }: { value: string }) {
  if (!value) return null

  const isError = /失败|错误|请输入|不可|failed|error/i.test(value)

  return isError ? <ErrorState message={value} /> : <SuccessState message={value} />
}

function BusinessPermissionPanel({
  account,
  onDirtyChange,
  onRegisterSaveHandler,
  onStokaRoleSnapshot,
}: BusinessPermissionPanelProps) {
  const [permissions, setPermissions] = useState<BusinessPermissions | null>(null)
  const [moduleAccessStatus, setModuleAccessStatus] = useState<ModuleAccessStatusResponse | null>(null)
  const [moduleAccessMessage, setModuleAccessMessage] = useState('')
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([])
  const [savedCustomerIds, setSavedCustomerIds] = useState<string[]>([])
  const [formDeskRole, setFormDeskRoleDraft] = useState<FormDeskRole>('user')
  const [savedFormDeskRole, setSavedFormDeskRole] = useState<FormDeskRole>('user')
  const [formDeskPageOverride, setFormDeskPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [savedFormDeskPageOverride, setSavedFormDeskPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [formDeskConfirmation, setFormDeskConfirmation] = useState('')
  const [formDeskMessage, setFormDeskMessage] = useState('')
  const [stokaRole, setStokaRole] = useState<StokaRole>('planner')
  const [savedStokaRole, setSavedStokaRole] = useState<StokaRole>('planner')
  const [stokaStatus, setStokaStatus] = useState<StokaLocalStatus>('active')
  const [savedStokaStatus, setSavedStokaStatus] = useState<StokaLocalStatus>('active')
  const [selectedStokaCustomerScopeIds, setSelectedStokaCustomerScopeIds] = useState<string[]>([])
  const [savedStokaCustomerScopeIds, setSavedStokaCustomerScopeIds] = useState<string[]>([])
  const [selectedStokaDefaultManagedCustomerIds, setSelectedStokaDefaultManagedCustomerIds] = useState<string[]>([])
  const [savedStokaDefaultManagedCustomerIds, setSavedStokaDefaultManagedCustomerIds] = useState<string[]>([])
  const [stokaPageOverride, setStokaPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [savedStokaPageOverride, setSavedStokaPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [stokaMessage, setStokaMessage] = useState('')
  const [sealRole, setSealRoleDraft] = useState('operator')
  const [savedSealRole, setSavedSealRole] = useState('operator')
  const [sealPageOverride, setSealPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [savedSealPageOverride, setSavedSealPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [sealConfirmation, setSealConfirmation] = useState('')
  const [sealMessage, setSealMessage] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)
  const [isSavingSeal, setIsSavingSeal] = useState(false)
  const moduleGrantFingerprint = useMemo(
    () => account.grants.map((grant) => `${grant.moduleKey}:${grant.enabled}`).sort().join('|'),
    [account.grants],
  )

  const applyPermissionSnapshot = useCallback((response: BusinessPermissions, accessStatusResponse: ModuleAccessStatusResponse) => {
    setPermissions(response)
    setModuleAccessStatus(accessStatusResponse)

    const formdesk = moduleData<FormDeskBusinessPermissions>(response.formdesk)
    const stoka = moduleData<StokaBusinessPermissions>(response.stoka)
    const seal = moduleData<SealBusinessPermissions>(response.seal)

    const nextCustomerIds = formdesk?.profile?.customerIds ?? []
    const nextFormDeskRole = (formdesk?.pagePermissions?.role ?? formdesk?.profile?.role ?? 'user') as FormDeskRole
    const nextFormDeskPageOverride = normalizeOverride(formdesk?.pagePermissions?.overrides)
    const nextStokaRole = stoka?.profile?.role ?? 'planner'
    const nextStokaStatus = stoka?.profile?.status === 'inactive' ? 'inactive' : 'active'
    const nextStokaCustomerScopeIds = stoka?.customerScope?.customerIds ?? stoka?.profile?.customerScope?.customerIds ?? []
    const nextStokaDefaultManagedCustomerIds = stoka?.profile?.defaultManagedCustomerIds ?? []
    const nextStokaPageOverride = normalizeOverride(stoka?.pagePermissions?.overrides ?? stoka?.profile?.modulePermissions.overrides)
    const nextSealRole = seal?.pagePermissions?.role ?? seal?.profile?.role ?? 'operator'
    const nextSealPageOverride = normalizeOverride(seal?.pagePermissions?.overrides)

    onStokaRoleSnapshot(account.id, stoka?.profile?.role ?? null, moduleErrorMessage(response.stoka) || 'Stoka 角色未初始化')

    setSelectedCustomerIds(nextCustomerIds)
    setSavedCustomerIds(nextCustomerIds)
    setFormDeskRoleDraft(nextFormDeskRole)
    setSavedFormDeskRole(nextFormDeskRole)
    setFormDeskPageOverride(nextFormDeskPageOverride)
    setSavedFormDeskPageOverride(nextFormDeskPageOverride)
    setStokaRole(nextStokaRole)
    setSavedStokaRole(nextStokaRole)
    setStokaStatus(nextStokaStatus)
    setSavedStokaStatus(nextStokaStatus)
    setSelectedStokaCustomerScopeIds(nextStokaCustomerScopeIds)
    setSavedStokaCustomerScopeIds(nextStokaCustomerScopeIds)
    setSelectedStokaDefaultManagedCustomerIds(nextStokaDefaultManagedCustomerIds)
    setSavedStokaDefaultManagedCustomerIds(nextStokaDefaultManagedCustomerIds)
    setStokaPageOverride(nextStokaPageOverride)
    setSavedStokaPageOverride(nextStokaPageOverride)
    setSealRoleDraft(nextSealRole)
    setSavedSealRole(nextSealRole)
    setSealPageOverride(nextSealPageOverride)
    setSavedSealPageOverride(nextSealPageOverride)
  }, [account.id, onStokaRoleSnapshot])

  const refreshPermissionSnapshot = useCallback(async () => {
    const [response, accessStatusResponse] = await Promise.all([
      getBusinessPermissions(account.id),
      getModuleAccessStatus(account.id),
    ])

    applyPermissionSnapshot(response, accessStatusResponse)
    setModuleAccessMessage('')
  }, [account.id, applyPermissionSnapshot])

  useEffect(() => {
    let isCurrent = true

    async function loadPermissions() {
      setIsLoading(true)
      setPermissions(null)
      setModuleAccessStatus(null)
      setModuleAccessMessage('')
      setSelectedCustomerIds([])
      setSavedCustomerIds([])
      setFormDeskConfirmation('')
      setFormDeskMessage('')
      setStokaConfirmation('')
      setStokaMessage('')
      setSealConfirmation('')
      setSealMessage('')
      setSelectedStokaDefaultManagedCustomerIds([])
      setSavedStokaDefaultManagedCustomerIds([])
      setSelectedStokaCustomerScopeIds([])
      setSavedStokaCustomerScopeIds([])
      setFormDeskPageOverride(emptyPermissionOverride())
      setSavedFormDeskPageOverride(emptyPermissionOverride())
      setStokaPageOverride(emptyPermissionOverride())
      setSavedStokaPageOverride(emptyPermissionOverride())
      setSealPageOverride(emptyPermissionOverride())
      setSavedSealPageOverride(emptyPermissionOverride())

      try {
        const [response, accessStatusResponse] = await Promise.all([
          getBusinessPermissions(account.id),
          getModuleAccessStatus(account.id),
        ])

        if (!isCurrent) return

        applyPermissionSnapshot(response, accessStatusResponse)
      } catch (error) {
        if (!isCurrent) return
        const message = error instanceof Error ? error.message : '业务权限暂不可用'
        setModuleAccessMessage(message)
      } finally {
        if (isCurrent) {
          setIsLoading(false)
        }
      }
    }

    void loadPermissions()

    return () => {
      isCurrent = false
    }
  }, [account.id, account.status, applyPermissionSnapshot, moduleGrantFingerprint])

  function toggleCustomer(customerId: string, enabled: boolean) {
    setSelectedCustomerIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  function toggleStokaDefaultManagedCustomer(customerId: string, enabled: boolean) {
    setSelectedStokaDefaultManagedCustomerIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  function toggleStokaCustomerScope(customerId: string, enabled: boolean) {
    setSelectedStokaCustomerScopeIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  const saveFormDeskCustomerAccess = useCallback(async () => {
    if (formDeskConfirmation !== account.username) {
      setFormDeskMessage(`请输入 ${account.username} 确认`)
      return false
    }

    setIsSavingFormDesk(true)
    setFormDeskMessage('')

    try {
      const formdesk = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
      const pagePermissions = formdesk?.pagePermissions
      const roleChanged = formDeskRole !== savedFormDeskRole
      const customersChanged = !sameStringSet(selectedCustomerIds, savedCustomerIds)
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(formDeskPageOverride, savedFormDeskPageOverride)

      if (!roleChanged && !customersChanged && !pagePermissionsChanged) {
        setFormDeskConfirmation('')
        setFormDeskMessage('FormDesk 权限没有变化')
        return true
      }

      if (roleChanged) {
        await setFormDeskRole(account.id, formDeskRole, formDeskConfirmation)
      }

      if (customersChanged) {
        await setFormDeskCustomerPermissions(account.id, selectedCustomerIds, formDeskConfirmation)
      }

      if (pagePermissionsChanged) {
        await setFormDeskPagePermissions(
          account.id,
          formDeskPageOverride.allow,
          formDeskPageOverride.deny,
          formDeskConfirmation,
        )
      }

      await refreshPermissionSnapshot()
      setFormDeskConfirmation('')
      setFormDeskMessage('FormDesk 权限已保存')
      return true
    } catch (error) {
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk 权限更新失败')
      return false
    } finally {
      setIsSavingFormDesk(false)
    }
  }, [
    account.id,
    account.username,
    formDeskConfirmation,
    formDeskPageOverride,
    formDeskRole,
    permissions,
    refreshPermissionSnapshot,
    savedCustomerIds,
    savedFormDeskPageOverride,
    savedFormDeskRole,
    selectedCustomerIds,
  ])

  const saveStokaBusinessPermissions = useCallback(async () => {
    if (stokaConfirmation !== account.username) {
      setStokaMessage(`请输入 ${account.username} 确认`)
      return false
    }

    setIsSavingStoka(true)
    setStokaMessage('')

    try {
      const stoka = moduleData<StokaBusinessPermissions>(permissions?.stoka)
      const pagePermissions = stoka?.pagePermissions
      const roleChanged = stokaRole !== savedStokaRole || stokaStatus !== savedStokaStatus
      const customerScopeChanged = !sameStringSet(selectedStokaCustomerScopeIds, savedStokaCustomerScopeIds)
      const defaultManagedChanged = !sameStringSet(
        selectedStokaDefaultManagedCustomerIds,
        savedStokaDefaultManagedCustomerIds,
      )
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(stokaPageOverride, savedStokaPageOverride)

      if (!roleChanged && !customerScopeChanged && !defaultManagedChanged && !pagePermissionsChanged) {
        setStokaConfirmation('')
        setStokaMessage('Stoka 权限没有变化')
        return true
      }

      if (roleChanged) {
        await setStokaBusinessRole(account.id, stokaRole, stokaStatus, stokaConfirmation)
      }

      if (customerScopeChanged) {
        await setStokaCustomerScope(account.id, selectedStokaCustomerScopeIds, stokaConfirmation)
      }

      if (defaultManagedChanged) {
        await setStokaDefaultManagedCustomers(
          account.id,
          selectedStokaDefaultManagedCustomerIds,
          stokaConfirmation,
        )
      }

      if (pagePermissionsChanged) {
        await setStokaPagePermissions(
          account.id,
          stokaPageOverride.allow,
          stokaPageOverride.deny,
          stokaConfirmation,
        )
      }

      await refreshPermissionSnapshot()
      setStokaConfirmation('')
      setStokaMessage('Stoka 权限已保存')
      return true
    } catch (error) {
      setStokaMessage(error instanceof Error ? error.message : 'Stoka 权限更新失败')
      return false
    } finally {
      setIsSavingStoka(false)
    }
  }, [
    account.id,
    account.username,
    permissions,
    refreshPermissionSnapshot,
    savedStokaDefaultManagedCustomerIds,
    savedStokaCustomerScopeIds,
    savedStokaPageOverride,
    savedStokaRole,
    savedStokaStatus,
    selectedStokaDefaultManagedCustomerIds,
    selectedStokaCustomerScopeIds,
    stokaPageOverride,
    stokaConfirmation,
    stokaRole,
    stokaStatus,
  ])

  const saveSealBusinessPermissions = useCallback(async () => {
    if (sealConfirmation !== account.username) {
      setSealMessage(`请输入 ${account.username} 确认`)
      return false
    }

    setIsSavingSeal(true)
    setSealMessage('')

    try {
      const seal = moduleData<SealBusinessPermissions>(permissions?.seal)
      const pagePermissions = seal?.pagePermissions
      const roleChanged = sealRole !== savedSealRole
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride)

      if (!roleChanged && !pagePermissionsChanged) {
        setSealConfirmation('')
        setSealMessage('Seal 权限没有变化')
        return true
      }

      if (roleChanged) {
        await setSealRole(account.id, sealRole, sealConfirmation)
      }

      if (pagePermissionsChanged) {
        await setSealPagePermissions(
          account.id,
          sealPageOverride.allow,
          sealPageOverride.deny,
          sealConfirmation,
        )
      }

      await refreshPermissionSnapshot()
      setSealConfirmation('')
      setSealMessage('Seal 权限已保存')
      return true
    } catch (error) {
      setSealMessage(error instanceof Error ? error.message : 'Seal 权限更新失败')
      return false
    } finally {
      setIsSavingSeal(false)
    }
  }, [
    account.id,
    account.username,
    permissions,
    refreshPermissionSnapshot,
    savedSealPageOverride,
    savedSealRole,
    sealConfirmation,
    sealPageOverride,
    sealRole,
  ])

  const formDeskPermissions = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
  const stokaPermissions = moduleData<StokaBusinessPermissions>(permissions?.stoka)
  const sealPermissions = moduleData<SealBusinessPermissions>(permissions?.seal)
  const formDeskProfile = formDeskPermissions?.profile ?? null
  const stokaProfile = stokaPermissions?.profile ?? null
  const sealProfile = sealPermissions?.profile ?? null
  const formDeskPagePermissions = formDeskPermissions?.pagePermissions ?? null
  const stokaPagePermissions = stokaPermissions?.pagePermissions ?? null
  const sealPagePermissions = sealPermissions?.pagePermissions ?? null
  const stokaCustomerScope = stokaPermissions?.customerScope ?? stokaProfile?.customerScope ?? null
  const formDeskLocked = formDeskPagePermissions?.locked === true
  const stokaLocked = stokaPagePermissions?.locked === true || stokaCustomerScope?.locked === true
  const sealLocked = sealPagePermissions?.locked === true
  const stokaRolePermissionDetails = rolePermissionDetails(stokaPermissions, stokaRole)
  const formDeskDirty = !formDeskLocked && Boolean(formDeskProfile || formDeskPagePermissions) && (
    (Boolean(formDeskProfile) && (formDeskRole !== savedFormDeskRole || !sameStringSet(selectedCustomerIds, savedCustomerIds))) ||
    (Boolean(formDeskPagePermissions) && !samePermissionOverride(formDeskPageOverride, savedFormDeskPageOverride))
  )
  const stokaDirty = !stokaLocked && Boolean(stokaProfile || stokaPagePermissions || stokaCustomerScope) && (
    (Boolean(stokaProfile) && (
      stokaRole !== savedStokaRole ||
      stokaStatus !== savedStokaStatus ||
      !sameStringSet(selectedStokaDefaultManagedCustomerIds, savedStokaDefaultManagedCustomerIds)
    )) ||
    (Boolean(stokaCustomerScope) && !sameStringSet(selectedStokaCustomerScopeIds, savedStokaCustomerScopeIds)) ||
    (Boolean(stokaPagePermissions) && !samePermissionOverride(stokaPageOverride, savedStokaPageOverride))
  )
  const sealDirty = !sealLocked && Boolean(sealProfile || sealPagePermissions) && (
    (Boolean(sealProfile) && sealRole !== savedSealRole) ||
    (Boolean(sealPagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride))
  )
  const formDeskAccessStatus = moduleAccessStatus?.formdesk
  const stokaAccessStatus = moduleAccessStatus?.stoka
  const sealAccessStatus = moduleAccessStatus?.seal
  const openModuleCount = moduleAccessStatus
    ? MODULE_OPTIONS.filter((module) => moduleAccessStatus[module.key]?.canOpen).length
    : null
  const formDeskCustomerTotal = (formDeskPermissions?.customers ?? []).length
  const stokaCustomerTotal = (stokaPermissions?.customers ?? []).length
  const formDeskCustomerSummary = formDeskProfile ? `${selectedCustomerIds.length}/${formDeskCustomerTotal}` : '未初始化'
  const stokaSummary = stokaProfile ? `${stokaRoleLabel(stokaRole)} · ${stokaLocalStatusLabel(stokaStatus)}` : '未初始化'
  const stokaCustomerScopeSummary = stokaCustomerScope
    ? (selectedStokaCustomerScopeIds.length > 0 ? `${selectedStokaCustomerScopeIds.length}/${stokaCustomerTotal}` : '全部客户')
    : '未初始化'
  const stokaDefaultCustomerSummary = stokaProfile
    ? `${selectedStokaDefaultManagedCustomerIds.length}/${stokaCustomerTotal}`
    : '未初始化'
  const sealSummary = sealProfile ? `${sealRoleLabel(sealRole)} · ${sealProfile.status === 'inactive' ? '本地停用' : '启用'}` : '未初始化'

  useEffect(() => {
    onDirtyChange(formDeskDirty || stokaDirty || sealDirty)
  }, [formDeskDirty, onDirtyChange, sealDirty, stokaDirty])

  useEffect(() => {
    onRegisterSaveHandler(async () => {
      let saved = true

      if (formDeskDirty) {
        saved = (await saveFormDeskCustomerAccess()) && saved
      }

      if (stokaDirty) {
        saved = (await saveStokaBusinessPermissions()) && saved
      }

      if (sealDirty) {
        saved = (await saveSealBusinessPermissions()) && saved
      }

      return saved
    })

    return () => onRegisterSaveHandler(null)
  }, [
    formDeskDirty,
    onRegisterSaveHandler,
    saveFormDeskCustomerAccess,
    saveSealBusinessPermissions,
    saveStokaBusinessPermissions,
    sealDirty,
    stokaDirty,
  ])

  return (
    <section className="detail-section business-permission-section" aria-labelledby="business-permissions-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h3 id="business-permissions-title">业务权限</h3>
        </div>
      </div>

      {isLoading ? <LoadingState message="正在加载业务权限..." /> : null}

      <section className="permission-overview-card" aria-labelledby="business-permission-overview-title">
        <div className="permission-overview-header">
          <h4 id="business-permission-overview-title">权限总览</h4>
        </div>
        <div className="permission-overview-grid">
          <div className="permission-overview-item">
            <span>可进入模块</span>
            <strong>{openModuleCount === null ? '加载中' : `${openModuleCount}/${MODULE_OPTIONS.length}`}</strong>
          </div>
          <div className="permission-overview-item">
            <span>FormDesk 客户</span>
            <strong>{formDeskCustomerSummary}</strong>
          </div>
          <div className="permission-overview-item">
            <span>Stoka</span>
            <strong>{stokaSummary}</strong>
            <small>默认客户 {stokaDefaultCustomerSummary}</small>
          </div>
          <div className="permission-overview-item">
            <span>Seal</span>
            <strong>{sealSummary}</strong>
            <small>用印权限由 Seal 管理</small>
          </div>
        </div>

        <section className="module-entry-status" aria-labelledby="module-entry-status-title">
          <h4 id="module-entry-status-title">模块可进入状态</h4>
          {moduleAccessStatus ? (
            <div className="module-entry-status-list">
              {MODULE_OPTIONS.map((module) => {
                const status = moduleAccessStatus[module.key]
                const followUp = moduleAccessFollowUp(status)

                return (
                  <div className="module-entry-status-item" key={module.key}>
                  <div>
                    <strong>{module.label}</strong>
                      <span>{moduleAccessReason(status)}</span>
                      {module.key === 'stoka' && stokaProfile ? (
                        <span>角色：{stokaRoleLabel(stokaProfile.role)}</span>
                      ) : null}
                      {followUp ? <span>{followUp}</span> : null}
                    </div>
                    <span className={moduleAccessPillClass(status)}>
                      {moduleAccessPillLabel(status)}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : isLoading ? (
            <LoadingState message="正在加载模块可进入状态..." />
          ) : moduleAccessMessage ? (
            <ErrorState message={moduleAccessMessage} />
          ) : (
            <EmptyState title={null} message="模块暂未返回可进入状态。" />
          )}
        </section>
        <ToastMessage value={moduleAccessMessage} />
      </section>

      <div className="permission-module-stack">
        <section className="permission-module-card" aria-labelledby="formdesk-module-title">
          <div className="permission-module-card-header">
            <h4 id="formdesk-module-title">FormDesk 模块</h4>
            <span className={moduleAccessPillClass(formDeskAccessStatus)}>
              {moduleAccessPillLabel(formDeskAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(formDeskAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{formDeskProfile || formDeskPagePermissions ? formDeskRoleLabel(formDeskRole) : '未初始化'}</dd>
            </div>
            <div>
              <dt>客户</dt>
              <dd>{formDeskCustomerSummary}</dd>
            </div>
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="formdesk-customer-access-title">
            <h3 id="formdesk-customer-access-title">FormDesk 客户权限</h3>
            {formDeskProfile || formDeskPagePermissions ? (
              <>
                <div className="permission-role-grid">
                  <label className="permission-role-field">
                    FormDesk 角色
                    <select
                      aria-label="FormDesk 角色"
                      disabled={formDeskLocked || !formDeskProfile}
                      value={formDeskRole}
                      onChange={(event) => setFormDeskRoleDraft(event.target.value as FormDeskRole)}
                    >
                      {FORMDESK_ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="role-current-summary">
                    角色说明：{formDeskRoleLabel(formDeskRole)} · {formDeskRoleDescription(formDeskRole)}
                  </p>
                </div>
                {formDeskProfile ? (
                  <section className="role-permission-summary" aria-labelledby="formdesk-customer-list-title">
                    <h4 id="formdesk-customer-list-title">客户权限</h4>
                    <div className="checkbox-grid">
                      {(formDeskPermissions?.customers ?? []).map((customer) => (
                        <label className="checkbox-row" key={customer.id}>
                          <input
                            checked={selectedCustomerIds.includes(customer.id)}
                            disabled={formDeskLocked}
                            type="checkbox"
                            onChange={(event) => toggleCustomer(customer.id, event.currentTarget.checked)}
                          />
                          <span>
                            {customer.name}
                            {customer.shortName && customer.shortName !== customer.name ? ` (${customer.shortName})` : ''}
                          </span>
                        </label>
                      ))}
                    </div>
                  </section>
                ) : (
                  <p className="summary-copy">这个账号的 FormDesk 模块资料正在初始化，页面权限仍可查看。</p>
                )}
                <PagePermissionEditor
                  disabled={isSavingFormDesk}
                  locked={formDeskLocked}
                  moduleLabel="FormDesk"
                  overrideDraft={formDeskPageOverride}
                  pagePermissions={formDeskPagePermissions}
                  onOverrideChange={setFormDeskPageOverride}
                />
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 FormDesk`}
                    disabled={formDeskLocked || isSavingFormDesk}
                    placeholder={`输入 ${account.username} 确认`}
                    value={formDeskConfirmation}
                    onChange={(event) => setFormDeskConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={formDeskLocked || formDeskConfirmation !== account.username || isSavingFormDesk}
                    onClick={() => void saveFormDeskCustomerAccess()}
                  >
                    保存 FormDesk
                  </Button>
                </div>
              </>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.formdesk)}
                message="这个账号的 FormDesk 模块资料正在初始化或未返回。"
              />
            )}
            <InlineModuleMessage value={formDeskMessage} />
            <ToastMessage value={formDeskMessage} />
          </section>
        </section>

        <section className="permission-module-card" aria-labelledby="stoka-module-title">
          <div className="permission-module-card-header">
            <h4 id="stoka-module-title">Stoka 模块</h4>
            <span className={moduleAccessPillClass(stokaAccessStatus)}>
              {moduleAccessPillLabel(stokaAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(stokaAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{stokaProfile ? stokaRoleLabel(stokaRole) : '未初始化'}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>{stokaProfile ? stokaLocalStatusLabel(stokaStatus) : '未初始化'}</dd>
            </div>
            <div>
              <dt>客户范围</dt>
              <dd>{stokaCustomerScopeSummary}</dd>
            </div>
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="stoka-role-title">
            <h3 id="stoka-role-title">Stoka 角色权限</h3>
            {stokaProfile || stokaPagePermissions || stokaCustomerScope ? (
              <div className="confirm-stack">
                <p className="role-current-summary">Stoka 角色：{stokaRoleLabel(stokaRole)}</p>
                <div className="stoka-control-grid">
                  <label>
                    修改 Stoka 角色
                    <select
                      disabled={stokaLocked || !stokaProfile}
                      value={stokaRole}
                      onChange={(event) => setStokaRole(event.target.value as StokaRole)}
                    >
                      {STOKA_ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Stoka 本地状态
                    <select
                      disabled={stokaLocked || !stokaProfile}
                      value={stokaStatus}
                      onChange={(event) => setStokaStatus(event.target.value as StokaLocalStatus)}
                    >
                      <option value="active">{stokaLocalStatusLabel('active')}</option>
                      <option value="inactive">{stokaLocalStatusLabel('inactive')}</option>
                    </select>
                  </label>
                </div>
                <p className="summary-copy">角色说明：{stokaRoleDescription(stokaRole)}</p>
                <section className="role-permission-summary" aria-labelledby="stoka-customer-scope-title">
                  <h4 id="stoka-customer-scope-title">Stoka 客户范围</h4>
                  {stokaCustomerScope ? (
                    <fieldset className="checkbox-grid checkbox-grid--fieldset" aria-label="Stoka 客户范围">
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <label className="checkbox-row" key={customer.id}>
                          <input
                            checked={selectedStokaCustomerScopeIds.includes(customer.id)}
                            disabled={stokaLocked || stokaCustomerScope.locked}
                            type="checkbox"
                            onChange={(event) => toggleStokaCustomerScope(customer.id, event.currentTarget.checked)}
                          />
                          <span>客户范围：{customer.name}</span>
                        </label>
                      ))}
                    </fieldset>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回客户范围；未限制时视为全部客户。" />
                  )}
                </section>
                <section className="role-permission-summary" aria-labelledby="stoka-default-managed-customers-title">
                  <h4 id="stoka-default-managed-customers-title">默认管理客户</h4>
                  {(stokaPermissions?.customers ?? []).length > 0 ? (
                    <div className="checkbox-grid">
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <label className="checkbox-row" key={customer.id}>
                          <input
                            checked={selectedStokaDefaultManagedCustomerIds.includes(customer.id)}
                            disabled={stokaLocked || !stokaProfile}
                            type="checkbox"
                            onChange={(event) => toggleStokaDefaultManagedCustomer(customer.id, event.currentTarget.checked)}
                          />
                          <span>默认管理客户：{customer.name}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回客户列表。" />
                  )}
                </section>
                <PagePermissionEditor
                  disabled={isSavingStoka}
                  locked={stokaLocked}
                  moduleLabel="Stoka"
                  overrideDraft={stokaPageOverride}
                  pagePermissions={stokaPagePermissions}
                  onOverrideChange={setStokaPageOverride}
                />
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 Stoka`}
                    disabled={stokaLocked || isSavingStoka}
                    placeholder={`输入 ${account.username} 确认`}
                    value={stokaConfirmation}
                    onChange={(event) => setStokaConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={stokaLocked || stokaConfirmation !== account.username || isSavingStoka}
                    onClick={() => void saveStokaBusinessPermissions()}
                  >
                    保存 Stoka
                  </Button>
                </div>
                <section
                  className="role-permission-summary"
                  aria-labelledby="stoka-role-permission-detail-title"
                >
                  <h4 id="stoka-role-permission-detail-title">角色权限明细</h4>
                  {stokaRolePermissionDetails.length > 0 ? (
                    <div className="role-permission-list">
                      {stokaRolePermissionDetails.map((permission) => (
                        <div
                          className="role-permission-item"
                          key={`${permission.label}-${permission.access}`}
                        >
                          <span>{permission.label}</span>
                          <strong>{permission.access}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回这个角色的权限明细。" />
                  )}
                </section>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.stoka)}
                message="这个账号的 Stoka 模块资料正在初始化或未返回。"
              />
            )}
            <InlineModuleMessage value={stokaMessage} />
            <ToastMessage value={stokaMessage} />
          </section>
        </section>

        <section className="permission-module-card" aria-labelledby="seal-module-title">
          <div className="permission-module-card-header">
            <h4 id="seal-module-title">Seal 模块</h4>
            <span className={moduleAccessPillClass(sealAccessStatus)}>
              {moduleAccessPillLabel(sealAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(sealAccessStatus)}</dd>
            </div>
            <div>
              <dt>模块账号</dt>
              <dd>{sealProfile ? sealProfile.displayName || sealProfile.username : '未初始化'}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{sealProfile || sealPagePermissions ? sealRoleLabel(sealRole) : '未初始化'}</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="seal-permission-title">
            <h3 id="seal-permission-title">Seal 角色与页面权限</h3>
            {sealProfile || sealPagePermissions ? (
              <div className="confirm-stack">
                <div className="permission-role-grid">
                  <label className="permission-role-field">
                    Seal 角色
                    <select
                      aria-label="Seal 角色"
                      disabled={sealLocked || !sealProfile}
                      value={sealRole}
                      onChange={(event) => setSealRoleDraft(event.target.value)}
                    >
                      {SEAL_ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="role-current-summary">
                    角色说明：{sealRoleLabel(sealRole)} · {sealRoleDescription(sealRole)}
                  </p>
                </div>
                <PagePermissionEditor
                  disabled={isSavingSeal}
                  locked={sealLocked}
                  moduleLabel="Seal"
                  overrideDraft={sealPageOverride}
                  pagePermissions={sealPagePermissions}
                  onOverrideChange={setSealPageOverride}
                />
                <p className="summary-copy">
                  {sealPermissions?.note || 'Seal 的用印权限、印章库、签名库、归档和审计记录由 Seal 模块独立管理。'}
                </p>
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 Seal`}
                    disabled={sealLocked || isSavingSeal}
                    placeholder={`输入 ${account.username} 确认`}
                    value={sealConfirmation}
                    onChange={(event) => setSealConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={sealLocked || sealConfirmation !== account.username || isSavingSeal}
                    onClick={() => void saveSealBusinessPermissions()}
                  >
                    保存 Seal
                  </Button>
                </div>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.seal)}
                message="这个账号的 Seal 模块资料正在初始化或未返回。"
              />
            )}
            <InlineModuleMessage value={sealMessage} />
            <ToastMessage value={sealMessage} />
          </section>
        </section>
      </div>
    </section>
  )
}
