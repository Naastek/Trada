import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ServerCog, ShieldCheck, SlidersHorizontal, UserPlus, X } from 'lucide-react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'
import { evaluatePassword } from '@trada/shared/passwordPolicy'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, IconButton } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { SearchField, SelectField } from '@trada/ui/form'
import { HelpTip, Modal, ModalActions, Page, Section, useConfirmDialog } from '@trada/ui/surfaces'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { TableEmptyState } from '@trada/ui/table'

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
  setModuleRoleLabel,
  setPlatformRoleLabel,
  setStokaBusinessRole,
  setStokaCustomerScope,
  setStokaDefaultManagedCustomers,
  setStokaPagePermissions,
  setSealPagePermissions,
  setSealRole,
  setSealStatus,
  setRicherPagePermissions,
  setRicherRole,
  type AppPagePermissionState,
  type AppRolePermissionDefault,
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
  type RicherBusinessPermissions,
  type RicherLocalStatus,
  type RicherRole,
  type SealBusinessPermissions,
  type SealLocalStatus,
  type StokaBusinessPermissions,
  type StokaLocalStatus,
  type StokaRole,
  type StokaRolePermissionItem,
} from '../api'
import { AccountTable } from '../components/AccountTable'
import type { TemporaryPasswordRowState } from '../components/AccountTable'
import { ToastMessage } from '../components/Toast'
import { PasswordStrength } from '../components/PasswordStrength'

interface IdManagerProps {
  currentAccount: PublicAccount
  onCurrentAccountChange?: (account: AccountWithGrants) => void
}

type ModuleFilter = 'all' | ModuleKey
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
  { value: 'user', label: '普通用户', description: '按客户权限处理制单、资料和导出' },
]

const SEAL_ROLE_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '管理岗位，具体操作以当前功能勾选为准' },
  { value: 'operator', label: '用印员', description: '日常用印岗位，具体操作以当前功能勾选为准' },
]

const RICHER_ROLE_OPTIONS: Array<{ value: RicherRole; label: string; description: string }> = [
  { value: 'admin', label: '管理员', description: '可维护管理会计基础资料、业务和权限' },
  { value: 'finance', label: '财务', description: '可管理对账、结算和全局经营数据' },
  { value: 'sales', label: '业务员', description: '仅处理本人负责的采销业务' },
]

const MODULE_OPTIONS: Array<{ key: ModuleKey; label: string }> = MODULE_KEYS.map((key) => ({
  key,
  label: getTradaApp(key).label,
}))

type RoleLabelProject =
  | { key: 'passauth'; label: 'PassAuth'; kind: 'platform' }
  | { key: ModuleKey; label: string; kind: 'module'; moduleKey: ModuleKey }

type RoleLabelProjectKey = RoleLabelProject['key']

