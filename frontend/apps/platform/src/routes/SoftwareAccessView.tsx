import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, LayoutGrid, Plus, Settings2 } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { RowActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import {
  batchGrantSoftwareAccess,
  getSoftwareMembers,
  listAccounts,
  listRoleTemplates,
  requestErrorMessage,
  setAccountModulePermissions,
  setCapabilities,
  setFormDeskCustomerPermissions,
  setModuleGrant,
  setPactaCustomerGroups,
  setStokaCustomerScope,
  type AccountWithGrants,
  type AppPagePermissionState,
  type CapabilityApp,
  type FormDeskBusinessPermissions,
  type PactaBusinessPermissions,
  type RicherBusinessPermissions,
  type RoleTemplate,
  type SealBusinessPermissions,
  type SoftwareAccessMember,
  type SoftwareMembersResponse,
  type StokaBusinessPermissions,
} from '../api'
import { GranularPermissionChecklist } from '../components/GranularPermissionChecklist'
import { ActivityCell } from '../components/PassAuthPrimitives'
import { useAutoRefresh } from '../components/useAutoRefresh'
import {
  getPlatformSoftwareMembersCache,
  platformAccountsCache,
  platformRoleTemplatesCache,
} from '../dataCache'
import { emitPassAuthToast } from '../components/toastEvents'
import {
  BUSINESS_APP_BY_KEY,
  BUSINESS_APPS,
  accountDisplayName,
  compareAccountActivity,
  enabledModulesCount,
  formatModuleGrantToast,
  isCapabilityModule,
  isModuleEnabledForAccount,
  templateOverrideSummary,
} from './passAuthModel'

export type SoftwareAccessTab = 'matrix' | ModuleKey

interface ScopePickerPopoverProps {
  label: string
  summary: string
  options: Array<{ id: string; label: string }>
  selectedIds: string[]
  disabled?: boolean
  onSave: (nextIds: string[]) => Promise<void>
}

function ScopePickerPopover({
  label,
  summary,
  options,
  selectedIds,
  disabled = false,
  onSave,
}: ScopePickerPopoverProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)

  async function toggleOption(id: string, checked: boolean) {
    const next = checked
      ? [...new Set([...selectedIds, id])]
      : selectedIds.filter((item) => item !== id)
    setSaving(true)
    try {
      await onSave(next)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="pa-inline-scope-trigger"
        disabled={disabled}
        type="button"
        onClick={() => setOpen((cur) => !cur)}
      >
        <span className="pa-inline-scope-trigger__text">{summary}</span>
        <ChevronDown aria-hidden="true" size={13} />
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        className="pa-scope-popover"
        label={label}
        mobileSheet
        open={open}
        placement="bottom-start"
        onClose={() => setOpen(false)}
      >
        <div className="pa-scope-popover__head">
          <span>{label}</span>
          {selectedIds.length > 0 ? (
            <TextAction
              disabled={saving}
              onClick={async () => {
                setSaving(true)
                try {
                  await onSave([])
                } finally {
                  setSaving(false)
                }
              }}
            >
              清空
            </TextAction>
          ) : null}
        </div>
        <div className="pa-scope-popover__list">
          {options.length === 0 ? (
            <span className="pa-muted-text">暂无可选项</span>
          ) : (
            options.map((opt) => (
              <Checkbox
                key={opt.id}
                checked={selectedIds.includes(opt.id)}
                disabled={saving}
                size="compact"
                onCheckedChange={(next) => void toggleOption(opt.id, next)}
              >
                <span>{opt.label}</span>
              </Checkbox>
            ))
          )}
        </div>
      </FloatingPopover>
    </>
  )
}

interface PermissionPickerPopoverProps {
  label: string
  state: AppPagePermissionState
  disabled?: boolean
  onSave: (nextKeys: string[]) => Promise<void>
}

function PermissionPickerPopover({
  label,
  state,
  disabled = false,
  onSave,
}: PermissionPickerPopoverProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)

  const total = state.catalog.length
  const effectiveCount = state.catalog.filter((item) => state.effectivePermissionKeys.includes(item.key)).length
  const summary = total > 0 && effectiveCount >= total ? `全功能（${effectiveCount} 项）` : `已选 ${effectiveCount}/${total} 项`

  return (
    <>
      <button
        ref={triggerRef}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="pa-inline-scope-trigger"
        disabled={disabled || state.locked}
        type="button"
        onClick={() => setOpen((cur) => !cur)}
      >
        <span className="pa-inline-scope-trigger__text">{summary}</span>
        <ChevronDown aria-hidden="true" size={13} />
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        className="pa-perm-popover"
        label={label}
        mobileSheet
        open={open}
        placement="bottom-start"
        onClose={() => setOpen(false)}
      >
        <div className="pa-perm-popover__scroll">
          <GranularPermissionChecklist
            catalog={state.catalog}
            compact
            disabled={saving || disabled || state.locked}
            headerLabel={label}
            selectedKeys={state.effectivePermissionKeys}
            onChange={async (nextKeys) => {
              setSaving(true)
              try {
                await onSave(nextKeys)
              } finally {
                setSaving(false)
              }
            }}
          />
        </div>
      </FloatingPopover>
    </>
  )
}

