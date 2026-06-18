import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { History, KeyRound, Search, ServerCog, ShieldCheck, SlidersHorizontal, UserPlus, X } from 'lucide-react'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'
import { Button, IconButton } from '@trada/ui/controls'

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
  setAccountStatus,
  setModuleGrant,
  setPlatformRoleLabel,
  setStokaBusinessRole,
  setStokaDefaultManagedCustomers,
  type AccountStatus,
  type AccountType,
  type AccountWithGrants,
  type BusinessPermissions,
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

function accountMatchesModule(account: AccountWithGrants, moduleFilter: ModuleFilter) {
  if (moduleFilter === 'all') {
    return true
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
      const shouldSave = window.confirm('是否保存当前未保存的修改？')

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
      const shouldSave = window.confirm('是否保存当前未保存的修改？')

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
    <section className="manager-screen" aria-labelledby="permission-management-title">
      <header className="admin-header">
        <div>
          <p className="eyebrow">PassAuth</p>
          <h1 id="permission-management-title">权限管理</h1>
          <p className="header-copy">
            当前登录：{accountDisplayName(currentAccount)}（{currentAccount.username}）。统一管理账号状态、模块访问和业务权限入口。
          </p>
        </div>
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
      </header>

      <ToastMessage value={createMessage} />

      {showDiagnostics ? (
        <>
          <SystemConnectionsPanel />
          <LoginRecordsPanel />
        </>
      ) : null}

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
          </select>
        </label>
      </section>

      {error ? <p className="error-message">{error}</p> : null}
      {isLoading ? <p className="loading-state">正在加载账号...</p> : null}

      <div className="manager-layout">
        <section className="table-panel" aria-label="账号表格">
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
          onPasswordReset={resetAccountPassword}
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

      {createAccountOpen ? (
        <div className="account-dialog-layer create-account-dialog-layer">
          <section
            className="account-dialog create-account-dialog trada-motion-surface trada-motion-surface--dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-account-title"
          >
            <div className="detail-header">
              <div>
                <p className="eyebrow">PassAuth</p>
                <h2 id="create-account-title">新增账号</h2>
              </div>
              <IconButton icon={<X aria-hidden="true" size={16} />} label="关闭新增账号" onClick={() => setCreateAccountOpen(false)} />
            </div>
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
            <footer className="account-dialog-footer">
              <Button onClick={() => setCreateAccountOpen(false)}>
                取消
              </Button>
              <Button disabled={!canCreateAccount} type="submit" form="create-account-form" variant="primary">
                创建账号
              </Button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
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
      <div className="section-title-row">
        <History aria-hidden="true" size={16} />
        <div>
          <h2 id="login-records-title">登录记录</h2>
          <p className="summary-copy">最近 200 条成功登录</p>
        </div>
      </div>
      {isLoading ? <p className="summary-copy">正在加载登录记录...</p> : null}
      {message ? <p className="error-message">{message}</p> : null}
      {!isLoading && !message && records.length === 0 ? <p className="empty-state">暂无登录记录。</p> : null}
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
      <div className="section-title-row">
        <ServerCog aria-hidden="true" size={16} />
        <div>
          <h2 id="system-connections-title">系统连接</h2>
          <p className="summary-copy">只读诊断模块内部管理接口；不会显示 token 或修改连接配置。</p>
        </div>
      </div>
      {isLoading ? <p className="summary-copy">正在检查系统连接...</p> : null}
      {message ? <p className="error-message">{message}</p> : null}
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
    <div className="account-dialog-layer role-label-dialog-layer">
      <section
        className="account-dialog role-label-dialog trada-motion-surface trada-motion-surface--dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-label-dialog-title"
      >
        <div className="detail-header">
          <div>
            <p className="eyebrow">批量编辑</p>
            <h2 id="role-label-dialog-title">批量编辑左下角角色文字</h2>
            <p className="summary-copy">这些文字只用于各项目侧栏左下角显示，不改变模块业务权限。</p>
          </div>
          <div className="role-label-dialog-header-actions">
            <span className="summary-copy">{changeCount > 0 ? `${changeCount} 项未保存` : '无未保存修改'}</span>
            <Button disabled={changeCount === 0 || isSaving} variant="primary" onClick={onSave}>
              {isSaving ? '保存中' : '保存角色文字'}
            </Button>
            <IconButton icon={<X aria-hidden="true" size={16} />} label="关闭编辑用户角色" onClick={onClose} />
          </div>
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
        <footer className="account-dialog-footer">
          <Button onClick={onClose}>
            关闭
          </Button>
        </footer>
      </section>
    </div>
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
      {accounts.length === 0 ? <p className="empty-state">暂无账号可编辑。</p> : null}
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
  onPasswordReset: (accountId: string, newPassword: string, confirmation: string) => Promise<{ ok: true }>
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
  const [resetConfirmation, setResetConfirmation] = useState('')
  const [resetMessage, setResetMessage] = useState('')
  const [isSavingShared, setIsSavingShared] = useState(false)
  const [isResetting, setIsResetting] = useState(false)
  const [businessPermissionDirty, setBusinessPermissionDirty] = useState(false)
  const previousAccountIdRef = useRef<string | null>(null)
  const businessSaveHandlerRef = useRef<(() => Promise<boolean>) | null>(null)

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
      await onPasswordReset(activeAccount.id, temporaryPassword.trim(), resetConfirmation)
      setResetMessage('密码重置完成')
      setTemporaryPassword('')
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
        className="account-dialog trada-motion-surface trada-motion-surface--drawer"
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
          <section className="detail-section account-overview-section" aria-labelledby="account-overview-title">
            <div className="section-title-row">
              <ShieldCheck aria-hidden="true" size={16} />
              <h3 id="account-overview-title">账号概览</h3>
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
            </dl>
          </section>

          <section className="detail-section" aria-labelledby="shared-settings-title">
            <div className="section-title-row">
              <ShieldCheck aria-hidden="true" size={16} />
              <h3 id="shared-settings-title">共享账号与模块入口</h3>
            </div>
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
            <section className="detail-section" aria-labelledby="self-admin-title">
              <div className="section-title-row">
                <KeyRound aria-hidden="true" size={16} />
                <h3 id="self-admin-title">当前管理员保护</h3>
              </div>
              <p className="summary-copy">
                当前登录管理员不能在这里修改自己的账号状态。请使用普通密码修改流程，或由另一位平台管理员处理账号状态变更。
              </p>
            </section>
          ) : (
            <section className="detail-section" aria-labelledby="password-reset-title">
              <div className="section-title-row">
                <KeyRound aria-hidden="true" size={16} />
                <h3 id="password-reset-title">重置密码</h3>
              </div>
              {!resetOpen ? (
                <Button onClick={() => setResetOpen(true)}>
                  重置密码
                </Button>
              ) : (
                <div className="confirm-stack">
                  <label>
                    临时密码
                    <input
                      type="password"
                      value={temporaryPassword}
                      onChange={(event) => setTemporaryPassword(event.target.value)}
                    />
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

        <footer className="account-dialog-footer">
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
  const [formDeskConfirmation, setFormDeskConfirmation] = useState('')
  const [formDeskMessage, setFormDeskMessage] = useState('')
  const [stokaRole, setStokaRole] = useState<StokaRole>('planner')
  const [savedStokaRole, setSavedStokaRole] = useState<StokaRole>('planner')
  const [stokaStatus, setStokaStatus] = useState<StokaLocalStatus>('active')
  const [savedStokaStatus, setSavedStokaStatus] = useState<StokaLocalStatus>('active')
  const [selectedStokaDefaultManagedCustomerIds, setSelectedStokaDefaultManagedCustomerIds] = useState<string[]>([])
  const [savedStokaDefaultManagedCustomerIds, setSavedStokaDefaultManagedCustomerIds] = useState<string[]>([])
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [stokaMessage, setStokaMessage] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)
  const moduleGrantFingerprint = useMemo(
    () => account.grants.map((grant) => `${grant.moduleKey}:${grant.enabled}`).sort().join('|'),
    [account.grants],
  )

  const refreshModuleAccessStatus = useCallback(async () => {
    const response = await getModuleAccessStatus(account.id)
    setModuleAccessStatus(response)
    setModuleAccessMessage('')
  }, [account.id])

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
      setSelectedStokaDefaultManagedCustomerIds([])
      setSavedStokaDefaultManagedCustomerIds([])

      try {
        const [response, accessStatusResponse] = await Promise.all([
          getBusinessPermissions(account.id),
          getModuleAccessStatus(account.id),
        ])

        if (!isCurrent) return

        setPermissions(response)
        setModuleAccessStatus(accessStatusResponse)
        const formdesk = moduleData<FormDeskBusinessPermissions>(response.formdesk)
        const stoka = moduleData<StokaBusinessPermissions>(response.stoka)
        const nextCustomerIds = formdesk?.profile?.customerIds ?? []
        const nextStokaRole = stoka?.profile?.role ?? 'planner'
        const nextStokaStatus = stoka?.profile?.status === 'inactive' ? 'inactive' : 'active'
        const nextStokaDefaultManagedCustomerIds = stoka?.profile?.defaultManagedCustomerIds ?? []
        onStokaRoleSnapshot(account.id, stoka?.profile?.role ?? null, moduleErrorMessage(response.stoka) || 'Stoka 角色未初始化')

        setSelectedCustomerIds(nextCustomerIds)
        setSavedCustomerIds(nextCustomerIds)
        setStokaRole(nextStokaRole)
        setSavedStokaRole(nextStokaRole)
        setStokaStatus(nextStokaStatus)
        setSavedStokaStatus(nextStokaStatus)
        setSelectedStokaDefaultManagedCustomerIds(nextStokaDefaultManagedCustomerIds)
        setSavedStokaDefaultManagedCustomerIds(nextStokaDefaultManagedCustomerIds)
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
  }, [account.id, account.status, moduleGrantFingerprint, onStokaRoleSnapshot])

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

  const saveFormDeskCustomerAccess = useCallback(async () => {
    if (formDeskConfirmation !== account.username) {
      setFormDeskMessage(`请输入 ${account.username} 确认`)
      return false
    }

    setIsSavingFormDesk(true)
    setFormDeskMessage('')

    try {
      const response = await setFormDeskCustomerPermissions(account.id, selectedCustomerIds, formDeskConfirmation)
      setPermissions((currentPermissions) =>
        currentPermissions
          ? {
              ...currentPermissions,
              formdesk: {
                ...currentPermissions.formdesk,
                ok: true,
                data: {
                  ...(moduleData<FormDeskBusinessPermissions>(currentPermissions.formdesk) ?? { customers: [] }),
                  profile: response.profile,
                },
              },
            }
          : currentPermissions,
      )
      setSelectedCustomerIds(response.profile.customerIds)
      setSavedCustomerIds(response.profile.customerIds)
      await refreshModuleAccessStatus()
      setFormDeskConfirmation('')
      setFormDeskMessage('FormDesk 客户权限已保存')
      return true
    } catch (error) {
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk 客户权限更新失败')
      return false
    } finally {
      setIsSavingFormDesk(false)
    }
  }, [account.id, account.username, formDeskConfirmation, refreshModuleAccessStatus, selectedCustomerIds])

  const saveStokaBusinessPermissions = useCallback(async () => {
    if (stokaConfirmation !== account.username) {
      setStokaMessage(`请输入 ${account.username} 确认`)
      return false
    }

    setIsSavingStoka(true)
    setStokaMessage('')

    try {
      let roleResponse: Awaited<ReturnType<typeof setStokaBusinessRole>> | null = null
      let defaultManagedResponse: Awaited<ReturnType<typeof setStokaDefaultManagedCustomers>> | null = null

      if (stokaRole !== savedStokaRole || stokaStatus !== savedStokaStatus) {
        roleResponse = await setStokaBusinessRole(account.id, stokaRole, stokaStatus, stokaConfirmation)
      }

      if (!sameStringSet(selectedStokaDefaultManagedCustomerIds, savedStokaDefaultManagedCustomerIds)) {
        defaultManagedResponse = await setStokaDefaultManagedCustomers(
          account.id,
          selectedStokaDefaultManagedCustomerIds,
          stokaConfirmation,
        )
      }

      const nextProfile = defaultManagedResponse?.profile ?? roleResponse?.profile
      const nextRolePermissions = roleResponse?.rolePermissions

      if (!nextProfile) {
        setStokaConfirmation('')
        setStokaMessage('Stoka 权限没有变化')
        return true
      }

      setPermissions((currentPermissions) =>
        currentPermissions
          ? {
              ...currentPermissions,
              stoka: {
                ...currentPermissions.stoka,
                ok: true,
                data: {
                  ...(moduleData<StokaBusinessPermissions>(currentPermissions.stoka) ?? { rolePermissions: [], customers: [] }),
                  profile: nextProfile,
                  rolePermissions:
                    nextRolePermissions ??
                    moduleData<StokaBusinessPermissions>(currentPermissions.stoka)?.rolePermissions ??
                    [],
                },
              },
          }
        : currentPermissions,
      )
      setStokaRole(nextProfile.role)
      setStokaStatus(nextProfile.status === 'inactive' ? 'inactive' : 'active')
      setSavedStokaRole(nextProfile.role)
      setSavedStokaStatus(nextProfile.status === 'inactive' ? 'inactive' : 'active')
      setSelectedStokaDefaultManagedCustomerIds(nextProfile.defaultManagedCustomerIds ?? [])
      setSavedStokaDefaultManagedCustomerIds(nextProfile.defaultManagedCustomerIds ?? [])
      onStokaRoleSnapshot(account.id, nextProfile.role)
      await refreshModuleAccessStatus()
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
    refreshModuleAccessStatus,
    savedStokaDefaultManagedCustomerIds,
    savedStokaRole,
    savedStokaStatus,
    selectedStokaDefaultManagedCustomerIds,
    onStokaRoleSnapshot,
    stokaConfirmation,
    stokaRole,
    stokaStatus,
  ])

  const formDeskPermissions = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
  const stokaPermissions = moduleData<StokaBusinessPermissions>(permissions?.stoka)
  const sealPermissions = moduleData<SealBusinessPermissions>(permissions?.seal)
  const formDeskProfile = formDeskPermissions?.profile ?? null
  const stokaProfile = stokaPermissions?.profile ?? null
  const sealProfile = sealPermissions?.profile ?? null
  const stokaRolePermissionDetails = rolePermissionDetails(stokaPermissions, stokaRole)
  const formDeskDirty = Boolean(formDeskProfile) && !sameStringSet(selectedCustomerIds, savedCustomerIds)
  const stokaDirty = Boolean(stokaProfile) && (
    stokaRole !== savedStokaRole ||
    stokaStatus !== savedStokaStatus ||
    !sameStringSet(selectedStokaDefaultManagedCustomerIds, savedStokaDefaultManagedCustomerIds)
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
  const stokaDefaultCustomerSummary = stokaProfile
    ? `${selectedStokaDefaultManagedCustomerIds.length}/${stokaCustomerTotal}`
    : '未初始化'
  const sealSummary = sealProfile ? (sealProfile.status === 'inactive' ? '本地停用' : '已初始化') : '未初始化'

  useEffect(() => {
    onDirtyChange(formDeskDirty || stokaDirty)
  }, [formDeskDirty, onDirtyChange, stokaDirty])

  useEffect(() => {
    onRegisterSaveHandler(async () => {
      let saved = true

      if (formDeskDirty) {
        saved = (await saveFormDeskCustomerAccess()) && saved
      }

      if (stokaDirty) {
        saved = (await saveStokaBusinessPermissions()) && saved
      }

      return saved
    })

    return () => onRegisterSaveHandler(null)
  }, [formDeskDirty, onRegisterSaveHandler, saveFormDeskCustomerAccess, saveStokaBusinessPermissions, stokaDirty])

  return (
    <section className="detail-section business-permission-section" aria-labelledby="business-permissions-title">
      <div className="section-title-row">
        <ShieldCheck aria-hidden="true" size={16} />
        <h3 id="business-permissions-title">业务权限</h3>
      </div>

      {isLoading ? <p className="summary-copy">正在加载业务权限...</p> : null}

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
          ) : (
            <p className="summary-copy">正在加载模块可进入状态...</p>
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
              <dt>客户</dt>
              <dd>{formDeskCustomerSummary}</dd>
            </div>
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="formdesk-customer-access-title">
            <h3 id="formdesk-customer-access-title">FormDesk 客户权限</h3>
            {formDeskProfile ? (
              <>
                <div className="checkbox-grid">
                  {(formDeskPermissions?.customers ?? []).map((customer) => (
                    <label className="checkbox-row" key={customer.id}>
                      <input
                        checked={selectedCustomerIds.includes(customer.id)}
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
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 FormDesk`}
                    placeholder={`输入 ${account.username} 确认`}
                    value={formDeskConfirmation}
                    onChange={(event) => setFormDeskConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={formDeskConfirmation !== account.username || isSavingFormDesk}
                    onClick={() => void saveFormDeskCustomerAccess()}
                  >
                    保存 FormDesk
                  </Button>
                </div>
              </>
            ) : (
              <p className="summary-copy">
                {moduleErrorMessage(permissions?.formdesk) || '这个账号的 FormDesk 模块资料正在初始化或未返回。'}
              </p>
            )}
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
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="stoka-role-title">
            <h3 id="stoka-role-title">Stoka 角色权限</h3>
            {stokaProfile ? (
              <div className="confirm-stack">
                <p className="role-current-summary">Stoka 角色：{stokaRoleLabel(stokaRole)}</p>
                <div className="stoka-control-grid">
                  <label>
                    修改 Stoka 角色
                    <select value={stokaRole} onChange={(event) => setStokaRole(event.target.value as StokaRole)}>
                      {STOKA_ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Stoka 本地状态
                    <select value={stokaStatus} onChange={(event) => setStokaStatus(event.target.value as StokaLocalStatus)}>
                      <option value="active">{stokaLocalStatusLabel('active')}</option>
                      <option value="inactive">{stokaLocalStatusLabel('inactive')}</option>
                    </select>
                  </label>
                </div>
                <section className="role-permission-summary" aria-labelledby="stoka-default-managed-customers-title">
                  <h4 id="stoka-default-managed-customers-title">默认管理客户</h4>
                  {(stokaPermissions?.customers ?? []).length > 0 ? (
                    <div className="checkbox-grid">
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <label className="checkbox-row" key={customer.id}>
                          <input
                            checked={selectedStokaDefaultManagedCustomerIds.includes(customer.id)}
                            type="checkbox"
                            onChange={(event) => toggleStokaDefaultManagedCustomer(customer.id, event.currentTarget.checked)}
                          />
                          <span>{customer.name}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="summary-copy">Stoka 暂未返回客户列表。</p>
                  )}
                </section>
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 Stoka`}
                    placeholder={`输入 ${account.username} 确认`}
                    value={stokaConfirmation}
                    onChange={(event) => setStokaConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={stokaConfirmation !== account.username || isSavingStoka}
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
                    <p className="summary-copy">Stoka 暂未返回这个角色的权限明细。</p>
                  )}
                </section>
              </div>
            ) : (
              <p className="summary-copy">
                {moduleErrorMessage(permissions?.stoka) || '这个账号的 Stoka 模块资料正在初始化或未返回。'}
              </p>
            )}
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
              <dt>业务权限</dt>
              <dd>Seal 内管理</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="seal-boundary-title">
            <h3 id="seal-boundary-title">Seal 用印边界</h3>
            {sealProfile ? (
              <p className="summary-copy">
                {sealPermissions?.note || 'Seal 的用印权限、印章库、签名库、归档和审计记录由 Seal 模块独立管理。'}
              </p>
            ) : (
              <p className="summary-copy">
                {moduleErrorMessage(permissions?.seal) || '这个账号的 Seal 模块资料正在初始化或未返回。'}
              </p>
            )}
          </section>
        </section>
      </div>
    </section>
  )
}
