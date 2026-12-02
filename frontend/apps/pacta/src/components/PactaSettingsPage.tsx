import { useEffect, useMemo, useState } from 'react'
import { Activity, Plus, RefreshCw, Save, ShieldCheck, Warehouse } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormActions, FormGrid, SelectField } from '@trada/ui/form'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import { formatPactaDateTime } from '../utils/format'
import type {
  PactaAuditLog,
  PactaCatalog,
  PactaRole,
  PactaRulesConfig,
  PactaShipFromWarehouseKind,
  PactaSyncStatus,
  PactaUserProfile,
} from '../types'

type AdminTab = 'roles' | 'rules' | 'sync'

const ADMIN_TABS: readonly WorkspaceTab<AdminTab>[] = [
  { value: 'roles', label: '账号与权限', icon: <ShieldCheck size={14} aria-hidden="true" /> },
  { value: 'rules', label: '大仓与规则', icon: <Warehouse size={14} aria-hidden="true" /> },
  { value: 'sync', label: '同步与审计', icon: <Activity size={14} aria-hidden="true" /> },
]

function resolveAuditActorLabel(
  log: PactaAuditLog,
  userNameById: ReadonlyMap<string, string>,
): string {
  const detailDisplayName =
    typeof log.detail?.actorDisplayName === 'string' ? log.detail.actorDisplayName.trim() : ''
  if (detailDisplayName) return detailDisplayName
  const detailUsername =
    typeof log.detail?.actorUsername === 'string' ? log.detail.actorUsername.trim() : ''
  if (detailUsername) return detailUsername
  const mapped = userNameById.get(log.actorAuthUserId)
  if (mapped) return mapped
  return '未知操作人'
}

