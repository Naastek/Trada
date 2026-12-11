import { type DragEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { Settings2 } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { HelpTip, Page } from '@trada/ui/surfaces'
import {
  getOrgTree,
  requestErrorMessage,
  setAccountManager,
  type OrgTreeAccount,
  type RoleTemplate,
} from '../api'
import { ActivityCell } from '../components/PassAuthPrimitives'
import { emitPassAuthToast } from '../components/toastEvents'
import { useAutoRefresh } from '../components/useAutoRefresh'
import { OrgChartCanvas, type CanvasNotice } from './OrgChartCanvas'
import {
  buildOrgForest,
  canAssignManager,
  collectDescendantIds,
  partitionOrgAccounts,
  recomputeOrgAccountCounts,
} from './orgRoleModel'
import { platformOrgTreeCache } from '../dataCache'
import { BUSINESS_APPS, accountDisplayName, enabledModulesCount } from './passAuthModel'

interface OrgReportingViewProps {
  onOpenMemberDrawer: (accountId: string) => void
}

export function OrgReportingView({ onOpenMemberDrawer }: OrgReportingViewProps) {
  const initialOrgTree = platformOrgTreeCache.read()
  const [accounts, setAccounts] = useState<OrgTreeAccount[]>(() => initialOrgTree?.accounts ?? [])
  const [templates, setTemplates] = useState<RoleTemplate[]>(() => initialOrgTree?.templates ?? [])
  const [loading, setLoading] = useState(() => !initialOrgTree)
  const [error, setError] = useState('')
  const [showDisabled, setShowDisabled] = useState(false)
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(() => initialOrgTree?.accounts[0]?.id ?? null)
  const [draggingAccountId, setDraggingAccountId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | 'root' | 'pool' | null>(null)
  const [notice, setNotice] = useState<CanvasNotice | null>(null)
  const [saving, setSaving] = useState(false)

  const loadData = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    const hasCached = Boolean(platformOrgTreeCache.read())
    if (!silent && !hasCached) setError('')
    try {
      const res = await getOrgTree()
      platformOrgTreeCache.write({ accounts: res.accounts, templates: res.templates })
      setAccounts(res.accounts)
      setTemplates(res.templates)
      if (!silent) setError('')
      setSelectedAccountId((current) => current ?? res.accounts[0]?.id ?? null)
    } catch (err) {
      if (!silent && !hasCached) {
        setError(requestErrorMessage(err, '无法加载组织汇报树'))
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useAutoRefresh({
    enabled: !loading && !saving && draggingAccountId === null,
    onRefresh: () => loadData({ silent: true }),
  })

  const visibleAccounts = useMemo(
    () => (showDisabled ? accounts : accounts.filter((a) => a.status === 'active')),
    [accounts, showDisabled],
  )

  const templateById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])
  const { treeAccounts, standaloneAccounts } = useMemo(() => partitionOrgAccounts(visibleAccounts), [visibleAccounts])
  const forest = useMemo(() => buildOrgForest(treeAccounts), [treeAccounts])

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) ?? visibleAccounts[0] ?? null,
    [accounts, selectedAccountId, visibleAccounts],
  )

  const selectedSubordinates = useMemo(() => {
    if (!selectedAccount) return []
    const ids = collectDescendantIds(accounts, selectedAccount.id)
    return accounts.filter((a) => ids.has(a.id) && a.status === 'active')
  }, [accounts, selectedAccount])

  const managerSelectOptions = useMemo(() => {
    if (!selectedAccount) return []
    return [
      { value: '__root__', label: '画板顶层负责人（无直属上级）' },
      ...accounts
        .filter((candidate) => candidate.id !== selectedAccount.id && candidate.status === 'active')
        .filter((candidate) => canAssignManager(accounts, selectedAccount.id, candidate.id))
        .map((candidate) => ({
          value: candidate.id,
          label: `汇报给：${accountDisplayName(candidate)}`,
        })),
    ]
  }, [accounts, selectedAccount])

  async function applyManagerChange(targetId: string, managerId: string | null, inOrgTree: boolean) {
    if (managerId && !canAssignManager(accounts, targetId, managerId)) {
      setNotice({ tone: 'error', message: '不能将下属或自己设为直属上级（已拦截循环汇报）' })
      return
    }
    setSaving(true)
    try {
      await setAccountManager(targetId, managerId, { inOrgTree })
      setAccounts((prev) =>
        recomputeOrgAccountCounts(
          prev.map((acc) =>
            acc.id === targetId ? { ...acc, managerAccountId: managerId, inOrgTree: managerId ? true : inOrgTree } : acc,
          ),
        ),
      )
      setNotice({ tone: 'success', message: '汇报关系已保存' })
      emitPassAuthToast('汇报关系已更新', 'success')
    } catch (err) {
      const msg = requestErrorMessage(err, '更新汇报关系失败')
      setNotice({ tone: 'error', message: msg })
      emitPassAuthToast(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  function handleDragStart(event: DragEvent<HTMLElement>, accountId: string) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', accountId)
    setDraggingAccountId(accountId)
  }

  function handleDragEnd() {
    setDraggingAccountId(null)
    setDropTargetId(null)
  }

  return (
    <Page className="pa-page" title="组织汇报">
      {loading ? (
        <LoadingState message="正在加载组织汇报画板..." />
      ) : error ? (
        <ErrorState message={error} action={<Button onClick={() => void loadData()}>重试</Button>} />
      ) : (
        <div className="pa-org-layout">
          <div className="pa-org-canvas-col">
            <div className="pa-org-header">
              <div className="pa-org-header__left">
                <strong>汇报关系画板</strong>
                <HelpTip
                  content="组织汇报树自动驱动 Richer 管理会计业务员的下属数据可见范围（递归包含全部下属）；Seal 用印保持独立权限边界，不受汇报树影响。"
                  label="跨软件可见范围规则"
                  triggerText="跨软件可见范围规则"
                />
              </div>
              <div className="pa-org-header__right">
                <span className="pa-muted-text">可拖拽卡片至目标上级调整汇报</span>
                <Checkbox checked={showDisabled} size="compact" onCheckedChange={setShowDisabled}>
                  <span>显示已停用</span>
                </Checkbox>
              </div>
            </div>

            <OrgChartCanvas
              allAccounts={accounts}
              draggingAccountId={draggingAccountId}
              dropTargetId={dropTargetId}
              forest={forest}
              normalizedSearch=""
              notice={notice}
              selectedAccountId={selectedAccount?.id ?? null}
              templateById={templateById}
              onDismissNotice={() => setNotice(null)}
              onDragEndAccount={handleDragEnd}
              onDragStartAccount={handleDragStart}
              onNodeDragLeave={(id) => setDropTargetId((cur) => (cur === id ? null : cur))}
              onNodeDragOver={(event, candidateId) => {
                event.preventDefault()
                setDropTargetId(candidateId)
              }}
              onNodeDrop={(event, candidateId) => {
                event.preventDefault()
                const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
                setDropTargetId(null)
                setDraggingAccountId(null)
                if (draggedId && draggedId !== candidateId) {
                  void applyManagerChange(draggedId, candidateId, true)
                }
              }}
              onRootDragLeave={() => setDropTargetId((cur) => (cur === 'root' ? null : cur))}
              onRootDragOver={(event) => {
                event.preventDefault()
                setDropTargetId('root')
              }}
              onRootDrop={(event) => {
                event.preventDefault()
                const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
                setDropTargetId(null)
                setDraggingAccountId(null)
                if (draggedId) {
                  void applyManagerChange(draggedId, null, true)
                }
              }}
              onSelectAccount={setSelectedAccountId}
            />
          </div>

          <aside className="pa-org-side-col" aria-label="成员检查与独立账号池">
            {selectedAccount ? (
              <div className="pa-org-inspector">
                <div className="pa-org-inspector__head">
                  <div className="pa-member-inline">
                    {selectedAccount.status === 'active' && selectedAccount.isOnline ? (
                      <span aria-label="当前在线" className="pa-online-dot" title="当前在线" />
                    ) : null}
                    <strong>{accountDisplayName(selectedAccount)}</strong>
                    <span className="pa-member-inline__user">@{selectedAccount.username}</span>
                    {selectedAccount.status === 'active' && selectedAccount.mustChangePassword ? (
                      <StatusBadge tone="warning">待改密</StatusBadge>
                    ) : null}
                  </div>
                  <TextAction
                    icon={<Settings2 aria-hidden="true" size={13} />}
                    onClick={() => onOpenMemberDrawer(selectedAccount.id)}
                  >
                    权限
                  </TextAction>
                </div>

                <div className="pa-org-inspector__row">
                  <span className="pa-muted-text">最后活跃</span>
                  <ActivityCell account={selectedAccount} />
                </div>

                <div className="pa-org-inspector__group">
                  <span className="pa-drawer-subpanel__label">直属上级与画板归属</span>
                  <ChoiceSelectControl
                    allLabel="移至独立账号池"
                    disabled={saving}
                    label="直属上级与画板归属"
                    options={managerSelectOptions}
                    selectedValues={
                      selectedAccount.managerAccountId
                        ? [selectedAccount.managerAccountId]
                        : selectedAccount.inOrgTree
                          ? ['__root__']
                          : []
                    }
                    sortOptions={false}
                    onSelectedValuesChange={(values) => {
                      const val = values[0] ?? ''
                      if (!val) void applyManagerChange(selectedAccount.id, null, false)
                      else if (val === '__root__') void applyManagerChange(selectedAccount.id, null, true)
                      else void applyManagerChange(selectedAccount.id, val, true)
                    }}
                  />
                </div>

                <div className="pa-org-inspector__group">
                  <span className="pa-drawer-subpanel__label">Richer 管理会计生效范围</span>
                  <p className="pa-org-inspector__scope">
                    {selectedSubordinates.length > 0
                      ? `本人及 ${selectedSubordinates.length} 名下属（${selectedSubordinates.map((s) => accountDisplayName(s)).join('、')}）`
                      : '仅本人负责的业务'}
                  </p>
                </div>
              </div>
            ) : null}

            <div
              className={`pa-org-pool${dropTargetId === 'pool' ? ' is-drop-target' : ''}`}
              onDragLeave={() => setDropTargetId((cur) => (cur === 'pool' ? null : cur))}
              onDragOver={(event) => {
                event.preventDefault()
                setDropTargetId('pool')
              }}
              onDrop={(event) => {
                event.preventDefault()
                const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
                setDropTargetId(null)
                setDraggingAccountId(null)
                if (draggedId) {
                  void applyManagerChange(draggedId, null, false)
                }
              }}
            >
              <div className="pa-org-pool__head">
                <strong>独立账号池（{standaloneAccounts.length}）</strong>
              </div>
              {standaloneAccounts.length === 0 ? (
                <p className="pa-muted-note">所有在用成员均已纳入汇报画板。</p>
              ) : (
                <div className="pa-org-pool__list">
                  {standaloneAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className={`pa-org-pool__item${selectedAccount?.id === acc.id ? ' is-selected' : ''}`}
                      draggable
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedAccountId(acc.id)}
                      onDragEnd={handleDragEnd}
                      onDragStart={(event) => handleDragStart(event, acc.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setSelectedAccountId(acc.id)
                        }
                      }}
                    >
                      <div className="pa-member-inline">
                        {acc.status === 'active' && acc.isOnline ? (
                          <span aria-label="当前在线" className="pa-online-dot" title="当前在线" />
                        ) : null}
                        <strong>{accountDisplayName(acc)}</strong>
                        <span className="pa-member-inline__user">@{acc.username}</span>
                        {acc.status === 'active' && acc.mustChangePassword ? (
                          <StatusBadge tone="warning">待改密</StatusBadge>
                        ) : null}
                        {acc.platformRoleLabel ? <span className="pa-member-inline__remark">{acc.platformRoleLabel}</span> : null}
                      </div>
                      <span className="pa-num-muted">{enabledModulesCount(acc)}/{BUSINESS_APPS.length}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </Page>
  )
}