interface RoleLabelSnapshot {
  isLoading?: boolean
  permissions?: BusinessPermissions
  error?: string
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

function richerLocalStatusLabel(status: RicherLocalStatus) {
  return status === 'active' ? '启用' : '停用'
}

function richerRoleLabel(role: RicherRole) {
  return RICHER_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role
}

function stokaRoleLabel(role: StokaRole) {
  return STOKA_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role
}

function formDeskRoleLabel(role: FormDeskRole | string | undefined) {
  return FORMDESK_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

function sealRoleLabel(role: string | undefined) {
  return SEAL_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role ?? '未返回'
}

function stokaRoleDescription(role: StokaRole | undefined) {
  if (role === 'admin') return '管理 Stoka 全部业务资料、权限、参数和备份'
  if (role === 'planner') return '维护计划、订单、船期和客户工作台'
  if (role === 'sales_assistant') return '维护订单、库存与发运相关数据'
  if (role === 'key_account') return '维护负责客户的计划、订单和工作台'
  if (role === 'upstream_china') return '查看工作台并更新库存数据'
  if (role === 'upstream_singapore') return '查看补货建议并维护船期安排'
  if (role === 'dashboard_viewer') return '只读查看总览、缺口、预警和系统设置'
  return '角色权限由 Stoka 统一维护'
}

function accountMatchesModule(account: AccountWithGrants, moduleFilter: ModuleFilter) {
  if (moduleFilter === 'all') {
    return true
  }

  if (account.isPlatformAdmin) return true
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

function accountGrantRoleLabel(account: AccountWithGrants, moduleKey: ModuleKey) {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.roleLabel?.trim() ?? ''
}

function platformRoleLabel(account: PublicAccount) {
  return account.platformRoleLabel?.trim() ?? ''
}

function platformDefaultRoleLabel(account: PublicAccount) {
  return account.isPlatformAdmin ? '平台管理员' : '普通账号'
}

function moduleDefaultRoleLabel(account: PublicAccount, moduleKey: ModuleKey, snapshot?: RoleLabelSnapshot) {
  if (account.isPlatformAdmin) {
    return '平台管理员'
  }
  if (moduleKey === 'expenses' || moduleKey === 'calculator' || moduleKey === 'folio') return '普通用户'
  if (snapshot?.isLoading) return '正在读取角色'
  const result = snapshot?.permissions?.[moduleKey]
  if (!result || !result.ok) return '角色暂不可用'
  const data = result.data
  const role = data.pagePermissions?.role ?? data.profile?.role
  if (!role) return '未初始化'
  return data.rolePermissionDefaults?.find((item) => item.role === role)?.label
    || data.pagePermissions?.roleLabel
    || role
}

function projectDefaultRoleLabel(account: PublicAccount, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return project.kind === 'platform'
    ? platformDefaultRoleLabel(account)
    : moduleDefaultRoleLabel(account, project.moduleKey, snapshots[account.id])
}

function projectRoleLabelOverride(account: AccountWithGrants, project: RoleLabelProject) {
  return project.kind === 'platform' ? platformRoleLabel(account) : accountGrantRoleLabel(account, project.moduleKey)
}

function roleLabelDraftKey(accountId: string, projectKey: RoleLabelProjectKey) {
  return `${accountId}:${projectKey}`
}

function supportsDisplayNote(project: RoleLabelProject) {
  return project.kind === 'platform' || ['formdesk', 'stoka', 'seal'].includes(project.moduleKey)
}

function currentProjectRoleLabelText(account: AccountWithGrants, project: RoleLabelProject, snapshots: RoleLabelSnapshots) {
  return `实际角色：${projectDefaultRoleLabel(account, project, snapshots)}`
}

function moduleDataScopeSummary(account: PublicAccount, moduleKey: ModuleKey, permissions: BusinessPermissions | null) {
  if (moduleKey === 'calculator') return '仅本人保存的测算，平台管理员也不例外'
  if (moduleKey === 'folio') return '共享资料；普通账号只读，平台管理员可维护'
  if (moduleKey === 'expenses') return '本人报销；平台管理员另可维护共享规则'
  if (moduleKey === 'seal') return '按用印记录归属和授权；印章、签名另行授权'
  if (moduleKey === 'formdesk') return account.isPlatformAdmin ? '全部客户与资料' : '按客户授权；主体与产品另有可见范围'
  if (moduleKey === 'stoka') {
    const stoka = moduleData<StokaBusinessPermissions>(permissions?.stoka)
    if (!stoka) return '数据范围待读取'
    const customerIds = stoka.customerScope?.customerIds ?? stoka.profile?.customerScope?.customerIds ?? []
    return account.isPlatformAdmin || !customerIds.length ? '全部客户；默认客户只影响筛选' : `${customerIds.length} 个授权客户；默认客户只影响筛选`
  }
  const richer = moduleData<RicherBusinessPermissions>(permissions?.richer)
  const role = account.isPlatformAdmin ? 'admin' : richer?.pagePermissions?.role ?? richer?.effectiveRole ?? richer?.profile?.role
  if (!role) return '数据范围待读取'
  return role === 'sales' ? '仅本人负责的业务' : '全局业务；财务可分配负责人，系统治理仅管理员'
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

function updateEffectivePermission(
  currentOverride: BusinessPermissionOverride,
  key: string,
  enabled: boolean,
  enabledByRole: boolean,
) {
  const next = normalizeOverride(currentOverride)

  next.allow = next.allow.filter((currentKey) => currentKey !== key)
  next.deny = next.deny.filter((currentKey) => currentKey !== key)

  if (enabled !== enabledByRole) {
    const effect = enabled ? 'allow' : 'deny'
    next[effect] = [...next[effect], key]
  }

  return next
}

function pagePermissionsForRole<Role extends string>(
  pagePermissions: AppPagePermissionState<Role> | null | undefined,
  role: Role,
  rolePermissionDefaults: AppRolePermissionDefault<Role>[] | null | undefined,
) {
  if (!pagePermissions || pagePermissions.locked || pagePermissions.role === role) {
    return pagePermissions
  }

  const roleDefaults = rolePermissionDefaults?.find((item) => item.role === role)
  if (!roleDefaults) {
    return undefined
  }

  return {
    ...pagePermissions,
    role,
    roleLabel: roleDefaults.label,
    roleDefaultPermissionKeys: roleDefaults.defaultPermissionKeys,
  }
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

function DerivedRoleModuleCard({
  accessStatus,
  moduleLabel,
  roleLabel,
}: {
  accessStatus: ModuleAccessStatus | null | undefined
  moduleLabel: string
  roleLabel: string
}) {
  return (
    <section className="permission-module-card" aria-label={`${moduleLabel} 模块`}>
      <div className="permission-module-card-header">
        <div className="panel-title-row">
          <h4>{moduleLabel} 模块</h4>
          <HelpTip
            content="此 App 不设置模块本地角色或用户级权限；角色由 PassAuth 账号类型派生，访问权在账号列表中用 App 勾选框管理。"
            label={`${moduleLabel} 权限说明`}
          />
        </div>
        <span className={moduleAccessPillClass(accessStatus)}>
          {moduleAccessPillLabel(accessStatus)}
        </span>
      </div>
      <dl className="permission-module-meta">
        <div>
          <dt>进入</dt>
          <dd>{moduleAccessReason(accessStatus)}</dd>
        </div>
        <div>
          <dt>角色</dt>
          <dd>{roleLabel}</dd>
        </div>
      </dl>
    </section>
  )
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
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(() => new URL(window.location.href).searchParams.get('account'))
  const [temporaryPasswords, setTemporaryPasswords] = useState<Record<string, TemporaryPasswordRowState>>({})
  const [resettingAccountId, setResettingAccountId] = useState<string | null>(null)
  const [updatingGrantKeys, setUpdatingGrantKeys] = useState<Set<string>>(() => new Set())
  const [grantMessage, setGrantMessage] = useState('')
  const [hasUnsavedDetailChanges, setHasUnsavedDetailChanges] = useState(false)
  const [usernameFilter, setUsernameFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [accountTypeFilter, setAccountTypeFilter] = useState<'all' | AccountType>('all')
  const [moduleFilter, setModuleFilter] = useState<ModuleFilter>('all')
  const [isLoading, setIsLoading] = useState(true)
  const [accountsLoadFailed, setAccountsLoadFailed] = useState(false)
  const [error, setError] = useState('')
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  const [roleLabelManagerOpen, setRoleLabelManagerOpen] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [newAccountType, setNewAccountType] = useState<AccountType>('standard')
  const [createMessage, setCreateMessage] = useState('')
  const [createCopyError, setCreateCopyError] = useState('')
  const [createdCredential, setCreatedCredential] = useState<TemporaryPasswordRowState | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [bulkRoleLabelDrafts, setBulkRoleLabelDrafts] = useState<Record<string, string>>({})
  const [bulkRoleLabelDirtyKeys, setBulkRoleLabelDirtyKeys] = useState<Set<string>>(() => new Set())
  const [bulkRoleLabelMessage, setBulkRoleLabelMessage] = useState('')
  const [isSavingBulkRoleLabels, setIsSavingBulkRoleLabels] = useState(false)
  const [roleLabelSnapshots, setRoleLabelSnapshots] = useState<RoleLabelSnapshots>({})
  const roleSnapshotGeneration = useRef(new Map<string, number>())
  const saveSelectedAccountRef = useRef<(() => Promise<boolean>) | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  useEffect(() => {
    async function load() {
      setIsLoading(true)
      setError('')

      try {
        const response = await listAccounts()
        setAccounts(response.accounts)
        setAccountsLoadFailed(false)
      } catch (requestError) {
        setAccountsLoadFailed(true)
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
        const matchesType = accountTypeFilter === 'all' || accountTypeFromAccount(account) === accountTypeFilter

        return matchesUsername && matchesStatus && matchesType && accountMatchesModule(account, moduleFilter)
      })
      .sort(compareAccountsByType)
  }, [accounts, accountTypeFilter, moduleFilter, statusFilter, usernameFilter])

  const bulkRoleLabelAccounts = useMemo(() => [...accounts].sort(compareAccountsByType), [accounts])

  const selectedAccount = accounts.find((account) => account.id === selectedAccountId) ?? null

  useEffect(() => {
    if (isLoading || error || !selectedAccountId || accounts.some((account) => account.id === selectedAccountId)) return
    setSelectedAccountId(null)
    replaceSearchParams({ account: null })
  }, [accounts, error, isLoading, selectedAccountId])

  const updateRoleSnapshot = useCallback((accountId: string, permissions: BusinessPermissions) => {
    roleSnapshotGeneration.current.set(accountId, (roleSnapshotGeneration.current.get(accountId) ?? 0) + 1)
    setRoleLabelSnapshots((current) => ({ ...current, [accountId]: { permissions } }))
  }, [])

  const loadRoleLabelSnapshots = useCallback(async (targetAccounts: AccountWithGrants[]) => {
    const uniqueAccounts = Array.from(new Map(targetAccounts.map((account) => [account.id, account])).values())
    const generations = new Map(uniqueAccounts.map((account) => {
      const generation = (roleSnapshotGeneration.current.get(account.id) ?? 0) + 1
      roleSnapshotGeneration.current.set(account.id, generation)
      return [account.id, generation]
    }))
    setRoleLabelSnapshots((current) => ({
      ...current,
      ...Object.fromEntries(uniqueAccounts.map((account) => [account.id, { isLoading: true }])),
    }))
    // Limit concurrent account reads: each read also checks four owning apps.
    for (let offset = 0; offset < uniqueAccounts.length; offset += 4) {
      const batch = uniqueAccounts.slice(offset, offset + 4)
      const results = await Promise.allSettled(batch.map((account) => getBusinessPermissions(account.id)))
      setRoleLabelSnapshots((current) => ({
        ...current,
        ...Object.fromEntries(results.flatMap((result, index) => {
          const accountId = batch[index].id
          if (roleSnapshotGeneration.current.get(accountId) !== generations.get(accountId)) return []
          return [[accountId, result.status === 'fulfilled'
            ? { permissions: result.value }
            : { error: result.reason instanceof Error ? result.reason.message : '角色读取失败' }]]
        })),
      }))
    }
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
        if (!supportsDisplayNote(project)) continue
        const draftKey = roleLabelDraftKey(account.id, project.key)
        const draftValue = bulkRoleLabelDrafts[draftKey] ?? projectRoleLabelOverride(account, project)

        if (draftValue.trim() !== projectRoleLabelOverride(account, project)) {
          changeCount += 1
        }
      }
    }

    return changeCount
  }, [bulkRoleLabelAccounts, bulkRoleLabelDrafts])

  async function updateGrantFromTable(account: AccountWithGrants, moduleKey: ModuleKey, enabled: boolean) {
    const moduleLabel = MODULE_OPTIONS.find((module) => module.key === moduleKey)?.label ?? moduleKey
    let confirmation: string | undefined

    if (!enabled) {
      const confirmed = await confirm({
        title: `收回 ${moduleLabel} 平台权限`,
        message: `收回后，${accountDisplayName(account)}将不能再进入 ${moduleLabel}。`,
        requiredText: account.username,
        confirmLabel: '确认收回',
        confirmVariant: 'danger',
      })

      if (!confirmed) {
        return
      }
      confirmation = account.username
    }

    const pendingKey = `${account.id}:${moduleKey}`
    setUpdatingGrantKeys((currentKeys) => new Set(currentKeys).add(pendingKey))
    setGrantMessage('')

    try {
      const response = await setModuleGrant(account.id, moduleKey, enabled, confirmation)
      setAccounts((currentAccounts) =>
        currentAccounts.map((currentAccount) =>
          currentAccount.id === account.id ? mergeGrant(currentAccount, response.grant) : currentAccount,
        ),
      )
      setGrantMessage(`${accountDisplayName(account)}的 ${moduleLabel} 平台权限已${enabled ? '开通' : '收回'}`)
    } catch (requestError) {
      setGrantMessage(requestError instanceof Error ? requestError.message : '平台权限更新失败')
    } finally {
      setUpdatingGrantKeys((currentKeys) => {
        const nextKeys = new Set(currentKeys)
        nextKeys.delete(pendingKey)
        return nextKeys
      })
    }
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
      setBulkRoleLabelMessage('没有未保存的显示备注')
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
          const response = await setModuleRoleLabel(change.account.id, change.project.moduleKey, change.roleLabel)
          setAccounts((currentAccounts) =>
            currentAccounts.map((account) => (account.id === change.account.id ? mergeGrant(account, response.grant) : account)),
          )
        }
      }

      setBulkRoleLabelDirtyKeys(new Set())
      setBulkRoleLabelMessage(`已保存 ${changes.length} 项显示备注`)
    } catch (requestError) {
      setBulkRoleLabelMessage(requestError instanceof Error ? requestError.message : '显示备注保存失败')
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
        title: '保存修改后继续？',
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
    replaceSearchParams({ account: account.id })
    setHasUnsavedDetailChanges(false)
  }

  async function closeAccountDetail() {
    if (hasUnsavedDetailChanges) {
      const shouldSave = await confirm({
        title: '保存修改后继续？',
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
    replaceSearchParams({ account: null })
    setHasUnsavedDetailChanges(false)
  }

  async function submitNewAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCreateMessage('')
    setIsCreating(true)

    try {
      const response = await createAccount(newUsername, newDisplayName, newAccountType)
      setAccounts((currentAccounts) => [...currentAccounts, response.account])
      setNewUsername('')
      setNewDisplayName('')
      setNewAccountType('standard')
      setHasUnsavedDetailChanges(false)
      setCreateCopyError('')
      setCreatedCredential({ credential: response.credential, copied: false })
      setCreateMessage('账号已创建。初始密码仅在这里显示，请立即复制并安全发送给用户。')
    } catch (requestError) {
      setCreateMessage(requestError instanceof Error ? requestError.message : '账号创建失败')
    } finally {
      setIsCreating(false)
    }
  }

  async function copyCreatedCredential() {
    if (!createdCredential) {
      return
    }

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable')
      }

      await navigator.clipboard.writeText(formatTemporaryCredential(createdCredential.credential))
      setCreateCopyError('')
      setCreatedCredential({ ...createdCredential, copied: true })
    } catch {
      setCreateCopyError('无法复制初始密码，请手动复制')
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

  const canCreateAccount = newUsername.trim().length >= 2 && !isCreating
  const accountSummaryItems = useMemo<DynamicSummaryItem[]>(() => {
    const state = isLoading ? 'loading' : accountsLoadFailed ? 'error' : 'ready'
    const activeCount = accounts.filter((account) => account.status === 'active').length
    const disabledCount = accounts.length - activeCount
    const mustChangePasswordCount = accounts.filter((account) => account.mustChangePassword).length
    const platformAdminCount = accounts.filter((account) => account.isPlatformAdmin).length
    const enabledGrantCount = accounts.filter((account) => account.status === 'active').reduce((count, account) => count + (account.isPlatformAdmin
      ? MODULE_KEYS.length
      : account.grants.filter((grant) => grant.enabled).length), 0)
    return [
      { id: 'active-accounts', label: '启用账号', value: `${activeCount} 个`, state, active: activeCount > 0, priority: 1 },
      { id: 'disabled-accounts', label: '已停用账号', value: `${disabledCount} 个`, severity: 'normal', state, active: disabledCount > 0, priority: 2 },
      { id: 'password-changes', label: '需修改密码', value: `${mustChangePasswordCount} 个`, severity: mustChangePasswordCount ? 'attention' : 'normal', state, active: mustChangePasswordCount > 0, priority: 3 },
      { id: 'platform-admins', label: '平台管理员', value: `${platformAdminCount} 个`, state, active: platformAdminCount > 0, priority: 4 },
      { id: 'enabled-app-access', label: '已开通 App 访问', value: `${enabledGrantCount} 项`, state, active: enabledGrantCount > 0, priority: 5 },
      { id: 'unsaved-account-detail', label: '当前编辑', value: hasUnsavedDetailChanges ? '有待保存修改' : '已保存', severity: hasUnsavedDetailChanges ? 'attention' : 'normal', state, active: hasUnsavedDetailChanges, priority: 6 },
    ]
  }, [accounts, hasUnsavedDetailChanges, isLoading, accountsLoadFailed])

  return (
    <Page
      className="manager-screen"
      title="用户与权限"
      action={(
        <div className="admin-header-actions">
          <Button icon={<ServerCog aria-hidden="true" size={15} />} onClick={() => setShowDiagnostics(true)}>
            打开诊断
          </Button>
          <Button icon={<SlidersHorizontal aria-hidden="true" size={15} />} onClick={() => setRoleLabelManagerOpen(true)}>
            编辑显示备注
          </Button>
          <Button
            icon={<UserPlus aria-hidden="true" size={15} />}
            variant="primary"
            onClick={() => {
              setCreateMessage('')
              setCreateCopyError('')
              setCreatedCredential(null)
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
      <DynamicSummary defaultVisibleCount={5} items={accountSummaryItems} preferenceKey="user-permissions" scopeLabel="全部账号" title="账号与访问摘要" />
      <p className="summary-copy account-permission-guide">先管理账号与 App 开通，再按 App 配置业务角色、功能权限和数据范围。平台管理员管理全部 App；普通账号在各 App 的角色独立生效。</p>

      <section className="filters-bar" aria-label="账号筛选">
        <SearchField
          ariaLabel="按显示名或用户名筛选"
          placeholder="筛选显示名或用户名"
          value={usernameFilter}
          onValueChange={setUsernameFilter}
        />
        <ChoiceSelectControl ariaLabel="状态" label="状态" options={[{ value: 'all', label: '全部状态' }, { value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]} sortOptions={false} selectedValues={[statusFilter]} onSelectedValuesChange={(values) => setStatusFilter((values[0] as StatusFilter) ?? 'all')} />
        <ChoiceSelectControl ariaLabel="账号类型筛选" label="账号类型" options={[{ value: 'all', label: '全部账号类型' }, { value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]} sortOptions={false} selectedValues={[accountTypeFilter]} onSelectedValuesChange={(values) => setAccountTypeFilter((values[0] as 'all' | AccountType) ?? 'all')} />
        <ChoiceSelectControl ariaLabel="模块访问" label="模块访问" options={[{ value: 'all', label: '全部模块' }, ...MODULE_OPTIONS.map((module) => ({ value: module.key, label: `已开通 ${module.label}` }))]} sortOptions={false} selectedValues={[moduleFilter]} onSelectedValuesChange={(values) => setModuleFilter((values[0] as ModuleFilter) ?? 'all')} />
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
            updatingGrantKeys={updatingGrantKeys}
            temporaryPasswords={temporaryPasswords}
            onCopyTemporaryPassword={(account) => void copyTemporaryPassword(account)}
            onGenerateTemporaryPassword={(account) => void resetTemporaryPassword(account)}
            onModuleGrantChange={(account, moduleKey, enabled) => void updateGrantFromTable(account, moduleKey, enabled)}
            onSelect={(account) => void selectAccount(account)}
          />
          <ToastMessage value={grantMessage} />
        </section>

        <AccountDetailPanel
          account={selectedAccount}
          isCurrentAccount={selectedAccount?.id === currentAccount.id}
          onClose={() => void closeAccountDetail()}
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
          onRoleSnapshot={updateRoleSnapshot}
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
          action={<HelpTip content="只读检查登录记录和模块内部管理接口状态；不会修改账号、授权或模块配置。" label="权限管理诊断说明" />}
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
          {createdCredential ? (
            <div className="temporary-password-result create-account-result">
              <SuccessState message={createMessage} />
              <pre>{formatTemporaryCredential(createdCredential.credential)}</pre>
              <Button onClick={() => void copyCreatedCredential()}>
                一键复制初始密码
              </Button>
              {createdCredential.copied ? <span className="copy-state">已复制</span> : null}
              {createCopyError ? <ErrorState message={createCopyError} /> : null}
            </div>
          ) : (
            <>
              <p className="summary-copy">系统将在创建时随机生成初始密码，并要求用户首次登录后修改。</p>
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
                <SelectField ariaLabel="账号类型" label="账号类型" options={[{ value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]} sortOptions={false} value={newAccountType} onChange={(value) => setNewAccountType(value as AccountType)} />
              </form>
              <ToastMessage value={createMessage} />
            </>
          )}
        </div>
        <ModalActions align="end">
          <Button onClick={() => setCreateAccountOpen(false)}>
            {createdCredential ? '完成' : '取消'}
          </Button>
          {!createdCredential ? (
            <Button disabled={!canCreateAccount} type="submit" form="create-account-form" variant="primary">
              创建账号
            </Button>
          ) : null}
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
        <div className="table-wrap table-viewport">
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
          <HelpTip content="只读诊断模块内部管理接口；不会显示 token 或修改连接配置。" label="系统连接说明" />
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
    <Modal className="role-label-dialog" open title="批量编辑显示备注" onClose={onClose}>
      <p className="eyebrow">批量编辑</p>
      <p className="summary-copy">备注只补充身份说明，实际角色始终显示。修改备注不会开通 App 或改变业务权限。</p>
      <div className="role-label-dialog-header-actions">
        <span className="summary-copy">{changeCount > 0 ? `${changeCount} 项未保存` : '无未保存修改'}</span>
        <Button disabled={changeCount === 0 || isSaving} variant="primary" onClick={onSave}>
          {isSaving ? '保存中' : '保存显示备注'}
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
    <section className="module-role-label-panel" aria-label="显示备注">
      <div className="table-wrap table-viewport">
        <table className="account-table module-role-label-table" aria-label="所有用户显示备注">
          <thead>
            <tr>
              <th scope="col">账号</th>
              {ROLE_LABEL_PROJECTS.map((project) => (
                <th key={project.key} scope="col">{project.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {accounts.length === 0 ? (
              <TableEmptyState
                colSpan={1 + ROLE_LABEL_PROJECTS.length}
                message="暂无账号可编辑。"
                title="暂无账号"
              />
            ) : accounts.map((account) => (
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

                  return (
                    <td key={project.key}>
                      <label className="module-role-label-cell">
                        <span>{currentProjectRoleLabelText(account, project, roleLabelSnapshots)}</span>
                        <input
                          aria-label={`${account.username} 的 ${project.label} 显示备注`}
                          disabled={!supportsDisplayNote(project)}
                          maxLength={40}
                          placeholder="选填，不改变实际角色"
                          value={draftValue}
                          onChange={(event) => onChange(account, project, event.target.value)}
                        />
                        {!supportsDisplayNote(project) ? <small>此 App 直接显示实际角色，不使用备注。</small> : null}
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
      {message ? <p className="module-role-label-message" role="status">{message}</p> : null}
      <ToastMessage value={message} />
    </section>
  )
}

interface AccountDetailPanelProps {
  account: AccountWithGrants | null
  isCurrentAccount: boolean
  onClose: () => void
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

function AccountDetailPanel({
  account,
  isCurrentAccount,
  onClose,
  onDirtyChange,
  onPasswordReset,
  onProfileChange,
  onRegisterSaveHandler,
  onRoleSnapshot,
  onStatusChange,
}: AccountDetailPanelProps) {
  const [draftDisplayName, setDraftDisplayName] = useState('')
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
  const previousAccountIdRef = useRef<string | null>(null)
  const businessSaveHandlerRef = useRef<(() => Promise<boolean>) | null>(null)
  const accountDialogRef = useRef<HTMLElement | null>(null)
  const accountDialogOpenerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const accountDetailOpen = account !== null
  const activeAccountId = account?.id ?? null

  useEffect(() => {
    onCloseRef.current = () => {
      if (!isSavingShared && !businessPermissionSaving) onClose()
    }
  }, [onClose, isSavingShared, businessPermissionSaving])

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
      setDraftStatus('active')
      setSharedConfirmation('')
      setSharedMessage('')
      return
    }

    const isNewAccount = previousAccountIdRef.current !== account.id
    previousAccountIdRef.current = account.id

    setDraftDisplayName(accountDisplayName(account))
    setDraftAccountType(accountTypeFromAccount(account))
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

  const hasDisplayNameChange = Boolean(account && draftDisplayName.trim() !== accountDisplayName(account))
  const hasAccountTypeChange = Boolean(account && draftAccountType !== accountTypeFromAccount(account))
  const hasStatusChange = Boolean(account && !isCurrentAccount && draftStatus !== account.status)
  const hasSharedChanges = hasStatusChange || hasDisplayNameChange || hasAccountTypeChange
  const requiresSharedConfirmation = Boolean(account && (hasStatusChange || hasAccountTypeChange))

  useEffect(() => {
    onDirtyChange(hasSharedChanges || businessPermissionDirty)
  }, [businessPermissionDirty, hasSharedChanges, onDirtyChange])

  const submitSharedChanges = useCallback(async () => {
    if (!account) return false

    const statusChanged = !isCurrentAccount && draftStatus !== account.status
    const displayNameChanged = draftDisplayName.trim() !== accountDisplayName(account)
    const accountTypeChanged = draftAccountType !== accountTypeFromAccount(account)
    const profileChanged = displayNameChanged || accountTypeChanged
    const needsConfirmation = statusChanged || accountTypeChanged

    if (!statusChanged && !profileChanged) {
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

      if (statusChanged) {
        await onStatusChange(account, draftStatus, sharedConfirmation)
      }

      setSharedConfirmation('')
      setSharedMessage('账号设置已保存')
      return true
    } catch (error) {
      setSharedMessage(error instanceof Error ? error.message : '账号设置保存失败')
      return false
    } finally {
      setIsSavingShared(false)
    }
  }, [
    account,
    draftAccountType,
    draftDisplayName,
    draftStatus,
    isCurrentAccount,
    onProfileChange,
    onStatusChange,
    sharedConfirmation,
  ])

  const registerBusinessSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
    businessSaveHandlerRef.current = handler
  }, [])

  const submitAllChanges = useCallback(async () => {
    if ((hasAccountTypeChange || hasStatusChange) && businessPermissionDirty) {
      setSharedMessage('请先保存各 App 的业务权限，再修改账号类型或账号状态。变更后会重新读取权限。')
      return false
    }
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
  }, [businessPermissionDirty, hasAccountTypeChange, hasSharedChanges, hasStatusChange, submitSharedChanges])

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
    (hasSharedChanges || businessPermissionDirty) &&
    !isSavingShared &&
    !businessPermissionSaving &&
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
          <IconButton icon={<X aria-hidden="true" size={16} />} label="关闭账号详情" onClick={() => onCloseRef.current()} />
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
              <SelectField ariaLabel="账号类型" label="账号类型" options={[{ value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]} sortOptions={false} value={draftAccountType} onChange={(value) => setDraftAccountType(value as AccountType)} />
            </div>

            {isCurrentAccount ? (
              <p className="summary-copy">账号状态需要由另一位平台管理员处理。</p>
            ) : (
              <SelectField ariaLabel="账号状态" fieldClassName="status-edit-field" label="账号状态" options={[{ value: 'active', label: accountStatusLabel('active') }, { value: 'disabled', label: accountStatusLabel('disabled') }]} sortOptions={false} value={draftStatus} onChange={(value) => setDraftStatus(value as AccountStatus)} />
            )}
          </section>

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

          <BusinessPermissionPanel
            key={`${activeAccount.id}:${activeAccount.isPlatformAdmin}`}
            account={activeAccount}
            onBusyChange={setBusinessPermissionSaving}
            onDirtyChange={setBusinessPermissionDirty}
            onRegisterSaveHandler={registerBusinessSaveHandler}
            onRoleSnapshot={onRoleSnapshot}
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
                <Button variant="danger" onClick={() => setResetOpen(true)}>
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
                  <PasswordStrength password={temporaryPassword} />
                  <Checkbox
                    ariaLabel="要求用户下次登录修改密码"
                    checked={requirePasswordChange}
                    className="checkbox-row"
                    onCheckedChange={setRequirePasswordChange}
                  >
                    要求用户下次登录修改密码
                  </Checkbox>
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
          <Button onClick={() => onCloseRef.current()}>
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
  onBusyChange: (busy: boolean) => void
  onDirtyChange: (dirty: boolean) => void
  onRegisterSaveHandler: (handler: (() => Promise<boolean>) | null) => void
  onRoleSnapshot: (accountId: string, permissions: BusinessPermissions) => void
}

interface RoleChecklistOption<Role extends string> {
  value: Role
  label: string
  description: string
}

interface RoleChecklistProps<Role extends string> {
  moduleLabel: string
  value: Role
  options: RoleChecklistOption<Role>[]
  rolePermissionDefaults?: AppRolePermissionDefault<Role>[]
  disabled?: boolean
  onChange: (role: Role) => void
}

function RoleChecklist<Role extends string>({
  moduleLabel,
  value,
  options,
  rolePermissionDefaults = [],
  disabled = false,
  onChange,
}: RoleChecklistProps<Role>) {
  const noteId = useId()

  return (
    <fieldset className="role-checklist" aria-describedby={noteId} aria-label={`${moduleLabel} 角色`}>
      <legend>{moduleLabel} 角色</legend>
      <p className="role-checklist-note" id={noteId}>每个 App 只能选择一个角色；勾选新角色会替换当前角色。</p>
      <div className="role-checklist-options">
        {options.map((option) => {
          const authoritativeRole = rolePermissionDefaults.find((item) => item.role === option.value)
          const permissionCount = authoritativeRole?.defaultPermissionKeys.length
          const roleLabel = authoritativeRole?.label || option.label

          return (
            <label className={`role-checklist-option ${value === option.value ? 'is-selected' : ''}`} key={option.value}>
              <input
                aria-label={`${moduleLabel} 角色：${roleLabel}`}
                checked={value === option.value}
                disabled={disabled}
                name={`${moduleLabel}-role`}
                type="radio"
                onChange={(event) => {
                  if (event.currentTarget.checked) onChange(option.value)
                }}
              />
              <span className="role-checklist-option-copy">
                <strong>{roleLabel}</strong>
                <small>{option.description}</small>
              </span>
              {permissionCount === undefined ? null : (
                <span className="role-checklist-count">默认 {permissionCount} 项</span>
              )}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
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
  const protectedReasonIdPrefix = useId()

  if (!pagePermissions) {
    return <EmptyState title={null} message="模块暂未返回页面/功能权限目录。" />
  }

  const normalizedDraft = normalizeOverride(overrideDraft)
  const defaultKeys = new Set(pagePermissions.roleDefaultPermissionKeys)
  const effectiveKeys = new Set(effectivePermissionKeys(pagePermissions, normalizedDraft))
  const editorDisabled = disabled || locked || pagePermissions.locked

  return (
    <section className="page-permission-editor" aria-label={`${moduleLabel} 页面/功能权限`}>
      {locked || pagePermissions.locked ? (
        <p className="permission-lock-note">模块返回锁定权限，不可修改</p>
      ) : null}
      <div className="page-permission-role-summary">
        <span>角色默认值：{pagePermissions.roleLabel}</span>
        <strong>当前勾选 {effectiveKeys.size}/{pagePermissions.catalog.length}</strong>
        <Button disabled={editorDisabled || (normalizedDraft.allow.length === 0 && normalizedDraft.deny.length === 0)} onClick={() => onOverrideChange(emptyPermissionOverride())}>恢复角色默认</Button>
      </div>
      <div className="page-permission-groups">
        {pagePermissionGroupEntries(pagePermissions.catalog).map(([group, items]) => (
          <fieldset className="page-permission-group" aria-label={`${moduleLabel} ${group} 页面权限`} key={group}>
            <legend>{group}</legend>
            {items.map((item) => {
              const isDefault = defaultKeys.has(item.key)
              const isEffective = effectiveKeys.has(item.key)
              const isOverridden = normalizedDraft.allow.includes(item.key) || normalizedDraft.deny.includes(item.key)
              const isOverrideable = item.overrideable !== false
              const protectedReasonId = isOverrideable
                ? undefined
                : `${protectedReasonIdPrefix}-${item.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`

              return (
                <Checkbox
                  ariaDescribedBy={protectedReasonId}
                  ariaLabel={`${moduleLabel} 权限：${item.label}`}
                  checked={isEffective}
                  className={`page-permission-row ${isEffective ? 'is-enabled' : ''}`}
                  disabled={editorDisabled || !isOverrideable}
                  key={item.key}
                  onCheckedChange={(checked) =>
                      onOverrideChange(updateEffectivePermission(
                        normalizedDraft,
                        item.key,
                        checked,
                        isDefault,
                      ))
                  }
                >
                  <span className="page-permission-main">
                    <strong>{item.label}</strong>
                  </span>
                  <span className={isDefault ? 'permission-state-chip permission-state-chip--default' : 'permission-state-chip'}>
                    {isDefault ? '角色默认开启' : '角色默认关闭'}
                  </span>
                  {!isOverrideable ? (
                    <span className="permission-protected-chip" id={protectedReasonId}>
                      {item.overrideReason || '仅随角色控制'}
                    </span>
                  ) : isOverridden ? (
                    <span className="permission-override-chip">用户调整</span>
                  ) : null}
                </Checkbox>
              )
            })}
          </fieldset>
        ))}
      </div>
      <p className="page-permission-effective">当前勾选权限：{pagePermissionEffectiveLabels(pagePermissions, normalizedDraft)}</p>
    </section>
  )
}

function InlineModuleMessage({ value }: { value: string }) {
  if (!value) return null

  const isError = /失败|错误|请输入|请先|不可|无法|未能|待核对|failed|error/i.test(value)

  return isError ? <ErrorState message={value} /> : <SuccessState message={value} />
}

function BusinessPermissionPanel({
  account,
  onBusyChange,
  onDirtyChange,
  onRegisterSaveHandler,
  onRoleSnapshot,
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
  const [sealStatus, setSealStatusDraft] = useState<SealLocalStatus>('active')
  const [savedSealStatus, setSavedSealStatus] = useState<SealLocalStatus>('active')
  const [sealPageOverride, setSealPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [savedSealPageOverride, setSavedSealPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [sealConfirmation, setSealConfirmation] = useState('')
  const [sealMessage, setSealMessage] = useState('')
  const [richerRole, setRicherRoleDraft] = useState<RicherRole>('sales')
  const [savedRicherRole, setSavedRicherRole] = useState<RicherRole>('sales')
  const [richerStatus, setRicherStatus] = useState<RicherLocalStatus>('active')
  const [savedRicherStatus, setSavedRicherStatus] = useState<RicherLocalStatus>('active')
  const [richerPageOverride, setRicherPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [savedRicherPageOverride, setSavedRicherPageOverride] = useState<BusinessPermissionOverride>(() => emptyPermissionOverride())
  const [richerConfirmation, setRicherConfirmation] = useState('')
  const [richerMessage, setRicherMessage] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)
  const [isSavingSeal, setIsSavingSeal] = useState(false)
  const [isSavingRicher, setIsSavingRicher] = useState(false)
  const [isReloadingPermissions, setIsReloadingPermissions] = useState(false)
  const permissionSaveInFlightRef = useRef(false)
  const isSavingPermissions = isSavingFormDesk || isSavingStoka || isSavingSeal || isSavingRicher || isReloadingPermissions
  useEffect(() => {
    onBusyChange(isSavingPermissions)
    return () => onBusyChange(false)
  }, [isSavingPermissions, onBusyChange])
  const moduleGrantFingerprint = useMemo(
    () => account.grants.map((grant) => `${grant.moduleKey}:${grant.enabled}`).sort().join('|'),
    [account.grants],
  )

  const applyPermissionSnapshot = useCallback((
    response: BusinessPermissions,
    accessStatusResponse: ModuleAccessStatusResponse,
    savedModule?: keyof BusinessPermissions,
  ) => {
    // Saving one app must leave other apps' drafts and comparison baselines intact.
    setPermissions((current) => savedModule && current ? { ...current, [savedModule]: response[savedModule] } : response)
    setModuleAccessStatus(accessStatusResponse)

    const formdesk = moduleData<FormDeskBusinessPermissions>(response.formdesk)
    const stoka = moduleData<StokaBusinessPermissions>(response.stoka)
    const seal = moduleData<SealBusinessPermissions>(response.seal)
    const richer = moduleData<RicherBusinessPermissions>(response.richer)

    const nextCustomerIds = formdesk?.profile?.customerIds ?? []
    const nextFormDeskRole: FormDeskRole = account.isPlatformAdmin ? 'admin' : formdesk?.pagePermissions?.role ?? formdesk?.profile?.role ?? 'user'
    const nextFormDeskPageOverride = normalizeOverride(formdesk?.pagePermissions?.overrides)
    const nextStokaRole: StokaRole = account.isPlatformAdmin ? 'admin' : stoka?.pagePermissions?.role ?? stoka?.profile?.role ?? 'planner'
    const nextStokaStatus = !account.isPlatformAdmin && stoka?.profile?.status === 'inactive' ? 'inactive' : 'active'
    const nextStokaCustomerScopeIds = stoka?.customerScope?.customerIds ?? stoka?.profile?.customerScope?.customerIds ?? []
    const nextStokaDefaultManagedCustomerIds = stoka?.profile?.defaultManagedCustomerIds ?? []
    const nextStokaPageOverride = normalizeOverride(stoka?.pagePermissions?.overrides ?? stoka?.profile?.modulePermissions.overrides)
    const nextSealRole = account.isPlatformAdmin ? 'admin' : seal?.pagePermissions?.role ?? seal?.profile?.role ?? 'operator'
    const nextSealStatus = account.isPlatformAdmin ? 'active' : seal?.profile?.status ?? 'active'
    const nextSealPageOverride = normalizeOverride(seal?.pagePermissions?.overrides)
    const nextRicherRole: RicherRole = account.isPlatformAdmin ? 'admin' : richer?.pagePermissions?.role ?? richer?.effectiveRole ?? richer?.profile?.role ?? 'sales'
    const nextRicherStatus = !account.isPlatformAdmin && richer?.profile?.status === 'inactive' ? 'inactive' : 'active'
    const nextRicherPageOverride = normalizeOverride(richer?.pagePermissions?.overrides)

    onRoleSnapshot(account.id, response)

    if (!savedModule || savedModule === 'formdesk') {
      setSelectedCustomerIds(nextCustomerIds)
      setSavedCustomerIds(nextCustomerIds)
      setFormDeskRoleDraft(nextFormDeskRole)
      setSavedFormDeskRole(nextFormDeskRole)
      setFormDeskPageOverride(nextFormDeskPageOverride)
      setSavedFormDeskPageOverride(nextFormDeskPageOverride)
    }
    if (!savedModule || savedModule === 'stoka') {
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
    }
    if (!savedModule || savedModule === 'seal') {
      setSealRoleDraft(nextSealRole)
      setSavedSealRole(nextSealRole)
      setSealStatusDraft(nextSealStatus)
      setSavedSealStatus(nextSealStatus)
      setSealPageOverride(nextSealPageOverride)
      setSavedSealPageOverride(nextSealPageOverride)
    }
    if (!savedModule || savedModule === 'richer') {
      setRicherRoleDraft(nextRicherRole)
      setSavedRicherRole(nextRicherRole)
      setRicherStatus(nextRicherStatus)
      setSavedRicherStatus(nextRicherStatus)
      setRicherPageOverride(nextRicherPageOverride)
      setSavedRicherPageOverride(nextRicherPageOverride)
    }
  }, [account.id, account.isPlatformAdmin, onRoleSnapshot])

  const refreshPermissionSnapshot = useCallback(async (savedModule: keyof BusinessPermissions) => {
    const [response, accessStatusResponse] = await Promise.all([
      getBusinessPermissions(account.id),
      getModuleAccessStatus(account.id),
    ])

    if (!response[savedModule].ok) {
      throw new Error('修改请求已提交，但暂时无法核对该 App 的实际权限，请重新读取后确认。')
    }
    applyPermissionSnapshot(response, accessStatusResponse, savedModule)
    setModuleAccessMessage('')
  }, [account.id, applyPermissionSnapshot])

  async function reloadSavedModule(moduleKey: keyof BusinessPermissions, onMessage: (message: string) => void) {
    if (permissionSaveInFlightRef.current) return
    permissionSaveInFlightRef.current = true
    setIsReloadingPermissions(true)
    try {
      await refreshPermissionSnapshot(moduleKey)
      onMessage('已重新读取该 App 的实际权限')
    } catch (error) {
      onMessage(error instanceof Error ? error.message : '无法读取该 App 的实际权限')
    } finally {
      permissionSaveInFlightRef.current = false
      setIsReloadingPermissions(false)
    }
  }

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
      setRicherConfirmation('')
      setRicherMessage('')
      setRicherPageOverride(emptyPermissionOverride())
      setSavedRicherPageOverride(emptyPermissionOverride())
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

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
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

      await refreshPermissionSnapshot('formdesk')
      setFormDeskConfirmation('')
      setFormDeskMessage('FormDesk 权限已保存')
      return true
    } catch (error) {
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk 权限更新失败')
      return false
    } finally {
      permissionSaveInFlightRef.current = false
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

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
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

      await refreshPermissionSnapshot('stoka')
      setStokaConfirmation('')
      setStokaMessage('Stoka 权限已保存')
      return true
    } catch (error) {
      setStokaMessage(error instanceof Error ? error.message : 'Stoka 权限更新失败')
      return false
    } finally {
      permissionSaveInFlightRef.current = false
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

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingSeal(true)
    setSealMessage('')

    try {
      const seal = moduleData<SealBusinessPermissions>(permissions?.seal)
      const pagePermissions = seal?.pagePermissions
      const roleChanged = sealRole !== savedSealRole
      const statusChanged = sealStatus !== savedSealStatus
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride)

      if (!roleChanged && !statusChanged && !pagePermissionsChanged) {
        setSealConfirmation('')
        setSealMessage('Seal 权限没有变化')
        return true
      }

      if (roleChanged) {
        await setSealRole(account.id, sealRole, sealConfirmation)
      }

      if (statusChanged) {
        await setSealStatus(account.id, sealStatus, sealConfirmation)
      }

      if (pagePermissionsChanged) {
        await setSealPagePermissions(
          account.id,
          sealPageOverride.allow,
          sealPageOverride.deny,
          sealConfirmation,
        )
      }

      await refreshPermissionSnapshot('seal')
      setSealConfirmation('')
      setSealMessage('Seal 权限已保存')
      return true
    } catch (error) {
      setSealMessage(error instanceof Error ? error.message : 'Seal 权限更新失败')
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingSeal(false)
    }
  }, [
    account.id,
    account.username,
    permissions,
    refreshPermissionSnapshot,
    savedSealPageOverride,
    savedSealRole,
    savedSealStatus,
    sealConfirmation,
    sealPageOverride,
    sealRole,
    sealStatus,
  ])

  const saveRicherBusinessPermissions = useCallback(async () => {
    if (richerConfirmation !== account.username) {
      setRicherMessage(`请输入 ${account.username} 确认`)
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingRicher(true)
    setRicherMessage('')

    try {
      const richer = moduleData<RicherBusinessPermissions>(permissions?.richer)
      const roleChanged = richerRole !== savedRicherRole || richerStatus !== savedRicherStatus
      const pagePermissionsChanged = Boolean(richer?.pagePermissions)
        && !samePermissionOverride(richerPageOverride, savedRicherPageOverride)

      if (!roleChanged && !pagePermissionsChanged) {
        setRicherConfirmation('')
        setRicherMessage('管理会计权限没有变化')
        return true
      }

      if (roleChanged) {
        await setRicherRole(account.id, richerRole, richerStatus, richerConfirmation)
      }

      if (pagePermissionsChanged) {
        await setRicherPagePermissions(
          account.id,
          richerPageOverride.allow,
          richerPageOverride.deny,
          richerConfirmation,
        )
      }

      await refreshPermissionSnapshot('richer')
      setRicherConfirmation('')
      setRicherMessage('管理会计权限已保存')
      return true
    } catch (error) {
      setRicherMessage(error instanceof Error ? error.message : '管理会计权限更新失败')
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingRicher(false)
    }
  }, [
    account.id,
    account.username,
    permissions,
    refreshPermissionSnapshot,
    richerConfirmation,
    richerPageOverride,
    richerRole,
    richerStatus,
    savedRicherPageOverride,
    savedRicherRole,
    savedRicherStatus,
  ])

  const formDeskPermissions = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
  const stokaPermissions = moduleData<StokaBusinessPermissions>(permissions?.stoka)
  const sealPermissions = moduleData<SealBusinessPermissions>(permissions?.seal)
  const richerPermissions = moduleData<RicherBusinessPermissions>(permissions?.richer)
  const formDeskProfile = formDeskPermissions?.profile ?? null
  const stokaProfile = stokaPermissions?.profile ?? null
  const sealProfile = sealPermissions?.profile ?? null
  const richerProfile = richerPermissions?.profile ?? null
  const formDeskPagePermissions = pagePermissionsForRole(
    formDeskPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : formDeskRole,
    formDeskPermissions?.rolePermissionDefaults,
  ) ?? null
  const stokaPagePermissions = pagePermissionsForRole(
    stokaPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : stokaRole,
    stokaPermissions?.rolePermissionDefaults,
  ) ?? null
  const sealPagePermissions = pagePermissionsForRole(
    sealPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : sealRole,
    sealPermissions?.rolePermissionDefaults,
  ) ?? null
  const richerPagePermissions = pagePermissionsForRole(
    richerPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : richerRole,
    richerPermissions?.rolePermissionDefaults,
  ) ?? null
  const stokaCustomerScope = stokaPermissions?.customerScope ?? stokaProfile?.customerScope ?? null
  const formDeskLocked = account.isPlatformAdmin || formDeskPagePermissions?.locked === true
  const stokaLocked = account.isPlatformAdmin || stokaPagePermissions?.locked === true || stokaCustomerScope?.locked === true
  const sealLocked = account.isPlatformAdmin || sealPagePermissions?.locked === true
  const richerLocked = account.isPlatformAdmin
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
    (Boolean(sealProfile) && (sealRole !== savedSealRole || sealStatus !== savedSealStatus)) ||
    (Boolean(sealPagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride))
  )
  const richerDirty = !richerLocked && Boolean(richerProfile || richerPagePermissions) && (
    (Boolean(richerProfile) && (richerRole !== savedRicherRole || richerStatus !== savedRicherStatus)) ||
    (Boolean(richerPagePermissions) && !samePermissionOverride(richerPageOverride, savedRicherPageOverride))
  )
  const formDeskAccessStatus = moduleAccessStatus?.formdesk
  const stokaAccessStatus = moduleAccessStatus?.stoka
  const sealAccessStatus = moduleAccessStatus?.seal
  const richerAccessStatus = moduleAccessStatus?.richer
  const expensesAccessStatus = moduleAccessStatus?.expenses
  const calculatorAccessStatus = moduleAccessStatus?.calculator
  const folioAccessStatus = moduleAccessStatus?.folio
  const openModuleCount = moduleAccessStatus
    ? MODULE_OPTIONS.filter((module) => moduleAccessStatus[module.key]?.canOpen).length
    : null
  const formDeskCustomerTotal = (formDeskPermissions?.customers ?? []).length
  const stokaCustomerTotal = (stokaPermissions?.customers ?? []).length
  const formDeskCustomerSummary = formDeskProfile ? `${selectedCustomerIds.length}/${formDeskCustomerTotal}` : '未初始化'
  const currentFormDeskRoleLabel = formDeskPagePermissions?.roleLabel ?? formDeskRoleLabel(formDeskRole)
  const currentStokaRoleLabel = stokaPagePermissions?.roleLabel ?? stokaRoleLabel(stokaRole)
  const currentSealRoleLabel = sealPagePermissions?.roleLabel ?? sealRoleLabel(sealRole)
  const currentRicherRoleLabel = richerPagePermissions?.roleLabel ?? richerRoleLabel(richerRole)
  const stokaSummary = stokaProfile ? `${currentStokaRoleLabel} · ${stokaLocalStatusLabel(stokaStatus)}` : '未初始化'
  const stokaCustomerScopeSummary = stokaCustomerScope
    ? (selectedStokaCustomerScopeIds.length > 0 ? `${selectedStokaCustomerScopeIds.length}/${stokaCustomerTotal}` : '全部客户')
    : '未初始化'
  const stokaDefaultCustomerSummary = stokaProfile
    ? `${selectedStokaDefaultManagedCustomerIds.length}/${stokaCustomerTotal}`
    : '未初始化'
  const sealSummary = sealProfile ? `${currentSealRoleLabel} · ${sealStatus === 'inactive' ? '本地停用' : '启用'}` : '未初始化'
  const richerSummary = richerProfile ? `${currentRicherRoleLabel} · ${richerLocalStatusLabel(richerStatus)}` : '未初始化'

  useEffect(() => {
    onDirtyChange(formDeskDirty || stokaDirty || sealDirty || richerDirty)
  }, [formDeskDirty, onDirtyChange, richerDirty, sealDirty, stokaDirty])

  useEffect(() => {
    onRegisterSaveHandler(async () => {
      if (formDeskDirty && !await saveFormDeskCustomerAccess()) return false
      if (stokaDirty && !await saveStokaBusinessPermissions()) return false
      if (sealDirty && !await saveSealBusinessPermissions()) return false
      if (richerDirty && !await saveRicherBusinessPermissions()) return false
      return true
    })

    return () => onRegisterSaveHandler(null)
  }, [
    formDeskDirty,
    onRegisterSaveHandler,
    saveFormDeskCustomerAccess,
    saveSealBusinessPermissions,
    saveRicherBusinessPermissions,
    saveStokaBusinessPermissions,
    sealDirty,
    stokaDirty,
    richerDirty,
  ])

  return (
    <section className="detail-section business-permission-section" aria-labelledby="business-permissions-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h3 id="business-permissions-title">业务权限</h3>
        </div>
      </div>

      {isLoading ? <LoadingState message="正在加载业务权限..." /> : null}
      {account.isPlatformAdmin ? <p className="permission-lock-note">平台管理员在全部 App 按管理员生效，角色和功能权限不可单独降级。账号停用和密码修改要求仍然生效。</p> : null}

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
          <div className="permission-overview-item">
            <span>管理会计</span>
            <strong>{richerSummary}</strong>
            <small>业务权限由管理会计管理</small>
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
                      <span>当前已保存角色：{moduleDefaultRoleLabel(account, module.key, { permissions: permissions ?? undefined, isLoading })}</span>
                      <span>数据范围：{moduleDataScopeSummary(account, module.key, permissions)}</span>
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

      <fieldset className="permission-module-stack" disabled={isLoading || isSavingPermissions}>
        <section className="permission-module-card" aria-label="FormDesk 模块">
          <div className="permission-module-card-header">
            <h4 id="formdesk-module-title">FormDesk 模块{formDeskDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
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
              <dd>{formDeskProfile || formDeskPagePermissions ? currentFormDeskRoleLabel : '未初始化'}</dd>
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
                <RoleChecklist
                  disabled={formDeskLocked || !formDeskProfile}
                  moduleLabel="FormDesk"
                  options={FORMDESK_ROLE_OPTIONS}
                  rolePermissionDefaults={formDeskPermissions?.rolePermissionDefaults}
                  value={formDeskRole}
                  onChange={setFormDeskRoleDraft}
                />
                {formDeskProfile ? (
                  <section className="role-permission-summary" aria-labelledby="formdesk-customer-list-title">
                    <h4 id="formdesk-customer-list-title">客户权限</h4>
                    <div className="checkbox-grid">
                      {(formDeskPermissions?.customers ?? []).map((customer) => (
                        <Checkbox
                            ariaLabel={customer.name}
                            checked={selectedCustomerIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={formDeskLocked}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleCustomer(customer.id, checked)}
                        >
                          <span>
                            {customer.name}
                            {customer.shortName && customer.shortName !== customer.name ? ` (${customer.shortName})` : ''}
                          </span>
                        </Checkbox>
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
            {formDeskMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('formdesk', setFormDeskMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={formDeskMessage} />
            <ToastMessage value={formDeskMessage} />
          </section>
        </section>

        <section className="permission-module-card" aria-label="Stoka 模块">
          <div className="permission-module-card-header">
            <h4 id="stoka-module-title">Stoka 模块{stokaDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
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
              <dd>{stokaProfile ? currentStokaRoleLabel : '未初始化'}</dd>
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
                <RoleChecklist
                  disabled={stokaLocked || !stokaProfile}
                  moduleLabel="Stoka"
                  options={STOKA_ROLE_OPTIONS.map((option) => ({
                    ...option,
                    description: stokaRoleDescription(option.value),
                  }))}
                  rolePermissionDefaults={stokaPermissions?.rolePermissionDefaults}
                  value={stokaRole}
                  onChange={setStokaRole}
                />
                <div className="stoka-control-grid">
                  <SelectField ariaLabel="Stoka 本地状态" disabled={stokaLocked || !stokaProfile} label="Stoka 本地状态" options={[{ value: 'active', label: stokaLocalStatusLabel('active') }, { value: 'inactive', label: stokaLocalStatusLabel('inactive') }]} sortOptions={false} value={stokaStatus} onChange={(value) => setStokaStatus(value as StokaLocalStatus)} />
                </div>
                <section className="role-permission-summary" aria-labelledby="stoka-customer-scope-title">
                  <h4 id="stoka-customer-scope-title">Stoka 客户范围</h4>
                  {stokaCustomerScope ? (
                    <fieldset className="checkbox-grid checkbox-grid--fieldset" aria-label="Stoka 客户范围">
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <Checkbox
                            ariaLabel={`客户范围：${customer.name}`}
                            checked={selectedStokaCustomerScopeIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={stokaLocked || stokaCustomerScope.locked}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleStokaCustomerScope(customer.id, checked)}
                        >
                          <span>客户范围：{customer.name}</span>
                        </Checkbox>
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
                        <Checkbox
                            ariaLabel={`默认管理客户：${customer.name}`}
                            checked={selectedStokaDefaultManagedCustomerIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={stokaLocked || !stokaProfile}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleStokaDefaultManagedCustomer(customer.id, checked)}
                        >
                          <span>默认管理客户：{customer.name}</span>
                        </Checkbox>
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
            {stokaMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('stoka', setStokaMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={stokaMessage} />
            <ToastMessage value={stokaMessage} />
          </section>
        </section>

        <section className="permission-module-card" aria-label="Seal 模块">
          <div className="permission-module-card-header">
            <h4 id="seal-module-title">Seal 模块{sealDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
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
              <dd>{sealProfile || sealPagePermissions ? currentSealRoleLabel : '未初始化'}</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="seal-permission-title">
            <h3 id="seal-permission-title">Seal 角色与页面权限</h3>
            {sealProfile || sealPagePermissions ? (
              <div className="confirm-stack">
                <RoleChecklist
                  disabled={sealLocked || !sealProfile}
                  moduleLabel="Seal"
                  options={SEAL_ROLE_OPTIONS}
                  rolePermissionDefaults={sealPermissions?.rolePermissionDefaults}
                  value={sealRole}
                  onChange={setSealRoleDraft}
                />
                <SelectField
                  ariaLabel="Seal 本地状态"
                  disabled={sealLocked || !sealProfile || isSavingSeal}
                  label="Seal 本地状态"
                  options={[{ value: 'active', label: '启用' }, { value: 'inactive', label: '停用' }]}
                  sortOptions={false}
                  value={sealStatus}
                  onChange={(value) => setSealStatusDraft(value as SealLocalStatus)}
                />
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
            {sealMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('seal', setSealMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={sealMessage} />
            <ToastMessage value={sealMessage} />
          </section>
        </section>

        <section className="permission-module-card" aria-label="管理会计模块">
          <div className="permission-module-card-header">
            <h4 id="richer-module-title">管理会计模块{richerDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
            <span className={moduleAccessPillClass(richerAccessStatus)}>
              {moduleAccessPillLabel(richerAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(richerAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{richerProfile ? currentRicherRoleLabel : '未初始化'}</dd>
            </div>
            <div>
              <dt>本地状态</dt>
              <dd>{richerProfile ? richerLocalStatusLabel(richerStatus) : '未初始化'}</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="richer-permission-title">
            <h3 id="richer-permission-title">管理会计角色与业务权限</h3>
            {richerProfile ? (
              <div className="confirm-stack">
                <RoleChecklist
                  disabled={richerLocked || isSavingRicher}
                  moduleLabel="管理会计"
                  options={RICHER_ROLE_OPTIONS}
                  rolePermissionDefaults={richerPermissions?.rolePermissionDefaults}
                  value={richerRole}
                  onChange={setRicherRoleDraft}
                />
                <section className="role-permission-summary" aria-label="管理会计角色固定能力">
                  <h4>随角色固定的范围与管理权限{richerDirty ? <small className="permission-draft-label">待保存预览</small> : null}</h4>
                  <dl className="permission-module-meta">
                    <div><dt>业务范围</dt><dd>{richerRole === 'sales' ? '仅本人负责的业务' : '全局业务'}</dd></div>
                    <div><dt>分配业务负责人</dt><dd>{richerRole === 'sales' ? '不可分配' : '可分配'}</dd></div>
                    <div><dt>审计、权限与 API 设置</dt><dd>{richerRole === 'admin' ? '可管理' : '仅管理员可管理'}</dd></div>
                  </dl>
                  <p className="summary-copy">下方功能勾选不改变这些范围和管理权限。</p>
                </section>
                <div className="stoka-control-grid">
                  <SelectField
                    ariaLabel="管理会计本地状态"
                    disabled={richerLocked || isSavingRicher}
                    label="管理会计本地状态"
                    options={[
                      { value: 'active', label: richerLocalStatusLabel('active') },
                      { value: 'inactive', label: richerLocalStatusLabel('inactive') },
                    ]}
                    sortOptions={false}
                    value={richerStatus}
                    onChange={(value) => setRicherStatus(value as RicherLocalStatus)}
                  />
                </div>
                <p className="summary-copy">
                  {richerLocked
                    ? '平台管理员在管理会计中始终是管理员，不能在此降级或停用。'
                    : RICHER_ROLE_OPTIONS.find((option) => option.value === richerRole)?.description}
                </p>
                <PagePermissionEditor
                  disabled={isSavingRicher}
                  locked={richerLocked}
                  moduleLabel="管理会计"
                  overrideDraft={richerPageOverride}
                  pagePermissions={richerPagePermissions}
                  onOverrideChange={setRicherPageOverride}
                />
                <p className="summary-copy">
                  {richerPermissions?.note ?? '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。'}
                </p>
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认管理会计`}
                    disabled={richerLocked || isSavingRicher}
                    placeholder={`输入 ${account.username} 确认`}
                    value={richerConfirmation}
                    onChange={(event) => setRicherConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={richerLocked || richerConfirmation !== account.username || isSavingRicher}
                    onClick={() => void saveRicherBusinessPermissions()}
                  >
                    保存管理会计
                  </Button>
                </div>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.richer)}
                message="这个账号的管理会计模块资料正在初始化或未返回。"
              />
            )}
            {richerMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('richer', setRicherMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={richerMessage} />
            <ToastMessage value={richerMessage} />
          </section>
        </section>

        <DerivedRoleModuleCard
          accessStatus={expensesAccessStatus}
          moduleLabel="Expenses"
          roleLabel={account.isPlatformAdmin ? '管理员（由 PassAuth 派生）' : '普通用户（由 PassAuth 派生）'}
        />

        <DerivedRoleModuleCard
          accessStatus={calculatorAccessStatus}
          moduleLabel="Calculator"
          roleLabel={account.isPlatformAdmin ? '管理员（由 PassAuth 派生）' : '普通用户（由 PassAuth 派生）'}
        />

        <DerivedRoleModuleCard
          accessStatus={folioAccessStatus}
          moduleLabel="资料中心"
          roleLabel={account.isPlatformAdmin ? '管理员（由 PassAuth 派生）' : '只读用户（由 PassAuth 派生）'}
        />
      </fieldset>
    </section>
  )
}