interface SoftwareAccessViewProps {
  initialApp?: SoftwareAccessTab
  onTabChange?: (nextTab: SoftwareAccessTab) => void
  onOpenMemberDrawer: (accountId: string, moduleKey?: ModuleKey) => void
}

export function SoftwareAccessView({
  initialApp = 'matrix',
  onTabChange,
  onOpenMemberDrawer,
}: SoftwareAccessViewProps) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const [activeTab, setActiveTab] = useState<SoftwareAccessTab>(initialApp)
  const initialAccounts = platformAccountsCache.read()
  const initialTemplates = platformRoleTemplatesCache.read()
  const initialMembers = initialApp !== 'matrix' ? getPlatformSoftwareMembersCache(initialApp).read() : null

  const [allAccounts, setAllAccounts] = useState<AccountWithGrants[]>(() => initialAccounts ?? [])
  const [templates, setTemplates] = useState<RoleTemplate[]>(() => initialTemplates ?? [])
  const [accountsLoading, setAccountsLoading] = useState(() => !initialAccounts)
  const [accountsError, setAccountsError] = useState('')

  // Single-app tab state
  const [data, setData] = useState<SoftwareMembersResponse | null>(() => initialMembers)
  const [loading, setLoading] = useState(() => initialApp !== 'matrix' && !initialMembers)
  const [error, setError] = useState('')
  const [search] = useState('')
  const [showUnauthorized, setShowUnauthorized] = useState(false)

  // Matrix tab filters
  const [matrixSearch] = useState('')
  const [matrixRoleFilter, setMatrixRoleFilter] = useState<string>('')
  const [showDisabled, setShowDisabled] = useState(false)

  const [savingCell, setSavingCell] = useState<string | null>(null)

  // Batch grant modal
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([])
  const [batchSaving, setBatchSaving] = useState(false)

  useEffect(() => {
    setActiveTab(initialApp)
  }, [initialApp])

  const handleSelectTab = useCallback(
    (nextTab: SoftwareAccessTab) => {
      setActiveTab(nextTab)
      onTabChange?.(nextTab)
    },
    [onTabChange],
  )

  const loadAccountsAndTemplates = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    const hasCachedAccounts = Boolean(platformAccountsCache.read())
    if (!silent && !hasCachedAccounts) {
      setAccountsLoading(true)
      setAccountsError('')
    }
    try {
      const [accRes, tplRes] = await Promise.all([
        listAccounts(),
        listRoleTemplates().catch(() => ({ templates: [] as RoleTemplate[] })),
      ])
      platformAccountsCache.write(accRes.accounts)
      platformRoleTemplatesCache.write(tplRes.templates)
      setAllAccounts(accRes.accounts)
      setTemplates(tplRes.templates)
      if (!silent) setAccountsError('')
    } catch (err) {
      if (!silent && !hasCachedAccounts) {
        setAccountsError(requestErrorMessage(err, '无法加载账号与软件授权数据'))
      }
    } finally {
      if (!silent) setAccountsLoading(false)
    }
  }, [])

  const loadMembers = useCallback(async (moduleKey: ModuleKey, options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    const cache = getPlatformSoftwareMembersCache(moduleKey)
    const cached = cache.read()
    if (!silent) {
      if (cached) {
        setData(cached)
        setLoading(false)
      } else {
        setLoading(true)
        setError('')
      }
    }
    try {
      const res = await getSoftwareMembers(moduleKey, false)
      cache.write(res)
      setData(res)
      if (!silent) setError('')
    } catch (err) {
      if (!silent && !cached) {
        setError(requestErrorMessage(err, '无法加载该软件授权成员'))
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAccountsAndTemplates()
  }, [loadAccountsAndTemplates])

  useEffect(() => {
    if (activeTab !== 'matrix') {
      void loadMembers(activeTab)
    }
  }, [activeTab, loadMembers])

  useAutoRefresh({
    enabled: !batchOpen && savingCell === null,
    onRefresh: async () => {
      await Promise.all([
        loadAccountsAndTemplates({ silent: true }),
        ...(activeTab !== 'matrix' ? [loadMembers(activeTab, { silent: true })] : []),
      ])
    },
  })

  const templateById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])

  const activeCountsByApp = useMemo(() => {
    const activeUsers = allAccounts.filter((a) => a.status === 'active')
    const map = new Map<ModuleKey, number>()
    for (const app of BUSINESS_APPS) {
      map.set(app.key, activeUsers.filter((u) => isModuleEnabledForAccount(u, app.key)).length)
    }
    return { map, totalActive: activeUsers.length }
  }, [allAccounts])

  const disabledAccountsCount = useMemo(
    () => allAccounts.filter((a) => a.status === 'disabled').length,
    [allAccounts],
  )

  const matrixRoleOptions = useMemo(() => {
    const opts = [
      ...templates.map((tpl) => ({ value: `tpl:${tpl.id}`, label: tpl.name })),
      { value: 'unbound', label: '按人单配（未绑角色）' },
      { value: 'admin', label: '系统管理员' },
    ]
    return opts
  }, [templates])

  const filteredMatrixAccounts = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase()
    const visible = allAccounts.filter((acc) => {
      if (!showDisabled && acc.status === 'disabled') return false
      if (matrixRoleFilter === 'admin' && !acc.isPlatformAdmin) return false
      if (matrixRoleFilter === 'unbound' && (acc.isPlatformAdmin || Boolean(acc.roleTemplateId))) return false
      if (matrixRoleFilter.startsWith('tpl:')) {
        const targetId = matrixRoleFilter.slice(4)
        if (acc.isPlatformAdmin || acc.roleTemplateId !== targetId) return false
      }
      if (!q) return true
      const tplName = acc.roleTemplateId ? (templateById.get(acc.roleTemplateId)?.name ?? acc.roleTemplateName ?? '') : ''
      const hay = `${accountDisplayName(acc)} ${acc.username} ${tplName}`.toLowerCase()
      return hay.includes(q)
    })
    return [...visible].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1
      if (a.isPlatformAdmin !== b.isPlatformAdmin) return a.isPlatformAdmin ? -1 : 1
      return accountDisplayName(a).localeCompare(accountDisplayName(b), 'zh-CN')
    })
  }, [allAccounts, showDisabled, matrixRoleFilter, matrixSearch, templateById])

  const matrixGrantedCellCount = useMemo(
    () => filteredMatrixAccounts.reduce((sum, acc) => sum + enabledModulesCount(acc), 0),
    [filteredMatrixAccounts],
  )

  async function handleMatrixToggleGrant(account: AccountWithGrants, moduleKey: ModuleKey, nextEnabled: boolean) {
    if (account.isPlatformAdmin || account.status === 'disabled') return
    const app = BUSINESS_APP_BY_KEY[moduleKey]
    const memberName = accountDisplayName(account)

    let confirmation: string | undefined
    if (!nextEnabled) {
      const ok = await confirm({
        title: `关闭 ${app.label} 访问权限`,
        message: `关闭后，${memberName}（@${account.username}）将无法再进入 ${app.label} ${app.cn}。`,
        confirmLabel: '确认关闭',
        confirmVariant: 'danger',
      })
      if (!ok) return
      confirmation = account.username
    }

    const cellKey = `matrix:${account.id}:${moduleKey}`
    setSavingCell(cellKey)
    try {
      const { grant, permissionSync } = await setModuleGrant(account.id, moduleKey, nextEnabled, confirmation)
      setAllAccounts((prev) => {
        const next = prev.map((item) => {
          if (item.id !== account.id) return item
          const nextGrants = item.grants.some((g) => g.moduleKey === moduleKey)
            ? item.grants.map((g) => (g.moduleKey === moduleKey ? grant : g))
            : [...item.grants, grant]
          return { ...item, grants: nextGrants }
        })
        platformAccountsCache.write(next)
        return next
      })
      getPlatformSoftwareMembersCache(moduleKey).clear()
      if (nextEnabled) {
        const toast = formatModuleGrantToast(memberName, `${app.label} ${app.cn}`, permissionSync)
        emitPassAuthToast(toast.message, toast.tone)
      } else {
        emitPassAuthToast(`已关闭 ${memberName} 的 ${app.label} 权限`, 'success')
      }
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, nextEnabled ? '开通软件失败' : '关闭软件失败'), 'error')
    } finally {
      setSavingCell(null)
    }
  }

  // Single-app derived state
  const activeApp: ModuleKey | null = activeTab === 'matrix' ? null : activeTab
  const activeDescriptor = activeApp ? BUSINESS_APP_BY_KEY[activeApp] : null

  const unauthorizedActiveAccounts = useMemo(() => {
    if (!activeApp) return []
    const authorizedIds = new Set((data?.members ?? []).map((m) => m.account.id))
    return allAccounts.filter((acc) => acc.status === 'active' && !authorizedIds.has(acc.id))
  }, [activeApp, allAccounts, data])

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.members ?? []).filter((member) => {
      if (!q) return true
      const hay = `${accountDisplayName(member.account)} ${member.account.username} ${member.account.roleTemplateName ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [data, search])

  const filteredUnauthorized = useMemo(() => {
    if (!showUnauthorized) return []
    const q = search.trim().toLowerCase()
    return unauthorizedActiveAccounts.filter((acc) => {
      if (!q) return true
      return `${accountDisplayName(acc)} ${acc.username}`.toLowerCase().includes(q)
    })
  }, [showUnauthorized, unauthorizedActiveAccounts, search])

  async function handleQuickGrantOne(acc: AccountWithGrants) {
    if (!activeApp || !activeDescriptor) return
    setSavingCell(`grant:${acc.id}`)
    try {
      const { permissionSync } = await setModuleGrant(acc.id, activeApp, true)
      const toast = formatModuleGrantToast(accountDisplayName(acc), activeDescriptor.label, permissionSync)
      emitPassAuthToast(toast.message, toast.tone)
      await Promise.all([loadMembers(activeApp), loadAccountsAndTemplates()])
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '开通失败'), 'error')
    } finally {
      setSavingCell(null)
    }
  }

  async function handleBatchGrant() {
    if (!activeApp || batchSelectedIds.length === 0) return
    setBatchSaving(true)
    try {
      const res = await batchGrantSoftwareAccess(activeApp, batchSelectedIds)
      emitPassAuthToast(
        `已批量开通 ${res.grantedAccountIds.length} 人（已按各成员所属角色权限同步）${res.warnings.length ? `，${res.warnings.length} 条提醒` : ''}`,
        res.warnings.length ? 'info' : 'success',
      )
      setBatchOpen(false)
      setBatchSelectedIds([])
      await Promise.all([loadMembers(activeApp), loadAccountsAndTemplates()])
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '批量开通失败'), 'error')
    } finally {
      setBatchSaving(false)
    }
  }

  function renderGranularPermCell(member: SoftwareAccessMember) {
    if (!activeApp || !activeDescriptor) return null
    if (member.account.isPlatformAdmin) {
      return (
        <span className="pa-role-text pa-role-text--admin">系统管理员 · 全部权限</span>
      )
    }
    const perm = member.businessPermission
    if (!perm) return <span className="pa-muted-text">—</span>
    if (!perm.ok) return <span className="pa-error-inline">{perm.error.message}</span>

    const pp = (
      perm.data as
        | FormDeskBusinessPermissions
        | StokaBusinessPermissions
        | SealBusinessPermissions
        | RicherBusinessPermissions
        | PactaBusinessPermissions
    ).pagePermissions
    if (!pp || !pp.catalog.length) return <span className="pa-muted-text">默认权限</span>

    return (
      <PermissionPickerPopover
        disabled={savingCell === `perm:${member.account.id}`}
        label={`${activeDescriptor.label} 细分权限`}
        state={pp}
        onSave={async (nextKeys) => {
          setSavingCell(`perm:${member.account.id}`)
          try {
            await setAccountModulePermissions(member.account.id, activeApp, nextKeys)
            emitPassAuthToast('细分权限已保存', 'success')
            await loadMembers(activeApp)
          } catch (err) {
            emitPassAuthToast(requestErrorMessage(err, '保存细分权限失败'), 'error')
          } finally {
            setSavingCell(null)
          }
        }}
      />
    )
  }

  function renderScopeCell(member: SoftwareAccessMember) {
    if (!activeApp) return null
    if (member.account.isPlatformAdmin) {
      return <span className="pa-muted-text">全局范围</span>
    }
    const perm = member.businessPermission
    if (!perm || !perm.ok) return <span className="pa-muted-text">—</span>

    if (activeApp === 'pacta') {
      const pData = perm.data as PactaBusinessPermissions
      const hasAllGroups = pData.pagePermissions?.effectivePermissionKeys.includes('pacta.customer_scope.all') ?? false
      if (hasAllGroups) {
        return <span className="pa-muted-text">全部客户集团</span>
      }
      const selectedIds = pData.customerScope?.customerGroupIds ?? pData.profile?.customerGroupIds ?? []
      const groups = pData.customerGroups ?? data?.customerGroups ?? []
      const selectedNames = groups.filter((g) => selectedIds.includes(g.id)).map((g) => g.name)
      const summary =
        selectedNames.length === 0
          ? '全部客户集团'
          : selectedNames.length <= 2
            ? selectedNames.join('、')
            : `${selectedNames.slice(0, 2).join('、')} 等 ${selectedNames.length} 家`
      return (
        <ScopePickerPopover
          label="授权客户集团（不选表示全部集团）"
          options={groups.map((g) => ({ id: g.id, label: g.name }))}
          selectedIds={selectedIds}
          summary={summary}
          onSave={async (nextIds) => {
            await setPactaCustomerGroups(member.account.id, nextIds)
            emitPassAuthToast('客户集团范围已保存', 'success')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'formdesk') {
      const fData = perm.data as FormDeskBusinessPermissions
      const hasAllCustomers = fData.pagePermissions?.effectivePermissionKeys.includes('formdesk.customers.scopeAll') ?? false
      if (hasAllCustomers) {
        return <span className="pa-muted-text">全部客户</span>
      }
      const selectedIds = fData.profile?.customerIds ?? []
      const customers = fData.customers ?? []
      const selectedNames = customers.filter((c) => selectedIds.includes(c.id)).map((c) => c.shortName || c.name)
      const summary =
        selectedNames.length === 0
          ? '全部客户'
          : selectedNames.length <= 2
            ? selectedNames.join('、')
            : `${selectedNames.slice(0, 2).join('、')} 等 ${selectedNames.length} 家`
      return (
        <ScopePickerPopover
          label="授权客户（不选表示全部客户）"
          options={customers.map((c) => ({ id: c.id, label: c.shortName || c.name }))}
          selectedIds={selectedIds}
          summary={summary}
          onSave={async (nextIds) => {
            await setFormDeskCustomerPermissions(member.account.id, nextIds)
            emitPassAuthToast('FormDesk 客户范围已保存', 'success')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'stoka') {
      const sData = perm.data as StokaBusinessPermissions
      const hasAllCustomers = sData.pagePermissions?.effectivePermissionKeys.includes('scope.customers.all') ?? false
      if (hasAllCustomers) {
        return <span className="pa-muted-text">全部客户</span>
      }
      const selectedIds = sData.customerScope?.customerIds ?? []
      const customers = sData.customers ?? []
      const selectedNames = customers.filter((c) => selectedIds.includes(c.id)).map((c) => c.name)
      const summary =
        selectedNames.length === 0
          ? '全部客户'
          : selectedNames.length <= 2
            ? selectedNames.join('、')
            : `${selectedNames.slice(0, 2).join('、')} 等 ${selectedNames.length} 家`
      return (
        <ScopePickerPopover
          label="Stoka 可见客户（不选表示全部客户）"
          options={customers.map((c) => ({ id: c.id, label: c.name }))}
          selectedIds={selectedIds}
          summary={summary}
          onSave={async (nextIds) => {
            await setStokaCustomerScope(member.account.id, nextIds)
            emitPassAuthToast('Stoka 客户范围已保存', 'success')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'richer') {
      const rData = perm.data as RicherBusinessPermissions
      const hasGlobal = rData.pagePermissions?.effectivePermissionKeys.includes('data.scope.global') ?? false
      if (hasGlobal) return <span className="pa-muted-text">全局经营数据</span>
      const subCount = member.subordinateAccountIds?.length ?? 0
      return <span>{subCount > 0 ? `本人及 ${subCount} 名下属` : '仅本人'}</span>
    }

    if (activeApp === 'seal') {
      const sData = perm.data as SealBusinessPermissions
      const hasGlobal = sData.pagePermissions?.effectivePermissionKeys.includes('case.read_all') ?? false
      return <span className="pa-muted-text">{hasGlobal ? '全局用印记录' : '经办及授权记录'}</span>
    }

    return <span className="pa-muted-text">—</span>
  }

  function renderCapabilityCell(member: SoftwareAccessMember) {
    if (!activeApp) return null
    const capRes = member.capabilities
    if (!capRes) return <span className="pa-muted-text">—</span>
    if (!capRes.ok) return <span className="pa-error-inline">{capRes.error.message}</span>
    const state = capRes.data
    const locked = state.locked || member.account.isPlatformAdmin
    return (
      <div className="pa-cap-inline-row">
        {state.catalog.map((item) => {
          const checked = state.effectivePermissionKeys.includes(item.key)
          const disabled = locked || Boolean(item.adminOnly && !member.account.isPlatformAdmin) || savingCell === `cap:${member.account.id}`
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
                setSavingCell(`cap:${member.account.id}`)
                try {
                  await setCapabilities(member.account.id, activeApp as CapabilityApp, nextDenied, state.version)
                  emitPassAuthToast('功能开关已保存', 'success')
                  await loadMembers(activeApp)
                } catch (err) {
                  emitPassAuthToast(requestErrorMessage(err, '保存失败'), 'error')
                } finally {
                  setSavingCell(null)
                }
              }}
            >
              <span>{item.label}</span>
            </Checkbox>
          )
        })}
      </div>
    )
  }

  const isCapApp = activeApp ? isCapabilityModule(activeApp) : false

  return (
    <WorkspaceTabsPage
      title="软件授权"
      label="选择软件授权视图"
      value={activeTab}
      onChange={handleSelectTab}
      options={[
        {
          value: 'matrix' as SoftwareAccessTab,
          label: '授权矩阵',
          icon: <LayoutGrid aria-hidden="true" size={13} />,
          pinned: true,
        },
        ...BUSINESS_APPS.map((app) => {
          const count = activeCountsByApp.map.get(app.key) ?? 0
          return {
            value: app.key as SoftwareAccessTab,
            label: `${app.label} · ${app.cn} (${count})`,
          }
        }),
      ]}
    >
      {activeTab === 'matrix' ? (
        <>
          <TableToolbar
            actions={
              <div className="pa-toolbar-right">
                <HelpTip
                  content="勾选开通某款软件时，系统会自动套用该成员所属人员角色的对应软件权限；若该角色未配置此软件或成员未绑定角色，则仅初始化最小基础权限，不会默认全功能全开通。点击表头软件名可进入单款软件页签微调细分权限与数据范围。"
                  label="开通规则"
                  triggerText="开通规则"
                />
              </div>
            }
            summary={`共 ${filteredMatrixAccounts.length} 人 · 已开通 ${matrixGrantedCellCount} 项次`}
            onReset={
              matrixRoleFilter || showDisabled
                ? () => {
                    setMatrixRoleFilter('')
                    setShowDisabled(false)
                  }
                : undefined
            }
          >
            <ChoiceSelectControl
              allLabel="全部人员角色"
              label="人员角色"
              options={matrixRoleOptions}
              selectedValues={matrixRoleFilter ? [matrixRoleFilter] : []}
              onSelectedValuesChange={(values) => setMatrixRoleFilter(values[0] ?? '')}
            />
            {disabledAccountsCount > 0 ? (
              <Checkbox checked={showDisabled} size="compact" onCheckedChange={setShowDisabled}>
                <span>显示已停用（{disabledAccountsCount}）</span>
              </Checkbox>
            ) : null}
          </TableToolbar>

          {accountsLoading ? (
            <LoadingState message="正在加载全员软件授权矩阵..." />
          ) : accountsError ? (
            <ErrorState message={accountsError} action={<Button onClick={() => void loadAccountsAndTemplates()}>重试</Button>} />
          ) : (
            <div className="pa-table-surface">
              <DataTable
                ariaLabel="全员软件授权矩阵"
                columns={[
                  {
                    key: 'member',
                    title: '成员',
                    width: 'identity',
                    required: true,
                    getValue: (acc: AccountWithGrants) => `${accountDisplayName(acc)} @${acc.username}`,
                    getCellProps: () => ({ className: 'pa-cell-member' }),
                    render: (acc: AccountWithGrants) => (
                      <div className="pa-member-inline">
                        <strong className="pa-member-inline__name">{accountDisplayName(acc)}</strong>
                        <span className="pa-member-inline__user">@{acc.username}</span>
                        {acc.status === 'disabled' ? <StatusBadge tone="neutral">已停用</StatusBadge> : null}
                      </div>
                    ),
                  },
                  {
                    key: 'role',
                    title: '人员角色',
                    width: 'content',
                    filterType: 'enum',
                    getValue: (acc: AccountWithGrants) => {
                      if (acc.isPlatformAdmin) return '系统管理员'
                      const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                      return tpl?.name ?? acc.roleTemplateName ?? '按人单配'
                    },
                    render: (acc: AccountWithGrants) => {
                      if (acc.isPlatformAdmin) {
                        return <span className="pa-role-text pa-role-text--admin">系统管理员</span>
                      }
                      const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                      const roleName = tpl?.name ?? acc.roleTemplateName ?? null
                      const diff = templateOverrideSummary(acc, tpl)
                      if (!roleName) {
                        return <span className="pa-muted-text">按人单配</span>
                      }
                      return (
                        <span className="pa-role-text" title={diff.count > 0 ? diff.items.join('，') : undefined}>
                          <span>{roleName}</span>
                          {diff.count > 0 ? <span className="pa-override-tag">微调</span> : null}
                        </span>
                      )
                    },
                  },
                  ...BUSINESS_APPS.map((app): DataTableColumn<AccountWithGrants> => {
                    const count = activeCountsByApp.map.get(app.key) ?? 0
                    return {
                      key: app.key,
                      title: `${app.label} ${app.cn}`,
                      width: 'status',
                      sortable: false,
                      headerCellProps: { className: 'pa-grant-matrix-th-cell' },
                      titleContent: (
                        <button
                          className="pa-grant-matrix-th-btn"
                          title={`进入 ${app.label} · ${app.cn} 细分权限与数据范围`}
                          type="button"
                          onClick={() => handleSelectTab(app.key)}
                        >
                          <span className="pa-grant-matrix-th-btn__en">{app.label}</span>
                          <span className="pa-grant-matrix-th-btn__meta">
                            {app.cn} · {count}
                          </span>
                        </button>
                      ),
                      getCellProps: () => ({ className: 'pa-grant-matrix-cell' }),
                      render: (acc: AccountWithGrants) => {
                        const enabled = isModuleEnabledForAccount(acc, app.key)
                        const cellKey = `matrix:${acc.id}:${app.key}`
                        const isSaving = savingCell === cellKey
                        const locked = acc.isPlatformAdmin || acc.status === 'disabled'
                        const memberName = accountDisplayName(acc)
                        const label = acc.isPlatformAdmin
                          ? `${memberName} 为系统管理员，默认拥有 ${app.label}`
                          : acc.status === 'disabled'
                            ? `${memberName} 已停用，${app.label} 授权已冻结`
                            : enabled
                              ? `关闭 ${memberName} 的 ${app.label}`
                              : `为 ${memberName} 开通 ${app.label}`
                        return (
                          <div className="pa-grant-matrix-check" title={label}>
                            <Checkbox
                              ariaLabel={label}
                              checked={enabled}
                              disabled={locked || isSaving}
                              size="compact"
                              onCheckedChange={(next) => void handleMatrixToggleGrant(acc, app.key, next)}
                            />
                          </div>
                        )
                      },
                    }
                  }),
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    getCellProps: () => ({ className: 'pa-cell-actions' }),
                    render: (acc: AccountWithGrants) => (
                      <RowActions className="pa-row-actions" revealOnHover>
                        <TextAction
                          icon={<Settings2 aria-hidden="true" size={13} />}
                          onClick={() => onOpenMemberDrawer(acc.id)}
                        >
                          配置
                        </TextAction>
                      </RowActions>
                    ),
                  },
                ]}
                emptyMessage="暂无符合条件的成员。"
                rowClassName={(acc) =>
                  acc.status === 'disabled' ? 'pa-directory-row pa-directory-row--muted' : 'pa-directory-row'
                }
                rowKey={(acc) => acc.id}
                rows={filteredMatrixAccounts}
                stickyFirstColumn
                tableClassName="pa-directory-table pa-grant-matrix-table"
                tableId="platform.software_access_matrix"
                viewMode="full"
                viewportClassName="pa-table-scroll"
              />
            </div>
          )}
        </>
      ) : activeApp && activeDescriptor ? (
        <>
          <TableToolbar
            actions={
              <div className="pa-toolbar-right">
                <HelpTip content={activeDescriptor.dataBoundaryHint} label="数据边界" triggerText="数据边界" />
                <Button
                  disabled={unauthorizedActiveAccounts.length === 0}
                  icon={<Plus aria-hidden="true" size={15} />}
                  variant="primary"
                  onClick={() => {
                    setBatchSelectedIds([])
                    setBatchOpen(true)
                  }}
                >
                  批量开通
                </Button>
              </div>
            }
            summary={`已开通 ${data?.members.length ?? 0} / ${activeCountsByApp.totalActive} 人`}
          >
            <Checkbox checked={showUnauthorized} size="compact" onCheckedChange={setShowUnauthorized}>
              <span>显示未开通成员（{unauthorizedActiveAccounts.length}）</span>
            </Checkbox>
          </TableToolbar>

          {loading ? (
            <LoadingState message={`正在加载 ${activeDescriptor.label} 授权成员...`} />
          ) : error ? (
            <ErrorState message={error} action={<Button onClick={() => void loadMembers(activeApp)}>重试</Button>} />
          ) : (
            <div className="pa-table-surface">
              <DataTable
                ariaLabel={`${activeDescriptor.label} 授权成员`}
                tableId="platform.software_access_members"
                viewMode="compact"
                columns={[
                  {
                    key: 'member',
                    title: '成员',
                    width: 'identity',
                    required: true,
                    getValue: (row) => {
                      const account = row.kind === 'member' ? row.member.account : row.account
                      return `${accountDisplayName(account)} @${account.username}`
                    },
                    getCellProps: () => ({ className: 'pa-cell-member' }),
                    render: (row) => {
                      const account = row.kind === 'member' ? row.member.account : row.account
                      return (
                        <div className="pa-member-inline">
                          <strong className="pa-member-inline__name">{accountDisplayName(account)}</strong>
                          <span className="pa-member-inline__user">@{account.username}</span>
                        </div>
                      )
                    },
                  },
                  {
                    key: 'permissions',
                    title: '细分权限',
                    width: 'wide-content',
                    render: (row) => row.kind === 'member'
                      ? (isCapApp ? renderCapabilityCell(row.member) : renderGranularPermCell(row.member))
                      : <span className="pa-muted-text">未开通 {activeDescriptor.label}</span>,
                  },
                  ...(isCapApp ? [] : [{
                    key: 'scope',
                    title: '数据范围',
                    width: 'content' as const,
                    render: (row: { kind: 'member'; id: string; member: SoftwareAccessMember } | { kind: 'unauthorized'; id: string; account: AccountWithGrants }) =>
                      row.kind === 'member' ? renderScopeCell(row.member) : <span className="pa-muted-text">—</span>,
                  }]),
                  {
                    key: 'activity',
                    title: '最后活跃',
                    width: 'date',
                    filterType: 'date',
                    getValue: (row) => {
                      const account = row.kind === 'member' ? row.member.account : row.account
                      return account.lastActiveAt || account.lastLoginAt || ''
                    },
                    sortCompare: (left, right, direction) =>
                      compareAccountActivity(
                        left.kind === 'member' ? left.member.account : left.account,
                        right.kind === 'member' ? right.member.account : right.account,
                        direction,
                      ),
                    render: (row) => <ActivityCell account={row.kind === 'member' ? row.member.account : row.account} />,
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    getCellProps: () => ({ className: 'pa-cell-actions' }),
                    render: (row) => (
                      <RowActions className="pa-row-actions" revealOnHover>
                        {row.kind === 'member' ? (
                          <TextAction
                            icon={<Settings2 aria-hidden="true" size={13} />}
                            onClick={() => onOpenMemberDrawer(row.member.account.id, activeApp)}
                          >
                            配置
                          </TextAction>
                        ) : (
                          <TextAction
                            disabled={savingCell === `grant:${row.account.id}`}
                            onClick={() => void handleQuickGrantOne(row.account)}
                          >
                            开通
                          </TextAction>
                        )}
                      </RowActions>
                    ),
                  },
                ] satisfies DataTableColumn<{ kind: 'member'; id: string; member: SoftwareAccessMember } | { kind: 'unauthorized'; id: string; account: AccountWithGrants }>[]}
                emptyMessage="暂无符合条件的成员。"
                rowClassName={(row) => row.kind === 'unauthorized' ? 'pa-directory-row pa-directory-row--muted' : 'pa-directory-row'}
                rowKey={(row) => row.id}
                rows={[
                  ...filteredMembers.map((member) => ({ kind: 'member' as const, id: member.account.id, member })),
                  ...filteredUnauthorized.map((account) => ({ kind: 'unauthorized' as const, id: account.id, account })),
                ]}
                stickyFirstColumn
                tableClassName="pa-directory-table"
                viewportClassName="pa-table-scroll"
              />
            </div>
          )}

          <Modal open={batchOpen} title={`批量开通 ${activeDescriptor.label} ${activeDescriptor.cn}`} onClose={() => setBatchOpen(false)}>
            <div className="stack">
              <div className="pa-drawer-subpanel__label">
                选择未开通的在用成员（已选 {batchSelectedIds.length}/{unauthorizedActiveAccounts.length}，将按各自所属角色自动同步权限）
              </div>
              <div className="pa-check-grid">
                {unauthorizedActiveAccounts.map((acc) => (
                  <Checkbox
                    key={acc.id}
                    checked={batchSelectedIds.includes(acc.id)}
                    size="compact"
                    onCheckedChange={(next) => {
                      setBatchSelectedIds((prev) => (next ? [...prev, acc.id] : prev.filter((id) => id !== acc.id)))
                    }}
                  >
                    <span>{accountDisplayName(acc)} (@{acc.username})</span>
                  </Checkbox>
                ))}
              </div>

              <ModalActions>
                <Button onClick={() => setBatchOpen(false)}>取消</Button>
                <Button
                  disabled={batchSelectedIds.length === 0}
                  loading={batchSaving}
                  variant="primary"
                  onClick={() => void handleBatchGrant()}
                >
                  确认开通（{batchSelectedIds.length} 人）
                </Button>
              </ModalActions>
            </div>
          </Modal>
        </>
      ) : null}
      {confirmDialog}
    </WorkspaceTabsPage>
  )
}
