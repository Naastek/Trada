import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { requestErrorMessage } from '../api'
import { mergePermissionSnapshot } from './businessPermissionAccess'
import { ScrollArea } from '@trada/ui/scrollArea'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ServerCog, ShieldCheck, SlidersHorizontal, UserPlus } from "lucide-react"
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from "@trada/shared/moduleAccess"
import { TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology"
import { readAllowedSearchParam } from "@trada/shared/navigationState"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button } from "@trada/ui/controls"
import { Field, SearchField, SelectField } from "@trada/ui/form"
import { HelpTip, Modal, ModalActions, Page, Section, useConfirmDialog } from "@trada/ui/surfaces"
import { DynamicSummary, type DynamicSummaryItem } from "@trada/ui/dynamicSummary"
import { EmptyState, ErrorState, LoadingState, StatusBadge, SuccessState } from "@trada/ui/states"
import { DataTableColumnGroup, TableEmptyState, TableSortHeader, TableToolbar, type DataTableColumnSpec, type TableSortDirection } from "@trada/ui/table"
import { createAccount, generateAccountTemporaryPassword, getBusinessPermissions, getSystemConnections, listAccounts, listLoginRecords, resetAccountPassword, setAccountProfile, setAccountStatus, setModuleRoleLabel, setPlatformRoleLabel, type AccountStatus, type AccountType, type AccountWithGrants, type BusinessPermissions, type LoginRecord, type ModuleConnectionDiagnostic, type PublicAccount } from "../api"
import { AccountTable } from "../components/AccountTable"
import type { TemporaryPasswordRowState } from "../components/AccountTable"
import { ToastMessage } from "../components/Toast"
import { MODULE_OPTIONS, accountMatchesModule } from "./accountPermissionModel"
import { AccountDetailPanel } from './AccountDetail'
import type { AccountDetailSection } from './AccountDetail'
import { detailHistoryIndex, markDetailHistoryEntry, writeDetailUrl, writePermissionAppUrl } from './passAuthHistory'
import { formatLoginTime, ROLE_LABEL_PROJECTS, accountDisplayName, projectRoleLabelOverride, currentProjectRoleLabelText, connectionStatusLabel, formatTemporaryCredential } from './idManagerPresentation'
import type { RoleLabelProject, RoleLabelProjectKey, RoleLabelSnapshots } from './idManagerPresentation'
interface IdManagerProps {
  currentAccount: PublicAccount
  onCurrentAccountChange?: (account: AccountWithGrants) => void
  onRegisterLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void
}

const ACCOUNT_DETAIL_SECTIONS: AccountDetailSection[] = ['profile', 'modules', 'business']
export const PASSAUTH_DETAIL_NAVIGATION_EVENT = 'passauth:detail-navigation'

type ModuleFilter = 'all' | ModuleKey

type StatusFilter = 'all' | AccountStatus

