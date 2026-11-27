import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus, Settings2 } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { FieldFrame } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { TableEmptyState, TableToolbar } from '@trada/ui/table'
import {
  batchGrantSoftwareAccess,
  getSoftwareMembers,
  listAccounts,
  requestErrorMessage,
  setCapabilities,
  setFormDeskCustomerPermissions,
  setFormDeskRole,
  setPactaCustomerGroups,
  setPactaRole,
  setRicherRole,
  setSealRole,
  setStokaBusinessRole,
  setStokaCustomerScope,
  type AccountWithGrants,
  type CapabilityApp,
  type FormDeskBusinessPermissions,
  type FormDeskRole,
  type PactaBusinessPermissions,
  type PactaRole,
  type RicherBusinessPermissions,
  type RicherRole,
  type SealBusinessPermissions,
  type SoftwareAccessMember,
  type SoftwareMembersResponse,
  type StokaBusinessPermissions,
  type StokaRole,
} from '../api'
import { ActivityCell } from '../components/PassAuthPrimitives'
import { emitPassAuthToast } from '../components/toastEvents'
import { MODULE_ROLE_OPTIONS } from './orgRoleModel'
import {
  BUSINESS_APP_BY_KEY,
  BUSINESS_APPS,
  accountDisplayName,
  isCapabilityModule,
  isModuleEnabledForAccount,
} from './passAuthModel'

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

interface SoftwareAccessViewProps {
  initialApp?: ModuleKey
  onOpenMemberDrawer: (accountId: string, moduleKey: ModuleKey) => void
}

