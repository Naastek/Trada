import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ServerCog, ShieldCheck, SlidersHorizontal, UserPlus, X } from "lucide-react"
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from "@trada/shared/moduleAccess"
import { evaluatePassword } from "@trada/shared/passwordPolicy"
import { replaceSearchParams } from "@trada/shared/navigationState"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, IconButton } from "@trada/ui/controls"
import { Checkbox } from "@trada/ui/checkbox"
import { SearchField, SelectField } from "@trada/ui/form"
import { HelpTip, Modal, ModalActions, Page, Section, useConfirmDialog } from "@trada/ui/surfaces"
import { DynamicSummary, type DynamicSummaryItem } from "@trada/ui/dynamicSummary"
import { EmptyState, ErrorState, LoadingState, SuccessState } from "@trada/ui/states"
import { TableEmptyState } from "@trada/ui/table"
import { createAccount, generateAccountTemporaryPassword, getBusinessPermissions, getSystemConnections, listAccounts, listLoginRecords, resetAccountPassword, setAccountProfile, setAccountStatus, setModuleGrant, setModuleRoleLabel, setPlatformRoleLabel, type AccountStatus, type AccountType, type AccountWithGrants, type BusinessPermissions, type LoginRecord, type ModuleConnectionDiagnostic, type PublicAccount } from "../api"
import { AccountTable } from "../components/AccountTable"
import type { TemporaryPasswordRowState } from "../components/AccountTable"
import { ToastMessage } from "../components/Toast"
import { PasswordStrength } from "../components/PasswordStrength"
import { type RoleLabelSnapshot, MODULE_OPTIONS, moduleDefaultRoleLabel } from "./accountPermissionModel"
import { BusinessPermissionPanel } from "./BusinessPermissionPanel"

interface IdManagerProps {
  currentAccount: PublicAccount
  onCurrentAccountChange?: (account: AccountWithGrants) => void
}

type ModuleFilter = 'all' | ModuleKey

type StatusFilter = 'all' | AccountStatus

type RoleLabelProject =
  | { key: 'passauth'; label: 'PassAuth'; kind: 'platform' }
  | { key: ModuleKey; label: string; kind: 'module'; moduleKey: ModuleKey }

type RoleLabelProjectKey = RoleLabelProject['key']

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