function accountTypeFromAccount(account: PublicAccount): AccountType {
  return account.isPlatformAdmin ? 'platform_admin' : 'standard'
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

function roleLabelDraftKey(accountId: string, projectKey: RoleLabelProjectKey) {
  return `${accountId}:${projectKey}`
}

function supportsDisplayNote(project: RoleLabelProject) {
  return project.kind === 'platform' || ['formdesk', 'stoka', 'seal'].includes(project.moduleKey)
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

export function IdManager({ currentAccount, onCurrentAccountChange, onRegisterLeaveGuard }: IdManagerProps) {
  const [accounts, setAccounts] = useState<AccountWithGrants[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(() => new URL(window.location.href).searchParams.get('account'))
  const [section, setSection] = useState<AccountDetailSection>(() => readAllowedSearchParam('section', ACCOUNT_DETAIL_SECTIONS) ?? 'profile')
  const [permissionApp, setPermissionApp] = useState<ModuleKey | undefined>(() => readAllowedSearchParam('permissionApp', MODULE_KEYS) ?? undefined)
  const [temporaryPasswords, setTemporaryPasswords] = useState<Record<string, TemporaryPasswordRowState>>({})
  const [resettingAccountId, setResettingAccountId] = useState<string | null>(null)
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
  const createdCredentialText = createdCredential
    ? `${formatTemporaryCredential(createdCredential.credential)}\n登录网址：${new URL(TRADA_LOGIN_PATH, window.location.origin).href}`
    : ''
  const [isCreating, setIsCreating] = useState(false)
  const [bulkRoleLabelDrafts, setBulkRoleLabelDrafts] = useState<Record<string, string>>({})
  const [bulkRoleLabelDirtyKeys, setBulkRoleLabelDirtyKeys] = useState<Set<string>>(() => new Set())
  const [bulkRoleLabelMessage, setBulkRoleLabelMessage] = useState('')
  const [isSavingBulkRoleLabels, setIsSavingBulkRoleLabels] = useState(false)
  const [roleLabelSnapshots, setRoleLabelSnapshots] = useState<RoleLabelSnapshots>({})
  const roleSnapshotGeneration = useRef(new Map<string, number>())
  const saveSelectedAccountRef = useRef<(() => Promise<boolean>) | null>(null)
  const currentLocationRef = useRef(window.location.href)
  const currentHistoryIndexRef = useRef(detailHistoryIndex() ?? 0)
  const restorePopstateRef = useRef<{ href: string; resolve: () => void } | null>(null)
  const approvedPopstateRef = useRef<string | null>(null)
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
        setError(requestErrorMessage(requestError, '无法加载账号'))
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
    writeDetailUrl(null, 'profile', true)
  }, [accounts, error, isLoading, selectedAccountId])

  useEffect(() => {
    if (!isLoading && selectedAccount && readAllowedSearchParam('section', ACCOUNT_DETAIL_SECTIONS) === null) {
      writeDetailUrl(selectedAccount.id, 'profile', true)
    }
  }, [isLoading, selectedAccount])

  const updateRoleSnapshot = useCallback((accountId: string, permissions: BusinessPermissions) => {
    roleSnapshotGeneration.current.set(accountId, (roleSnapshotGeneration.current.get(accountId) ?? 0) + 1)
    setRoleLabelSnapshots((current) => ({ ...current, [accountId]: { permissions: mergePermissionSnapshot(current[accountId]?.permissions, permissions) } }))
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
            : { error: requestErrorMessage(result.reason, '角色读取失败') }]]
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
      setBulkRoleLabelMessage(requestErrorMessage(requestError, '显示备注保存失败'))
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

  const requestLeave = useCallback(async () => {
    if (hasUnsavedDetailChanges) {
      const shouldSave = await confirm({
        title: '保存修改后继续？',
        message: '当前账号有未保存修改。保存成功后继续；取消则保留当前位置和草稿。',
        confirmLabel: '保存并继续',
        confirmVariant: 'primary',
      })
      if (!shouldSave) return false
      const saved = await saveSelectedAccountRef.current?.()
      if (!saved) return false
    }
    return true
  }, [confirm, hasUnsavedDetailChanges])

  useEffect(() => {
    onRegisterLeaveGuard?.(requestLeave)
    return () => onRegisterLeaveGuard?.(null)
  }, [onRegisterLeaveGuard, requestLeave])

  useUnsavedChangesGuard(hasUnsavedDetailChanges)

  useEffect(() => {
    if (detailHistoryIndex() === null) markDetailHistoryEntry(currentHistoryIndexRef.current)
    const handlePopState = () => {
      const target = window.location.href
      const previous = currentLocationRef.current
      if (restorePopstateRef.current?.href === target) {
        restorePopstateRef.current.resolve()
        restorePopstateRef.current = null
        return
      }
      if (target === previous) return
      const applyTarget = () => {
        const params = new URL(window.location.href).searchParams
        const requested = params.get('account')
        const validAccount = accounts.some((item) => item.id === requested) ? requested : null
        const requestedSection = readAllowedSearchParam('section', ACCOUNT_DETAIL_SECTIONS) ?? 'profile'
        setSelectedAccountId(validAccount)
        setSection(requestedSection)
        setPermissionApp(readAllowedSearchParam('permissionApp', MODULE_KEYS) ?? undefined)
        if (requested !== validAccount || (validAccount && params.get('section') !== requestedSection)) {
          writeDetailUrl(validAccount, requestedSection, true)
        }
        currentLocationRef.current = window.location.href
        currentHistoryIndexRef.current = detailHistoryIndex() ?? currentHistoryIndexRef.current
        window.dispatchEvent(new Event(PASSAUTH_DETAIL_NAVIGATION_EVENT))
      }
      if (approvedPopstateRef.current === target) {
        approvedPopstateRef.current = null
        applyTarget()
        return
      }
      if (!hasUnsavedDetailChanges) {
        applyTarget()
        return
      }
      const targetIndex = detailHistoryIndex()
      const delta = targetIndex === null ? 0 : currentHistoryIndexRef.current - targetIndex
      if (delta === 0) {
        void requestLeave().then((allowed) => { if (allowed) applyTarget() })
        return
      }
      const restored = new Promise<void>((resolve) => {
        restorePopstateRef.current = { href: previous, resolve }
        window.history.go(delta)
      })
      void restored.then(requestLeave).then((allowed) => {
        if (!allowed) return
        approvedPopstateRef.current = target
        window.history.go(-delta)
      })
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [accounts, hasUnsavedDetailChanges, requestLeave])

  async function selectAccount(account: AccountWithGrants) {
    if (selectedAccountId && selectedAccountId !== account.id && !await requestLeave()) return

    setSelectedAccountId(account.id)
    setSection('profile')
    writeDetailUrl(account.id, 'profile')
    currentLocationRef.current = window.location.href
    currentHistoryIndexRef.current = detailHistoryIndex() ?? currentHistoryIndexRef.current
    setHasUnsavedDetailChanges(false)
  }

  async function closeAccountDetail() {
    if (!await requestLeave()) return
    setSelectedAccountId(null)
    setSection('profile')
    writeDetailUrl(null, 'profile')
    currentLocationRef.current = window.location.href
    currentHistoryIndexRef.current = detailHistoryIndex() ?? currentHistoryIndexRef.current
    setHasUnsavedDetailChanges(false)
  }

  async function changeSection(nextSection: AccountDetailSection) {
    if (nextSection === section || !selectedAccountId) return
    if (!await requestLeave()) return
    setSection(nextSection)
    writeDetailUrl(selectedAccountId, nextSection)
    currentLocationRef.current = window.location.href
    currentHistoryIndexRef.current = detailHistoryIndex() ?? currentHistoryIndexRef.current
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
      setCreateMessage(requestErrorMessage(requestError, '账号创建失败'))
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

      await navigator.clipboard.writeText(createdCredentialText)
      setCreateCopyError('')
      setCreatedCredential({ ...createdCredential, copied: true })
    } catch {
      setCreateCopyError('无法复制登录信息，请手动复制')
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
      setError(requestErrorMessage(requestError, '临时密码生成失败'))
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

      <TableToolbar
        label="账号筛选"
        summary={`当前 ${filteredAccounts.length} 个账号`}
        onReset={usernameFilter || statusFilter !== 'all' || accountTypeFilter !== 'all' || moduleFilter !== 'all' ? () => {
          setUsernameFilter('')
          setStatusFilter('all')
          setAccountTypeFilter('all')
          setModuleFilter('all')
        } : undefined}
      >
        <SearchField
          ariaLabel="按显示名或用户名筛选"
          clearable
          placeholder="筛选显示名或用户名"
          size="compact"
          value={usernameFilter}
          onValueChange={setUsernameFilter}
        />
        <ChoiceSelectControl ariaLabel="模块访问" label="模块访问" options={[{ value: 'all', label: '全部模块' }, ...MODULE_OPTIONS.map((module) => ({ value: module.key, label: `已开通 ${module.label}` }))]} sortOptions={false} selectedValues={[moduleFilter]} onSelectedValuesChange={(values) => setModuleFilter((values[0] as ModuleFilter) ?? 'all')} />
      </TableToolbar>

      {error ? <ErrorState message={error} /> : null}
      {isLoading ? <LoadingState message="正在加载账号..." /> : null}

      <div className="manager-layout">
        <section className="table-panel" aria-labelledby="account-table-title">
          <div className="panel-heading table-panel-heading">
            <div className="panel-title-row">
              <h2 id="account-table-title">账号列表</h2>
              <HelpTip label="账号权限配置说明" content="先开通 App，再配置业务角色、功能权限和数据范围。平台管理员管理全部 App；普通账号在各 App 的角色独立生效。" />
            </div>
          </div>
          <AccountTable
            accounts={filteredAccounts}
            accountTypeFilter={accountTypeFilter}
            currentAccountId={currentAccount.id}
            resettingAccountId={resettingAccountId}
            selectedAccountId={selectedAccountId}
            statusFilter={statusFilter}
            temporaryPasswords={temporaryPasswords}
            onAccountTypeFilterChange={setAccountTypeFilter}
            onCopyTemporaryPassword={(account) => void copyTemporaryPassword(account)}
            onGenerateTemporaryPassword={(account) => void resetTemporaryPassword(account)}
            onSelect={(account) => void selectAccount(account)}
            onStatusFilterChange={setStatusFilter}
          />
        </section>

        <AccountDetailPanel
          account={selectedAccount}
          section={section}
          permissionApp={permissionApp}
          onPermissionAppChange={(key) => {
            currentLocationRef.current = writePermissionAppUrl(key)
            setPermissionApp(key)
          }}
          isCurrentAccount={selectedAccount?.id === currentAccount.id}
          onAccountVerified={(verified) => setAccounts((current) => current.map((item) => item.id === verified.id ? verified : item))}
          onClose={() => void closeAccountDetail()}
          onSectionChange={(next) => void changeSection(next)}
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
        mobilePresentation="sheet"
        open={createAccountOpen}
        title="新增账号"
        onClose={() => setCreateAccountOpen(false)}
      >
        <div className="create-account-dialog-body">
          {createdCredential ? (
            <div className="temporary-password-result create-account-result">
              <SuccessState message={createMessage} />
              <ScrollArea viewportClassName="trada-pre-viewport"><pre>{createdCredentialText}</pre></ScrollArea>
              <Button onClick={() => void copyCreatedCredential()}>
                一键复制登录信息
              </Button>
              {createdCredential.copied ? <span className="copy-state">已复制</span> : null}
              {createCopyError ? <ErrorState message={createCopyError} /> : null}
            </div>
          ) : (
            <>
              <p className="summary-copy">创建时随机生成初始密码，首次登录须修改。</p>
              <form id="create-account-form" className="create-account-form" onSubmit={(event) => void submitNewAccount(event)}>
                <Field
                  label="用户名"
                  autoComplete="username"
                  value={newUsername}
                  onChange={setNewUsername}
                />
                <Field
                  label="显示名"
                  autoComplete="name"
                  value={newDisplayName}
                  onChange={setNewDisplayName}
                />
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
            <Button disabled={!canCreateAccount} loading={isCreating} type="submit" form="create-account-form" variant="primary">
              创建账号
            </Button>
          ) : null}
        </ModalActions>
      </Modal>
      {confirmDialog}
    </Page>
  )
}

const LOGIN_RECORD_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'loggedInAt', width: 'date', minWidth: '11rem' },
  { key: 'account', width: 'identity', minWidth: '11rem' },
  { key: 'userAgent', width: 'wide-content', minWidth: '20rem' },
]

const MODULE_ROLE_LABEL_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'account', width: 'identity', minWidth: '10.5rem' },
  ...ROLE_LABEL_PROJECTS.map((project) => ({
    key: project.key,
    width: 'content' as const,
    minWidth: '10.5rem',
  })),
]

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
        setMessage(requestErrorMessage(error, '无法加载登录记录'))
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

  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<'loggedInAt' | 'username' | null>(null)
  const [sortDirection, setSortDirection] = useState<TableSortDirection>('none')

  const filteredRecords = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    const matched = normalized
      ? records.filter((record) =>
          record.username.toLowerCase().includes(normalized) ||
          (record.displayName ?? '').toLowerCase().includes(normalized) ||
          (record.userAgent ?? '').toLowerCase().includes(normalized),
        )
      : records
    if (!sortKey || sortDirection === 'none') return matched
    const factor = sortDirection === 'asc' ? 1 : -1
    return [...matched].sort((left, right) => {
      if (sortKey === 'loggedInAt') return (Date.parse(left.loggedInAt) - Date.parse(right.loggedInAt)) * factor
      return left.username.localeCompare(right.username, 'zh-CN') * factor
    })
  }, [query, records, sortDirection, sortKey])

  function applySort(key: 'loggedInAt' | 'username', next: TableSortDirection) {
    setSortKey(next === 'none' ? null : key)
    setSortDirection(next)
  }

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
      {!isLoading && !message && records.length > 0 ? (
        <TableToolbar
          label="筛选登录记录"
          summary={`共 ${filteredRecords.length} 条`}
          onReset={query.trim() ? () => setQuery('') : undefined}
        >
          <SearchField
            ariaLabel="搜索登录记录"
            clearable
            placeholder="搜索账号、姓名或设备"
            size="compact"
            value={query}
            onValueChange={setQuery}
          />
        </TableToolbar>
      ) : null}
      {isLoading ? <LoadingState message="正在加载登录记录..." /> : null}
      {message ? <ErrorState message={message} /> : null}
      {!isLoading && !message && records.length === 0 ? (
        <EmptyState title={null} message="暂无登录记录。" />
      ) : null}
      {records.length > 0 ? (
        <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" >
          <table className="trada-data-table account-table login-records-table" aria-label="登录记录">
            <DataTableColumnGroup columns={LOGIN_RECORD_COLUMNS} stickyFirstColumn />
            <thead>
              <tr>
                <th>
                  <TableSortHeader
                    direction={sortKey === 'loggedInAt' ? sortDirection : 'none'}
                    label="登录时间"
                    onSort={(next) => applySort('loggedInAt', next)}
                  />
                </th>
                <th>
                  <TableSortHeader
                    direction={sortKey === 'username' ? sortDirection : 'none'}
                    label="账号"
                    onSort={(next) => applySort('username', next)}
                  />
                </th>
                <th>用户代理</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecords.length === 0 ? (
                <TableEmptyState colSpan={3} message="没有匹配的登录记录。" />
              ) : filteredRecords.map((record) => (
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
        </ScrollArea>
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
        setMessage(requestErrorMessage(error, '无法加载系统连接状态'))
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
                <StatusBadge tone={connection.status === 'ok' ? 'ok' : 'neutral'} indicator="dot">
                  {connectionStatusLabel(connection.status)}
                </StatusBadge>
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
    <Modal className="role-label-dialog" mobilePresentation="sheet" open title="批量编辑显示备注" onClose={onClose}>
      <p className="summary-copy">显示备注不改变 App 开通状态或业务权限。实际角色仍单独显示。</p>
      <div className="role-label-dialog-header-actions">
        {changeCount > 0 ? <span className="summary-copy">{changeCount} 项未保存</span> : null}
        <Button disabled={changeCount === 0 || isSaving} variant="primary" onClick={onSave} loading={isSaving}>
          {'保存显示备注'}
        </Button>
      </div>
      <ScrollArea className="role-label-dialog-body-scroll-area" viewportClassName="role-label-dialog-body" >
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
      </ScrollArea>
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
      <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" >
        <table className="trada-data-table account-table module-role-label-table" aria-label="所有用户显示备注">
          <DataTableColumnGroup columns={MODULE_ROLE_LABEL_COLUMNS} stickyFirstColumn />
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
                          className="passauth-text-input"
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
      </ScrollArea>
      {message ? <p className="module-role-label-message" role="status">{message}</p> : null}
      <ToastMessage value={message} />
    </section>
  )
}