export function PactaSettingsPage({
  catalog,
  onDataChanged,
}: {
  catalog: PactaCatalog
  onDataChanged: () => void
}) {
  const [tab, setTab] = useState<AdminTab>('roles')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // Users
  const [users, setUsers] = useState<PactaUserProfile[]>([])

  // Rules
  const [rules, setRules] = useState<PactaRulesConfig>({ warehouseAliases: [], contractRequiredProductIds: [] })
  const [newAliasText, setNewAliasText] = useState('')
  const [newAliasKind, setNewAliasKind] = useState<PactaShipFromWarehouseKind>('xsy_port_warehouse')
  const [newAliasWhId, setNewAliasWhId] = useState('')
  const [savingRules, setSavingRules] = useState(false)

  // Sync
  const [syncStatus, setSyncStatus] = useState<PactaSyncStatus | null>(null)
  const [auditLogs, setAuditLogs] = useState<PactaAuditLog[]>([])
  const [rematching, setRematching] = useState(false)

  const userNameById = useMemo(
    () =>
      new Map(
        users
          .map((u) => [u.authUserId, (u.displayName || u.username || '').trim()] as const)
          .filter(([, name]) => Boolean(name)),
      ),
    [users],
  )

  const loadTabData = async (activeTab: AdminTab) => {
    setLoading(true)
    setError('')
    try {
      if (activeTab === 'roles') {
        const res = await api.listUsers()
        setUsers(res.users)
      } else if (activeTab === 'rules') {
        const res = await api.getRules()
        setRules(res.rules)
      } else {
        const [syncRes, usersRes] = await Promise.all([
          api.getSyncStatus(),
          api.listUsers().catch(() => ({ users: [] as PactaUserProfile[] })),
        ])
        setSyncStatus(syncRes.status)
        setAuditLogs(syncRes.auditLogs)
        if (usersRes.users.length > 0) {
          setUsers(usersRes.users)
        }
      }
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载管理设置失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadTabData(tab)
  }, [tab])

  const handleSaveUser = async (user: PactaUserProfile, patch: Partial<Pick<PactaUserProfile, 'role' | 'customerGroupIds'>>) => {
    try {
      const updated = await api.upsertUser(user.authUserId, {
        username: user.username,
        displayName: user.displayName,
        role: (patch.role ?? user.role) as PactaRole,
        customerGroupIds: patch.customerGroupIds ?? user.customerGroupIds,
      })
      setUsers((prev) => prev.map((u) => (u.authUserId === updated.user.authUserId ? updated.user : u)))
      toast(`已更新 ${user.displayName || user.username} 权限`)
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存账号权限失败', 'error')
    }
  }

  const handleSaveRules = async () => {
    setSavingRules(true)
    try {
      const saved = await api.updateRules(rules)
      setRules(saved.rules)
      toast('大仓别名与制单规则已保存')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存规则失败', 'error')
    } finally {
      setSavingRules(false)
    }
  }

  const handleAddAlias = () => {
    if (!newAliasText.trim()) return
    setRules((prev) => ({
      ...prev,
      warehouseAliases: [
        ...prev.warehouseAliases,
        {
          id: `alias-${Date.now()}`,
          alias: newAliasText.trim(),
          warehouseId: newAliasWhId || null,
          warehouseKind: newAliasKind,
        },
      ],
    }))
    setNewAliasText('')
  }

  const handleBatchRematch = async () => {
    setRematching(true)
    try {
      const res = await api.rematchAllPending()
      toast(`批量重匹配完成：尝试 ${res.attempted} 单，自动归属 ${res.matched} 单`)
      await loadTabData('sync')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '批量重匹配失败', 'error')
    } finally {
      setRematching(false)
    }
  }

  return (
    <WorkspaceTabsPage
      title="Pacta 设置"
      label="Pacta 管理设置分类"
      options={ADMIN_TABS}
      value={tab}
      onChange={setTab}
      actions={
        <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadTabData(tab)}>
          刷新
        </Button>
      }
    >
      {error ? (
        <ErrorState message={error} action={<Button onClick={() => void loadTabData(tab)}>重试</Button>} />
      ) : null}
      {loading ? <LoadingState motif="sync" message="正在加载设置…" /> : null}

      {!loading && tab === 'roles' ? (
        <Panel title="账号与权限">
          <DataTable<PactaUserProfile>
            tableId="pacta.settings_users"
            viewMode="compact"
            ariaLabel="账号与权限设置"
            rows={users}
            rowKey={(user) => user.authUserId}
            stickyFirstColumn
            emptyTitle="暂无账号权限记录"
            columns={[
              {
                key: 'account',
                title: '账号',
                width: 'identity',
                minWidth: 168,
                required: true,
                getValue: (user) => `${user.displayName || user.username} ${user.authUserId}`,
                render: (user) => (
                  <div className="pacta-cell-stack">
                    <span className="pacta-cell-primary">{user.displayName || user.username}</span>
                    <span className="pacta-row-code">{user.authUserId}</span>
                  </div>
                ),
              },
              {
                key: 'role',
                title: '权限预设',
                width: 'content',
                minWidth: 180,
                allowOverflow: true,
                render: (user) => (
                  <SelectField
                    label="权限预设"
                    value={user.role}
                    onChange={(v) => void handleSaveUser(user, { role: v === 'admin' ? 'admin' : 'dispatcher' })}
                    options={[
                      { value: 'admin', label: '全部权限（全集团）' },
                      { value: 'dispatcher', label: '普通成员' },
                    ]}
                    showEmptyOption={false}
                  />
                ),
              },
              {
                key: 'groups',
                title: '授权往来集团范围（留空表示全部）',
                width: 'wide-content',
                minWidth: 220,
                allowOverflow: true,
                render: (user) => (
                  <ChoiceSelectControl
                    label="授权往来集团"
                    options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
                    selectedValues={user.customerGroupIds}
                    onSelectedValuesChange={(values) => void handleSaveUser(user, { customerGroupIds: values })}
                    allowMultiSelect
                    defaultMultiSelect
                    allLabel="全部集团"
                  />
                ),
              },
            ] satisfies DataTableColumn<PactaUserProfile>[]}
          />
        </Panel>
      ) : null}

      {!loading && tab === 'rules' ? (
        <Panel title="大仓别名与制单规则">
          <div className="pacta-form-stack">
            <FormGrid>
              <Field label="大仓别名关键字" value={newAliasText} onChange={setNewAliasText} placeholder="如：上海仓 / 太仓" />
              <SelectField
                label="归类性质"
                value={newAliasKind}
                onChange={(v) => setNewAliasKind((v as PactaShipFromWarehouseKind) || 'xsy_port_warehouse')}
                options={[
                  { value: 'xsy_port_warehouse', label: '星双耀港口大仓' },
                  { value: 'supplier_factory', label: '上游工厂' },
                  { value: 'external_other', label: '其他仓库' },
                ]}
                showEmptyOption={false}
              />
              <SelectField
                label="对应 Folio 仓库（可选）"
                value={newAliasWhId}
                onChange={setNewAliasWhId}
                options={catalog.locations.map((l) => ({ value: l.id, label: l.name }))}
                emptyLabel="按名称自动识别"
              />
            </FormGrid>
            <div className="pacta-inline-actions">
              <Button icon={<Plus size={14} aria-hidden="true" />} onClick={handleAddAlias}>
                添加别名规则
              </Button>
            </div>

            <DataTable<PactaRulesConfig['warehouseAliases'][number]>
              tableId="pacta.settings_warehouse_aliases"
              viewMode="compact"
              ariaLabel="大仓别名规则"
              rows={rules.warehouseAliases}
              rowKey={(rule) => rule.id}
              stickyFirstColumn
              emptyTitle="暂无大仓别名规则"
              columns={[
                {
                  key: 'alias',
                  title: '匹配关键字',
                  width: 'identity',
                  minWidth: 160,
                  required: true,
                  getValue: (rule) => rule.alias,
                  render: (rule) => <span className="pacta-cell-primary">{rule.alias}</span>,
                },
                {
                  key: 'kind',
                  title: '归类性质',
                  width: 'content',
                  minWidth: 140,
                  render: (rule) =>
                    rule.warehouseKind === 'xsy_port_warehouse'
                      ? '星双耀港口大仓'
                      : rule.warehouseKind === 'supplier_factory'
                        ? '上游工厂'
                        : '其他仓库',
                },
                {
                  key: 'actions',
                  title: '操作',
                  width: 'actions',
                  minWidth: 96,
                  align: 'right',
                  resizable: false,
                  render: (rule) => (
                    <TextAction
                      danger
                      onClick={() =>
                        setRules((prev) => ({
                          ...prev,
                          warehouseAliases: prev.warehouseAliases.filter((r) => r.id !== rule.id),
                        }))
                      }
                    >
                      移除
                    </TextAction>
                  ),
                },
              ] satisfies DataTableColumn<PactaRulesConfig['warehouseAliases'][number]>[]}
            />

            <div className="field">
              <span>制单必须填写合同编号的产品</span>
              <ChoiceSelectControl
                label="必填合同产品"
                options={catalog.products.map((p) => ({
                  value: p.id,
                  label: `${p.officialName}${p.specification ? ` (${p.specification})` : ''}`,
                }))}
                selectedValues={rules.contractRequiredProductIds}
                onSelectedValuesChange={(ids) =>
                  setRules((prev) => ({ ...prev, contractRequiredProductIds: ids }))
                }
                allowMultiSelect
                defaultMultiSelect
                allLabel="不强制"
              />
            </div>

            <FormActions>
              <Button
                variant="primary"
                icon={<Save size={14} aria-hidden="true" />}
                loading={savingRules}
                onClick={() => void handleSaveRules()}
              >
                保存规则
              </Button>
            </FormActions>
          </div>
        </Panel>
      ) : null}

      {!loading && tab === 'sync' && syncStatus ? (
        <Panel
          title="FormDesk 同步对账与审计"
          actions={
            <Button variant="primary" loading={rematching} onClick={() => void handleBatchRematch()}>
              批量重匹配待归属单据
            </Button>
          }
        >
          <div className="pacta-form-stack">
            <div className="pacta-summary-strip">
              <div className="pacta-summary-metric">
                <span>有效履约批次</span>
                <strong>{syncStatus.totalBatches}</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>Pacta 原生创建</span>
                <strong>{syncStatus.pactaNativeBatches}</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>FormDesk 同步</span>
                <strong>{syncStatus.formdeskSyncBatches}</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>待归属单据</span>
                <strong>{syncStatus.pendingAttributionCount}</strong>
              </div>
            </div>

            {syncStatus.revisionAlertCount > 0 ? (
              <InlineStatus
                status="error"
                message={`当前有 ${syncStatus.revisionAlertCount} 笔上游制单台修订提醒，请前往待归属单据复核。`}
              />
            ) : null}

            <DataTable<PactaAuditLog>
              tableId="pacta.settings_audit_logs"
              viewMode="compact"
              ariaLabel="同步与审计日志"
              rows={auditLogs}
              rowKey={(log) => log.id}
              stickyFirstColumn
              emptyTitle="暂无审计日志"
              columns={[
                {
                  key: 'time',
                  title: '时间',
                  width: 'date',
                  minWidth: 156,
                  required: true,
                  getValue: (log) => formatPactaDateTime(log.createdAt, { seconds: true }),
                  render: (log) => (
                    <span className="pacta-cell-secondary">
                      {formatPactaDateTime(log.createdAt, { seconds: true })}
                    </span>
                  ),
                },
                {
                  key: 'actor',
                  title: '操作人',
                  width: 'identity',
                  minWidth: 140,
                  render: (log) => resolveAuditActorLabel(log, userNameById),
                },
                {
                  key: 'action',
                  title: '动作',
                  width: 'content',
                  minWidth: 160,
                  render: (log) => <span className="pacta-cell-primary">{log.action}</span>,
                },
                {
                  key: 'target',
                  title: '对象',
                  width: 'content',
                  minWidth: 160,
                  render: (log) => (
                    <span className="pacta-row-code">
                      {log.targetType}:{log.targetId.slice(0, 12)}
                    </span>
                  ),
                },
              ] satisfies DataTableColumn<PactaAuditLog>[]}
            />
          </div>
        </Panel>
      ) : null}
    </WorkspaceTabsPage>
  )
}