export function SoftwareAccessView({
  initialApp = 'formdesk',
  onOpenMemberDrawer,
}: SoftwareAccessViewProps) {
  const [activeApp, setActiveApp] = useState<ModuleKey>(initialApp)
  const [allAccounts, setAllAccounts] = useState<AccountWithGrants[]>([])
  const [data, setData] = useState<SoftwareMembersResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [showUnauthorized, setShowUnauthorized] = useState(false)
  const [savingCell, setSavingCell] = useState<string | null>(null)

  // Batch grant modal
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([])
  const [batchRole, setBatchRole] = useState<string>('')
  const [batchSaving, setBatchSaving] = useState(false)

  const loadAccounts = useCallback(async () => {
    try {
      const res = await listAccounts()
      setAllAccounts(res.accounts)
    } catch {
      // ignore; members API handles primary error
    }
  }, [])

  const loadMembers = useCallback(async (moduleKey: ModuleKey) => {
    setLoading(true)
    setError('')
    try {
      const res = await getSoftwareMembers(moduleKey, false)
      setData(res)
    } catch (err) {
      setError(requestErrorMessage(err, '无法加载该软件授权成员'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAccounts()
  }, [loadAccounts])

  useEffect(() => {
    void loadMembers(activeApp)
  }, [activeApp, loadMembers])

  const activeDescriptor = BUSINESS_APP_BY_KEY[activeApp]

  const activeCountsByApp = useMemo(() => {
    const activeUsers = allAccounts.filter((a) => a.status === 'active')
    const map = new Map<ModuleKey, number>()
    for (const app of BUSINESS_APPS) {
      map.set(app.key, activeUsers.filter((u) => isModuleEnabledForAccount(u, app.key)).length)
    }
    return { map, totalActive: activeUsers.length }
  }, [allAccounts])

  const unauthorizedActiveAccounts = useMemo(() => {
    const authorizedIds = new Set((data?.members ?? []).map((m) => m.account.id))
    return allAccounts.filter((acc) => acc.status === 'active' && !authorizedIds.has(acc.id))
  }, [allAccounts, data])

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
    setSavingCell(`grant:${acc.id}`)
    try {
      await batchGrantSoftwareAccess(activeApp, [acc.id])
      emitPassAuthToast(`已为 ${accountDisplayName(acc)} 开通 ${activeDescriptor.label}`)
      await Promise.all([loadMembers(activeApp), loadAccounts()])
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '开通失败'), 'error')
    } finally {
      setSavingCell(null)
    }
  }

  async function handleBatchGrant() {
    if (batchSelectedIds.length === 0) return
    setBatchSaving(true)
    try {
      const res = await batchGrantSoftwareAccess(activeApp, batchSelectedIds, batchRole || undefined)
      emitPassAuthToast(`已批量开通 ${res.grantedAccountIds.length} 人${res.warnings.length ? `（${res.warnings.length} 条提醒）` : ''}`)
      setBatchOpen(false)
      setBatchSelectedIds([])
      setBatchRole('')
      await Promise.all([loadMembers(activeApp), loadAccounts()])
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '批量开通失败'), 'error')
    } finally {
      setBatchSaving(false)
    }
  }

  function renderRoleCell(member: SoftwareAccessMember) {
    if (member.account.isPlatformAdmin) {
      return (
        <span className="pa-role-text">
          <strong>管理员</strong>
          <span className="pa-muted-text">平台继承</span>
        </span>
      )
    }
    const perm = member.businessPermission
    if (!perm) return <span className="pa-muted-text">—</span>
    if (!perm.ok) return <span className="pa-error-inline">{perm.error.message}</span>

    const options = MODULE_ROLE_OPTIONS[activeApp] ?? []
    let currentRole = ''
    if (activeApp === 'formdesk') currentRole = (perm.data as FormDeskBusinessPermissions).profile?.role ?? 'user'
    if (activeApp === 'stoka') currentRole = (perm.data as StokaBusinessPermissions).profile?.role ?? 'planner'
    if (activeApp === 'pacta') currentRole = (perm.data as PactaBusinessPermissions).effectiveRole ?? (perm.data as PactaBusinessPermissions).profile?.role ?? 'dispatcher'
    if (activeApp === 'richer') currentRole = (perm.data as RicherBusinessPermissions).effectiveRole ?? (perm.data as RicherBusinessPermissions).profile?.role ?? 'sales'
    if (activeApp === 'seal') currentRole = (perm.data as SealBusinessPermissions).profile?.role ?? 'operator'

    return (
      <ChoiceSelectControl
        disabled={savingCell === `role:${member.account.id}`}
        label={`${activeDescriptor.label} 角色`}
        options={options}
        selectedValues={currentRole ? [currentRole] : []}
        showEmptyOption={false}
        sortOptions={false}
        onSelectedValuesChange={async (values) => {
          const nextRole = values[0]
          if (!nextRole || nextRole === currentRole) return
          setSavingCell(`role:${member.account.id}`)
          try {
            if (activeApp === 'formdesk') await setFormDeskRole(member.account.id, nextRole as FormDeskRole)
            else if (activeApp === 'stoka') {
              const st = (perm.data as StokaBusinessPermissions).profile?.status ?? 'active'
              await setStokaBusinessRole(member.account.id, nextRole as StokaRole, st)
            } else if (activeApp === 'pacta') await setPactaRole(member.account.id, nextRole as PactaRole)
            else if (activeApp === 'richer') {
              const st = (perm.data as RicherBusinessPermissions).profile?.status ?? 'active'
              await setRicherRole(member.account.id, nextRole as RicherRole, st)
            } else if (activeApp === 'seal') await setSealRole(member.account.id, nextRole)
            emitPassAuthToast('角色已保存')
            await loadMembers(activeApp)
          } catch (err) {
            emitPassAuthToast(requestErrorMessage(err, '保存角色失败'), 'error')
          } finally {
            setSavingCell(null)
          }
        }}
      />
    )
  }

  function renderScopeCell(member: SoftwareAccessMember) {
    if (member.account.isPlatformAdmin) {
      return <span className="pa-muted-text">全局范围</span>
    }
    const perm = member.businessPermission
    if (!perm || !perm.ok) return <span className="pa-muted-text">—</span>

    if (activeApp === 'pacta') {
      const pData = perm.data as PactaBusinessPermissions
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
            emitPassAuthToast('客户集团范围已保存')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'formdesk') {
      const fData = perm.data as FormDeskBusinessPermissions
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
            emitPassAuthToast('FormDesk 客户范围已保存')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'stoka') {
      const sData = perm.data as StokaBusinessPermissions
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
            emitPassAuthToast('Stoka 客户范围已保存')
            await loadMembers(activeApp)
          }}
        />
      )
    }

    if (activeApp === 'richer') {
      const rData = perm.data as RicherBusinessPermissions
      const role = rData.effectiveRole ?? rData.profile?.role ?? 'sales'
      if (role !== 'sales') return <span className="pa-muted-text">全局经营数据</span>
      const subCount = member.subordinateAccountIds?.length ?? 0
      return <span>{subCount > 0 ? `本人及 ${subCount} 名下属` : '仅本人'}</span>
    }

    if (activeApp === 'seal') {
      const sData = perm.data as SealBusinessPermissions
      return <span className="pa-muted-text">{sData.profile?.role === 'admin' ? '全局记录' : '经办及授权记录'}</span>
    }

    return <span className="pa-muted-text">—</span>
  }

  function renderPagePermCell(member: SoftwareAccessMember) {
    if (member.account.isPlatformAdmin) return <span className="pa-muted-text">全局</span>
    const perm = member.businessPermission
    if (!perm || !perm.ok) return <span className="pa-muted-text">—</span>
    const pp = (perm.data as FormDeskBusinessPermissions | StokaBusinessPermissions | SealBusinessPermissions | RicherBusinessPermissions).pagePermissions
    if (!pp) return <span className="pa-muted-text">默认</span>
    const count = pp.overrides.allow.length + pp.overrides.deny.length
    return count > 0 ? <span className="pa-override-tag">微调 {count} 项</span> : <span className="pa-muted-text">默认</span>
  }

  function renderCapabilityCell(member: SoftwareAccessMember) {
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
                  emitPassAuthToast('功能开关已保存')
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

  const isCapApp = isCapabilityModule(activeApp)
  const roleOptionsForBatch = MODULE_ROLE_OPTIONS[activeApp]

  return (
    <Page className="pa-page" title="软件授权">
      <div className="pa-app-tabs-bar" role="tablist" aria-label="选择业务软件">
        <ScrollArea className="pa-app-tabs-scroll">
          <div className="pa-app-tabs-list">
            {BUSINESS_APPS.map((app) => {
              const selected = app.key === activeApp
              const count = activeCountsByApp.map.get(app.key) ?? 0
              return (
                <button
                  key={app.key}
                  aria-selected={selected}
                  className={`pa-app-tab${selected ? ' is-active' : ''}`}
                  role="tab"
                  type="button"
                  onClick={() => setActiveApp(app.key)}
                >
                  <span className="pa-app-tab__brand">{app.label}</span>
                  {selected ? <span className="pa-app-tab__cn">{app.cn}</span> : null}
                  <span className="pa-app-tab__count">{count}</span>
                </button>
              )
            })}
          </div>
        </ScrollArea>
      </div>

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
                setBatchRole(roleOptionsForBatch?.[0]?.value ?? '')
                setBatchOpen(true)
              }}
            >
              批量开通
            </Button>
          </div>
        }
        summary={`已开通 ${data?.members.length ?? 0} / ${activeCountsByApp.totalActive} 人`}
      >
        <input
          aria-label="搜索授权成员"
          className="pa-search-input"
          placeholder="搜索成员姓名或用户名"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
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
          <ScrollArea className="pa-table-scroll">
            <table aria-label={`${activeDescriptor.label} 授权成员`} className="data-table trada-data-table--sticky-first-col pa-directory-table">
              <thead>
                <tr>
                  <th scope="col">成员</th>
                  {isCapApp ? (
                    <th scope="col">功能权限开关</th>
                  ) : (
                    <>
                      <th scope="col">软件角色</th>
                      <th scope="col">数据范围</th>
                      <th scope="col">页面权限</th>
                    </>
                  )}
                  <th scope="col">最后活跃</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredMembers.length === 0 && filteredUnauthorized.length === 0 ? (
                  <TableEmptyState colSpan={isCapApp ? 4 : 6} message="暂无符合条件的成员。" />
                ) : (
                  <>
                    {filteredMembers.map((member) => (
                      <tr key={member.account.id} className="pa-directory-row">
                        <td className="pa-cell-member">
                          <div className="pa-member-inline">
                            <strong className="pa-member-inline__name">{accountDisplayName(member.account)}</strong>
                            <span className="pa-member-inline__user">@{member.account.username}</span>
                          </div>
                        </td>
                        {isCapApp ? (
                          <td>{renderCapabilityCell(member)}</td>
                        ) : (
                          <>
                            <td>{renderRoleCell(member)}</td>
                            <td>{renderScopeCell(member)}</td>
                            <td>{renderPagePermCell(member)}</td>
                          </>
                        )}
                        <td>
                          <ActivityCell account={member.account} />
                        </td>
                        <td className="pa-cell-actions">
                          <TextAction
                            icon={<Settings2 aria-hidden="true" size={13} />}
                            onClick={() => onOpenMemberDrawer(member.account.id, activeApp)}
                          >
                            配置
                          </TextAction>
                        </td>
                      </tr>
                    ))}
                    {filteredUnauthorized.map((acc) => (
                      <tr key={acc.id} className="pa-directory-row pa-directory-row--muted">
                        <td className="pa-cell-member">
                          <div className="pa-member-inline">
                            <strong className="pa-member-inline__name">{accountDisplayName(acc)}</strong>
                            <span className="pa-member-inline__user">@{acc.username}</span>
                          </div>
                        </td>
                        <td colSpan={isCapApp ? 1 : 3}>
                          <span className="pa-muted-text">未开通 {activeDescriptor.label}</span>
                        </td>
                        <td>
                          <ActivityCell account={acc} />
                        </td>
                        <td className="pa-cell-actions">
                          <TextAction
                            disabled={savingCell === `grant:${acc.id}`}
                            onClick={() => void handleQuickGrantOne(acc)}
                          >
                            开通
                          </TextAction>
                        </td>
                      </tr>
                    ))}
                  </>
                )}
              </tbody>
            </table>
          </ScrollArea>
        </div>
      )}

      <Modal open={batchOpen} title={`批量开通 ${activeDescriptor.label} ${activeDescriptor.cn}`} onClose={() => setBatchOpen(false)}>
        <div className="stack">
          {roleOptionsForBatch ? (
            <FieldFrame label="开通后默认角色">
              <ChoiceSelectControl
                label="默认角色"
                options={roleOptionsForBatch}
                selectedValues={batchRole ? [batchRole] : []}
                showEmptyOption={false}
                sortOptions={false}
                onSelectedValuesChange={(values) => setBatchRole(values[0] ?? '')}
              />
            </FieldFrame>
          ) : null}

          <div className="pa-drawer-subpanel__label">
            选择未开通的在用成员（已选 {batchSelectedIds.length}/{unauthorizedActiveAccounts.length}）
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
    </Page>
  )
}
