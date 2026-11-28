import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus, Settings2 } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { FloatingPopover } from '@trada/ui/floating'
import { RowActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { TableEmptyState, TableToolbar } from '@trada/ui/table'
import {
  batchGrantSoftwareAccess,
  getSoftwareMembers,
  listAccounts,
  requestErrorMessage,
  setAccountModulePermissions,
  setCapabilities,
  setFormDeskCustomerPermissions,
  setPactaCustomerGroups,
  setStokaCustomerScope,
  type AccountWithGrants,
  type AppPagePermissionState,
  type CapabilityApp,
  type FormDeskBusinessPermissions,
  type PactaBusinessPermissions,
  type RicherBusinessPermissions,
  type SealBusinessPermissions,
  type SoftwareAccessMember,
  type SoftwareMembersResponse,
  type StokaBusinessPermissions,
} from '../api'
import { GranularPermissionChecklist } from '../components/GranularPermissionChecklist'
import { ActivityCell } from '../components/PassAuthPrimitives'
import { emitPassAuthToast } from '../components/toastEvents'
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
      const res = await batchGrantSoftwareAccess(activeApp, batchSelectedIds)
      emitPassAuthToast(`已批量开通 ${res.grantedAccountIds.length} 人${res.warnings.length ? `（${res.warnings.length} 条提醒）` : ''}`)
      setBatchOpen(false)
      setBatchSelectedIds([])
      await Promise.all([loadMembers(activeApp), loadAccounts()])
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '批量开通失败'), 'error')
    } finally {
      setBatchSaving(false)
    }
  }

  function renderGranularPermCell(member: SoftwareAccessMember) {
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
            emitPassAuthToast('细分权限已保存')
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
            emitPassAuthToast('客户集团范围已保存')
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
            emitPassAuthToast('FormDesk 客户范围已保存')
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
            emitPassAuthToast('Stoka 客户范围已保存')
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
                setBatchOpen(true)
              }}
            >
              批量开通
            </Button>
          </div>
        }
        summary={`已开通 ${data?.members.length ?? 0} / ${activeCountsByApp.totalActive} 人`}
      >
        <SearchField
          ariaLabel="搜索授权成员"
          className="pa-search-input"
          clearable
          placeholder="搜索成员姓名或用户名"
          size="compact"
          value={search}
          onValueChange={setSearch}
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
          <ScrollArea className="pa-table-scroll" viewportClassName="table-viewport">
            <table aria-label={`${activeDescriptor.label} 授权成员`} className="data-table trada-data-table--sticky-first-col pa-directory-table">
              <thead>
                <tr>
                  <th scope="col">成员</th>
                  {isCapApp ? (
                    <th scope="col">细分权限</th>
                  ) : (
                    <>
                      <th scope="col">细分权限</th>
                      <th scope="col">数据范围</th>
                    </>
                  )}
                  <th scope="col">最后活跃</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredMembers.length === 0 && filteredUnauthorized.length === 0 ? (
                  <TableEmptyState colSpan={isCapApp ? 4 : 5} message="暂无符合条件的成员。" />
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
                            <td>{renderGranularPermCell(member)}</td>
                            <td>{renderScopeCell(member)}</td>
                          </>
                        )}
                        <td>
                          <ActivityCell account={member.account} />
                        </td>
                        <td className="pa-cell-actions">
                          <RowActions className="pa-row-actions" revealOnHover>
                            <TextAction
                              icon={<Settings2 aria-hidden="true" size={13} />}
                              onClick={() => onOpenMemberDrawer(member.account.id, activeApp)}
                            >
                              配置
                            </TextAction>
                          </RowActions>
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
                        <td colSpan={isCapApp ? 1 : 2}>
                          <span className="pa-muted-text">未开通 {activeDescriptor.label}</span>
                        </td>
                        <td>
                          <ActivityCell account={acc} />
                        </td>
                        <td className="pa-cell-actions">
                          <RowActions className="pa-row-actions" revealOnHover>
                            <TextAction
                              disabled={savingCell === `grant:${acc.id}`}
                              onClick={() => void handleQuickGrantOne(acc)}
                            >
                              开通
                            </TextAction>
                          </RowActions>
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
