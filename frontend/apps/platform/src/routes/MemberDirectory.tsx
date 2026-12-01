import { useCallback, useEffect, useMemo, useState } from 'react'
import { Eye, Plus, Settings2 } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, TextAction } from '@trada/ui/controls'
import { displayRemark } from '@trada/ui/displayRemark'
import { Field, FieldFrame, SearchField } from '@trada/ui/form'
import { RowActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import {
  DataTable,
  TableToolbar,
  type DataTableColumn,
  type TableActiveFilter,
  type TableSortDirection,
} from '@trada/ui/table'
import {
  assignAccountRoleTemplate,
  createAccount,
  createPermissionDebugLaunch,
  listAccounts,
  listRoleTemplates,
  requestErrorMessage,
  type AccountType,
  type AccountWithGrants,
  type RoleTemplate,
  type TemporaryPasswordCredential,
} from '../api'
import { ActivityCell, CountedColumnFilter, type CountedFilterOption } from '../components/PassAuthPrimitives'
import { emitPassAuthToast } from '../components/toastEvents'
import {
  platformAccountsCache,
  platformRoleTemplatesCache,
} from '../dataCache'
import { MemberPermissionDrawer, type DrawerTab } from './MemberPermissionDrawer'
import {
  BUSINESS_APPS,
  accountDisplayName,
  classifyAccountActivity,
  enabledModulesCount,
  enabledModulesSummary,
  isModuleEnabledForAccount,
  templateOverrideSummary,
} from './passAuthModel'

interface MemberDirectoryProps {
  currentAccount: AccountWithGrants
  onCurrentAccountChange: (account: AccountWithGrants) => void
  initialAccountId?: string | null
  initialDrawerTab?: DrawerTab
  initialExpandedApp?: ModuleKey | null
  onDrawerAccountChange?: (accountId: string | null) => void
}

export function MemberDirectory({
  currentAccount,
  onCurrentAccountChange,
  initialAccountId = null,
  initialDrawerTab = 'apps',
  initialExpandedApp = null,
  onDrawerAccountChange,
}: MemberDirectoryProps) {
  const initialAccounts = platformAccountsCache.read(currentAccount.id)
  const initialTemplates = platformRoleTemplatesCache.read(currentAccount.id)
  const [accounts, setAccounts] = useState<AccountWithGrants[]>(() => initialAccounts ?? [])
  const [templates, setTemplates] = useState<RoleTemplate[]>(() => initialTemplates ?? [])
  const [loading, setLoading] = useState(() => !initialAccounts)
  const [error, setError] = useState('')

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [roleFilter, setRoleFilter] = useState('all')
  const [managerFilter, setManagerFilter] = useState('all')
  const [appFilter, setAppFilter] = useState('all')
  const [feishuFilter, setFeishuFilter] = useState('all')
  const [activityFilter, setActivityFilter] = useState('all')
  const [sortBy, setSortBy] = useState<'activity' | 'apps'>('activity')
  const [sortDir, setSortDir] = useState<TableSortDirection>('desc')

  const [drawerAccountId, setDrawerAccountId] = useState<string | null>(initialAccountId)
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(initialDrawerTab)
  const [drawerExpandedApp, setDrawerExpandedApp] = useState<ModuleKey | null>(initialExpandedApp)

  // Create account modal
  const [createOpen, setCreateOpen] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [newAccountType, setNewAccountType] = useState<AccountType>('standard')
  const [newRoleTemplateId, setNewRoleTemplateId] = useState<string>('')
  const [creating, setCreating] = useState(false)
  const [createdCredential, setCreatedCredential] = useState<TemporaryPasswordCredential | null>(null)

  const loadData = useCallback(async () => {
    const hasCached = Boolean(platformAccountsCache.read(currentAccount.id))
    if (!hasCached) setError('')
    try {
      const [accountsRes, templatesRes] = await Promise.all([
        listAccounts(),
        listRoleTemplates().catch(() => ({ templates: [] as RoleTemplate[] })),
      ])
      platformAccountsCache.write(accountsRes.accounts, currentAccount.id)
      platformRoleTemplatesCache.write(templatesRes.templates, currentAccount.id)
      setAccounts(accountsRes.accounts)
      setTemplates(templatesRes.templates)
      setError('')
      const me = accountsRes.accounts.find((a) => a.id === currentAccount.id)
      if (me) onCurrentAccountChange({ ...currentAccount, ...me })
    } catch (err) {
      if (!hasCached) {
        setError(requestErrorMessage(err, '无法加载成员目录'))
      }
    } finally {
      setLoading(false)
    }
  }, [currentAccount.id])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useEffect(() => {
    if (initialAccountId) {
      setDrawerAccountId(initialAccountId)
      setDrawerTab(initialDrawerTab)
      setDrawerExpandedApp(initialExpandedApp)
    }
  }, [initialAccountId, initialDrawerTab, initialExpandedApp])

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const templateById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])

  const directReportCount = useMemo(() => {
    const map = new Map<string, number>()
    for (const acc of accounts) {
      if (acc.managerAccountId && acc.status === 'active') {
        map.set(acc.managerAccountId, (map.get(acc.managerAccountId) ?? 0) + 1)
      }
    }
    return map
  }, [accounts])

  const totalReportCount = useMemo(() => {
    const children = new Map<string, string[]>()
    for (const acc of accounts) {
      if (acc.managerAccountId && acc.status === 'active') {
        const list = children.get(acc.managerAccountId) ?? []
        list.push(acc.id)
        children.set(acc.managerAccountId, list)
      }
    }
    const result = new Map<string, number>()
    for (const acc of accounts) {
      const seen = new Set<string>([acc.id])
      const queue = [acc.id]
      let count = 0
      while (queue.length > 0) {
        const cur = queue.shift()!
        for (const childId of children.get(cur) ?? []) {
          if (!seen.has(childId)) {
            seen.add(childId)
            count += 1
            queue.push(childId)
          }
        }
      }
      result.set(acc.id, count)
    }
    return result
  }, [accounts])

  const filterCounts = useMemo(() => {
    const now = new Date()
    let active = 0
    let mustChange = 0
    let disabled = 0
    let online = 0
    let trusted = 0
    let recent30 = 0
    let stale = 0
    let never = 0
    let feishuYes = 0
    let feishuNo = 0
    let admin = 0
    let custom = 0
    let withOverride = 0
    let topLevel = 0
    let hasManager = 0
    let standalone = 0
    const byTemplate = new Map<string, number>()
    const byApp = new Map<string, number>()

    for (const acc of accounts) {
      if (acc.status === 'disabled') disabled += 1
      else if (acc.mustChangePassword) mustChange += 1
      else active += 1

      const act = classifyAccountActivity(acc, now)
      if (act.category === 'online') online += 1
      if (act.category === 'trusted') trusted += 1
      if (act.category === 'online' || act.category === 'trusted' || act.category === 'recent') recent30 += 1
      if (act.category === 'stale') stale += 1
      if (act.category === 'never') never += 1

      if (acc.feishuBound) feishuYes += 1
      else feishuNo += 1

      if (acc.isPlatformAdmin) admin += 1
      else if (acc.roleTemplateId) {
        byTemplate.set(acc.roleTemplateId, (byTemplate.get(acc.roleTemplateId) ?? 0) + 1)
        const tpl = templateById.get(acc.roleTemplateId) ?? null
        if (templateOverrideSummary(acc, tpl).count > 0) withOverride += 1
      } else {
        custom += 1
      }

      const reports = totalReportCount.get(acc.id) ?? 0
      if (acc.managerAccountId) hasManager += 1
      else if (acc.inOrgTree || reports > 0) topLevel += 1
      else standalone += 1

      for (const app of BUSINESS_APPS) {
        if (isModuleEnabledForAccount(acc, app.key)) {
          byApp.set(app.key, (byApp.get(app.key) ?? 0) + 1)
        }
      }
    }

    return {
      total: accounts.length,
      active,
      mustChange,
      disabled,
      online,
      trusted,
      recent30,
      stale,
      never,
      feishuYes,
      feishuNo,
      admin,
      custom,
      withOverride,
      topLevel,
      hasManager,
      standalone,
      byTemplate,
      byApp,
    }
  }, [accounts, templateById, totalReportCount])

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    const now = new Date()
    const list = accounts.filter((acc) => {
      if (q) {
        const tplName = acc.roleTemplateName ?? (acc.roleTemplateId ? templateById.get(acc.roleTemplateId)?.name ?? '' : '')
        const hay = `${accountDisplayName(acc)} ${acc.username} ${acc.platformRoleLabel ?? ''} ${tplName}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (statusFilter === 'active' && (acc.status !== 'active' || acc.mustChangePassword)) return false
      if (statusFilter === 'must_change' && (acc.status !== 'active' || !acc.mustChangePassword)) return false
      if (statusFilter === 'disabled' && acc.status !== 'disabled') return false

      if (roleFilter === 'admin' && !acc.isPlatformAdmin) return false
      if (roleFilter === 'custom' && (acc.isPlatformAdmin || acc.roleTemplateId)) return false
      if (roleFilter === 'override') {
        const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
        if (templateOverrideSummary(acc, tpl).count === 0) return false
      }
      if (roleFilter.startsWith('tpl:') && acc.roleTemplateId !== roleFilter.slice(4)) return false

      if (managerFilter === 'top') {
        const reports = totalReportCount.get(acc.id) ?? 0
        if (acc.managerAccountId || !(acc.inOrgTree || reports > 0)) return false
      }
      if (managerFilter === 'managed' && !acc.managerAccountId) return false
      if (managerFilter === 'standalone') {
        const reports = totalReportCount.get(acc.id) ?? 0
        if (acc.managerAccountId || acc.inOrgTree || reports > 0) return false
      }

      if (appFilter !== 'all' && !isModuleEnabledForAccount(acc, appFilter as ModuleKey)) return false
      if (feishuFilter === 'bound' && !acc.feishuBound) return false
      if (feishuFilter === 'unbound' && acc.feishuBound) return false

      if (activityFilter !== 'all') {
        const act = classifyAccountActivity(acc, now)
        if (activityFilter === 'online' && act.category !== 'online') return false
        if (activityFilter === 'trusted' && act.category !== 'trusted') return false
        if (activityFilter === 'recent30' && !['online', 'trusted', 'recent'].includes(act.category)) return false
        if (activityFilter === 'stale' && act.category !== 'stale') return false
        if (activityFilter === 'never' && act.category !== 'never') return false
      }
      return true
    })

    if (sortDir === 'none') return list
    const mult = sortDir === 'asc' ? 1 : -1
    return [...list].sort((a, b) => {
      if (sortBy === 'apps') {
        return (enabledModulesCount(a) - enabledModulesCount(b)) * mult
      }
      const scoreA = classifyAccountActivity(a, now).sortScore
      const scoreB = classifyAccountActivity(b, now).sortScore
      return (scoreA - scoreB) * mult
    })
  }, [
    accounts,
    search,
    statusFilter,
    roleFilter,
    managerFilter,
    appFilter,
    feishuFilter,
    activityFilter,
    sortBy,
    sortDir,
    templateById,
    totalReportCount,
  ])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const chips: TableActiveFilter[] = []
    if (statusFilter !== 'all') {
      const labels: Record<string, string> = { active: '启用', must_change: '待改密', disabled: '已停用' }
      chips.push({ key: 'status', label: '状态', value: labels[statusFilter], onRemove: () => setStatusFilter('all') })
    }
    if (roleFilter !== 'all') {
      const value =
        roleFilter === 'admin'
          ? '系统管理员'
          : roleFilter === 'custom'
            ? '按人单配'
            : roleFilter === 'override'
              ? '含个人微调'
              : templateById.get(roleFilter.slice(4))?.name ?? roleFilter
      chips.push({ key: 'role', label: '身份与角色', value, onRemove: () => setRoleFilter('all') })
    }
    if (managerFilter !== 'all') {
      const labels: Record<string, string> = { top: '汇报顶层', managed: '有直属上级', standalone: '独立池' }
      chips.push({ key: 'manager', label: '汇报上级', value: labels[managerFilter], onRemove: () => setManagerFilter('all') })
    }
    if (appFilter !== 'all') {
      const app = BUSINESS_APPS.find((a) => a.key === appFilter)
      chips.push({ key: 'app', label: '已开通', value: app?.label ?? appFilter, onRemove: () => setAppFilter('all') })
    }
    if (feishuFilter !== 'all') {
      chips.push({ key: 'feishu', label: '飞书', value: feishuFilter === 'bound' ? '已绑定' : '未绑定', onRemove: () => setFeishuFilter('all') })
    }
    if (activityFilter !== 'all') {
      const labels: Record<string, string> = {
        online: '当前在线',
        trusted: '免密续期活跃',
        recent30: '30 天内活跃',
        stale: '超 30 天未活跃',
        never: '从未登录',
      }
      chips.push({ key: 'activity', label: '最后活跃', value: labels[activityFilter], onRemove: () => setActivityFilter('all') })
    }
    return chips
  }, [statusFilter, roleFilter, managerFilter, appFilter, feishuFilter, activityFilter, templateById])

  const statusOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部状态', count: filterCounts.total },
    { value: 'active', label: '启用', count: filterCounts.active },
    { value: 'must_change', label: '待改密', count: filterCounts.mustChange },
    { value: 'disabled', label: '已停用', count: filterCounts.disabled },
  ]

  const roleOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部身份与角色', count: filterCounts.total },
    { value: 'admin', label: '系统管理员', count: filterCounts.admin },
    ...templates.map((tpl) => ({
      value: `tpl:${tpl.id}`,
      label: tpl.name,
      count: filterCounts.byTemplate.get(tpl.id) ?? 0,
    })),
    { value: 'custom', label: '按人单配', count: filterCounts.custom },
    { value: 'override', label: '含个人微调', count: filterCounts.withOverride },
  ]

  const managerOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部归属', count: filterCounts.total },
    { value: 'top', label: '汇报顶层', count: filterCounts.topLevel },
    { value: 'managed', label: '有直属上级', count: filterCounts.hasManager },
    { value: 'standalone', label: '独立池', count: filterCounts.standalone },
  ]

  const appOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部软件', count: filterCounts.total },
    ...BUSINESS_APPS.map((app) => ({
      value: app.key,
      label: `${app.label} ${app.cn}`,
      count: filterCounts.byApp.get(app.key) ?? 0,
    })),
  ]

  const feishuOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部飞书状态', count: filterCounts.total },
    { value: 'bound', label: '已绑定', count: filterCounts.feishuYes },
    { value: 'unbound', label: '未绑定', count: filterCounts.feishuNo },
  ]

  const activityOptions: CountedFilterOption[] = [
    { value: 'all', label: '全部活跃状态', count: filterCounts.total },
    { value: 'online', label: '当前在线', count: filterCounts.online },
    { value: 'trusted', label: '免密续期活跃', count: filterCounts.trusted },
    { value: 'recent30', label: '30 天内活跃', count: filterCounts.recent30 },
    { value: 'stale', label: '超 30 天未活跃', count: filterCounts.stale },
    { value: 'never', label: '从未登录', count: filterCounts.never },
  ]

  function openDrawer(accountId: string, tab: DrawerTab = 'apps', app: ModuleKey | null = null) {
    setDrawerAccountId(accountId)
    setDrawerTab(tab)
    setDrawerExpandedApp(app)
    onDrawerAccountChange?.(accountId)
  }

  function closeDrawer() {
    setDrawerAccountId(null)
    onDrawerAccountChange?.(null)
  }

  const drawerIndex = drawerAccountId ? filteredAccounts.findIndex((a) => a.id === drawerAccountId) : -1
  const drawerAccount = drawerAccountId ? accountById.get(drawerAccountId) ?? null : null

  async function handleCreateAccount() {
    if (!newUsername.trim()) return
    setCreating(true)
    try {
      const { account, credential } = await createAccount(newUsername.trim(), newDisplayName.trim(), newAccountType)
      if (newAccountType === 'standard' && newRoleTemplateId) {
        await assignAccountRoleTemplate(account.id, newRoleTemplateId, true).catch(() => undefined)
      }
      await loadData()
      setCreateOpen(false)
      setNewUsername('')
      setNewDisplayName('')
      setNewAccountType('standard')
      setNewRoleTemplateId('')
      setCreatedCredential(credential)
      emitPassAuthToast(`已创建账号 ${accountDisplayName(account)}`, 'success')
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '创建账号失败'), 'error')
    } finally {
      setCreating(false)
    }
  }

  async function handleQuickPreview(acc: AccountWithGrants) {
    const firstEnabled = BUSINESS_APPS.find((app) => isModuleEnabledForAccount(acc, app.key))
    if (!firstEnabled) {
      emitPassAuthToast('该账号尚未开通任何可模拟软件', 'error')
      return
    }
    try {
      const { debug } = await createPermissionDebugLaunch(acc.id, firstEnabled.key)
      emitPassAuthToast(`已开启 ${accountDisplayName(acc)} 的 15 分钟只读模拟`, 'success')
      window.open(debug.launchUrl, '_blank', 'noopener,noreferrer')
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '启动只读模拟失败'), 'error')
    }
  }

  function resetAllFilters() {
    setSearch('')
    setStatusFilter('all')
    setRoleFilter('all')
    setManagerFilter('all')
    setAppFilter('all')
    setFeishuFilter('all')
    setActivityFilter('all')
  }

  return (
    <Page className="pa-page" title="成员目录">
      <TableToolbar
        activeFilters={activeFilters}
        actions={
          <Button icon={<Plus aria-hidden="true" size={15} />} variant="primary" onClick={() => setCreateOpen(true)}>
            新增账号
          </Button>
        }
        summary={`共 ${filteredAccounts.length} 人`}
        onReset={activeFilters.length > 0 || search.trim() ? resetAllFilters : undefined}
      >
        <SearchField
          ariaLabel="搜索成员"
          className="pa-search-input"
          clearable
          placeholder="搜索姓名、用户名、岗位或备注"
          size="compact"
          value={search}
          onValueChange={setSearch}
        />
      </TableToolbar>

      {loading ? (
        <LoadingState message="正在加载成员目录..." />
      ) : error ? (
        <ErrorState
          message={error}
          action={<Button onClick={() => void loadData()}>重试</Button>}
        />
      ) : (
        <div className="pa-table-surface">
          <DataTable
            ariaLabel="成员目录"
            columns={[
              {
                key: 'member',
                title: '成员',
                width: 'identity',
                getCellProps: (acc) => {
                  const name = accountDisplayName(acc)
                  const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                  const tplName = acc.roleTemplateName ?? tpl?.name ?? null
                  const remark = displayRemark(acc.platformRoleLabel, [
                    name,
                    acc.username,
                    tplName ?? '',
                    acc.isPlatformAdmin ? '系统管理员' : '普通用户',
                    acc.isPlatformAdmin ? '平台管理员' : '普通账号',
                  ])
                  return {
                    className: 'pa-cell-member',
                    title: [name, `@${acc.username}`, remark].filter(Boolean).join(' '),
                  }
                },
                render: (acc) => {
                  const name = accountDisplayName(acc)
                  const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                  const tplName = acc.roleTemplateName ?? tpl?.name ?? null
                  const remark = displayRemark(acc.platformRoleLabel, [
                    name,
                    acc.username,
                    tplName ?? '',
                    acc.isPlatformAdmin ? '系统管理员' : '普通用户',
                    acc.isPlatformAdmin ? '平台管理员' : '普通账号',
                  ])
                  return (
                    <div className="pa-member-inline">
                      <strong className="pa-member-inline__name">{name}</strong>
                      <span className="pa-member-inline__user">@{acc.username}</span>
                      {remark ? <span className="pa-member-inline__remark">{remark}</span> : null}
                    </div>
                  )
                },
              },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                titleContent: (
                  <span className="pa-th-inner">
                    <span>状态</span>
                    <CountedColumnFilter label="状态" options={statusOptions} value={statusFilter} onChange={setStatusFilter} />
                  </span>
                ),
                render: (acc) => (
                  <StatusBadge
                    tone={acc.status === 'disabled' ? 'neutral' : acc.mustChangePassword ? 'warning' : 'ok'}
                  >
                    {acc.status === 'disabled' ? '已停用' : acc.mustChangePassword ? '待改密' : '启用'}
                  </StatusBadge>
                ),
              },
              {
                key: 'role',
                title: '身份与角色',
                width: 'content',
                titleContent: (
                  <span className="pa-th-inner">
                    <span>身份与角色</span>
                    <CountedColumnFilter label="身份与角色" options={roleOptions} value={roleFilter} onChange={setRoleFilter} />
                  </span>
                ),
                getCellProps: () => ({ className: 'pa-cell-role' }),
                render: (acc) => {
                  const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                  const tplName = acc.roleTemplateName ?? tpl?.name ?? null
                  const overrides = templateOverrideSummary(acc, tpl)
                  return acc.isPlatformAdmin ? (
                    <span className="pa-role-text pa-role-text--admin">系统管理员</span>
                  ) : tplName ? (
                    <span className="pa-role-text">
                      <span>{tplName}</span>
                      {overrides.count > 0 ? (
                        <span className="pa-override-tag" title={overrides.items.join('、')}>
                          +{overrides.count} 微调
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="pa-muted-text">普通用户 · 按人单配</span>
                  )
                },
              },
              {
                key: 'manager',
                title: '汇报上级',
                width: 'content',
                titleContent: (
                  <span className="pa-th-inner">
                    <span>汇报上级</span>
                    <CountedColumnFilter label="汇报上级" options={managerOptions} value={managerFilter} onChange={setManagerFilter} />
                  </span>
                ),
                getCellProps: () => ({ className: 'pa-cell-manager' }),
                render: (acc) => {
                  const manager = acc.managerAccountId ? accountById.get(acc.managerAccountId) : null
                  const directCount = directReportCount.get(acc.id) ?? 0
                  const totalCount = totalReportCount.get(acc.id) ?? 0
                  return manager ? (
                    <span>
                      {accountDisplayName(manager)}
                      {directCount > 0 ? <span className="pa-sub-count">（管{directCount}人）</span> : null}
                    </span>
                  ) : acc.inOrgTree || totalCount > 0 ? (
                    <span>
                      汇报顶层
                      {totalCount > 0 ? <span className="pa-sub-count">（{totalCount}人）</span> : null}
                    </span>
                  ) : (
                    <span className="pa-muted-text">独立池</span>
                  )
                },
              },
              {
                key: 'apps',
                title: '开通软件',
                width: 'quantity',
                sortField: 'apps',
                headerMenu: <CountedColumnFilter label="开通软件" options={appOptions} value={appFilter} onChange={setAppFilter} />,
                getCellProps: (acc) => ({ className: 'pa-cell-apps', title: enabledModulesSummary(acc) }),
                render: (acc) => {
                  const enabled = enabledModulesCount(acc)
                  return (
                    <>
                      <strong className="pa-num">{enabled}</strong>
                      <span className="pa-num-muted"> / {BUSINESS_APPS.length}</span>
                    </>
                  )
                },
              },
              {
                key: 'feishu',
                title: '飞书',
                width: 'status',
                titleContent: (
                  <span className="pa-th-inner">
                    <span>飞书</span>
                    <CountedColumnFilter label="飞书" options={feishuOptions} value={feishuFilter} onChange={setFeishuFilter} />
                  </span>
                ),
                getCellProps: () => ({ className: 'pa-cell-feishu' }),
                render: (acc) => (
                  <span className={acc.feishuBound ? 'pa-feishu-bound' : 'pa-muted-text'}>
                    {acc.feishuBound ? '已绑定' : '未绑定'}
                  </span>
                ),
              },
              {
                key: 'activity',
                title: '最后活跃',
                width: 'date',
                sortField: 'activity',
                headerMenu: <CountedColumnFilter label="最后活跃" options={activityOptions} value={activityFilter} onChange={setActivityFilter} />,
                render: (acc) => <ActivityCell account={acc} />,
              },
              {
                key: 'actions',
                title: '操作',
                width: 'actions',
                getCellProps: () => ({ className: 'pa-cell-actions' }),
                render: (acc) => {
                  const enabled = enabledModulesCount(acc)
                  return (
                    <RowActions className="pa-row-actions" revealOnHover>
                      <TextAction
                        aria-label={`配置角色与权限 ${acc.username}`}
                        icon={<Settings2 aria-hidden="true" size={13} />}
                        onClick={() => openDrawer(acc.id)}
                      >
                        权限
                      </TextAction>
                      {acc.status === 'active' && acc.id !== currentAccount.id && enabled > 0 ? (
                        <TextAction
                          aria-label={`只读模拟 ${acc.username}`}
                          icon={<Eye aria-hidden="true" size={13} />}
                          muted
                          onClick={() => void handleQuickPreview(acc)}
                        >
                          模拟
                        </TextAction>
                      ) : null}
                    </RowActions>
                  )
                },
              },
            ] satisfies DataTableColumn<AccountWithGrants>[]}
            emptyMessage="没有符合筛选条件的成员。"
            rowClassName={(acc) => `pa-directory-row${drawerAccountId === acc.id ? ' is-selected' : ''}`}
            rowKey={(acc) => acc.id}
            rows={filteredAccounts}
            sort={sortDir !== 'none' ? { field: sortBy, direction: sortDir } : null}
            stickyFirstColumn
            tableClassName="pa-directory-table"
            viewportClassName="pa-table-scroll"
            onRowClick={(acc) => openDrawer(acc.id)}
            onSort={(field) => {
              const next: TableSortDirection = sortBy === field ? (sortDir === 'none' ? 'asc' : sortDir === 'asc' ? 'desc' : 'none') : 'asc'
              setSortBy(field as 'apps' | 'activity')
              setSortDir(next)
            }}
          />
        </div>
      )}

      <MemberPermissionDrawer
        account={drawerAccount}
        allAccounts={accounts}
        currentAccount={currentAccount}
        hasNext={drawerIndex >= 0 && drawerIndex < filteredAccounts.length - 1}
        hasPrev={drawerIndex > 0}
        initialExpandedApp={drawerExpandedApp}
        initialTab={drawerTab}
        open={Boolean(drawerAccount)}
        templates={templates}
        onAccountUpdated={(updated) => {
          setAccounts((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)))
        }}
        onClose={closeDrawer}
        onNext={() => {
          if (drawerIndex >= 0 && drawerIndex < filteredAccounts.length - 1) {
            openDrawer(filteredAccounts[drawerIndex + 1].id, drawerTab)
          }
        }}
        onPrev={() => {
          if (drawerIndex > 0) {
            openDrawer(filteredAccounts[drawerIndex - 1].id, drawerTab)
          }
        }}
        onReloadAccounts={loadData}
      />

      <Modal open={createOpen} title="新增账号" onClose={() => setCreateOpen(false)}>
        <div className="stack">
          <Field
            label="用户名（登录账号）"
            placeholder="如：zhangsan"
            value={newUsername}
            onChange={setNewUsername}
          />
          <Field
            label="显示姓名"
            placeholder="如：张三"
            value={newDisplayName}
            onChange={setNewDisplayName}
          />
          <FieldFrame label="系统身份">
            <ChoiceSelectControl
              label="系统身份"
              options={[
                { value: 'standard', label: '普通用户' },
                { value: 'platform_admin', label: '系统管理员' },
              ]}
              selectedValues={[newAccountType]}
              showEmptyOption={false}
              sortOptions={false}
              onSelectedValuesChange={(values) => {
                if (values[0]) setNewAccountType(values[0] as AccountType)
              }}
            />
          </FieldFrame>
          {newAccountType === 'standard' && templates.length > 0 ? (
            <FieldFrame label="初始人员角色（可选）">
              <ChoiceSelectControl
                allLabel="暂不绑定（按人单配）"
                label="人员角色"
                options={templates.map((t) => ({ value: t.id, label: `${t.name}（${t.moduleKeys.length} 款）` }))}
                selectedValues={newRoleTemplateId ? [newRoleTemplateId] : []}
                onSelectedValuesChange={(values) => setNewRoleTemplateId(values[0] ?? '')}
              />
            </FieldFrame>
          ) : null}
          <ModalActions>
            <Button onClick={() => setCreateOpen(false)}>取消</Button>
            <Button
              disabled={newUsername.trim().length < 2}
              loading={creating}
              variant="primary"
              onClick={() => void handleCreateAccount()}
            >
              创建并生成临时密码
            </Button>
          </ModalActions>
        </div>
      </Modal>

      <Modal open={Boolean(createdCredential)} title="新账号已创建" onClose={() => setCreatedCredential(null)}>
        {createdCredential ? (
          <div className="stack">
            <p className="pa-muted-note">请将以下初始凭证交给成员，首次登录后系统会要求修改密码。</p>
            <div className="pa-credential-box">
              <div><span>用户名</span><strong>{createdCredential.username}</strong></div>
              <div><span>初始临时密码</span><code>{createdCredential.password}</code></div>
            </div>
            <ModalActions>
              <CopyButton value={`用户名：${createdCredential.username}\n初始密码：${createdCredential.password}`} />
              <Button variant="primary" onClick={() => setCreatedCredential(null)}>完成</Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>
    </Page>
  )
}
