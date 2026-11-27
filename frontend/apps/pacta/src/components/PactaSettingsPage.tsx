import { useEffect, useState } from 'react'
import { Activity, Plus, RefreshCw, Save, ShieldCheck, Stamp, Trash2, Warehouse } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FileInput, FormActions, FormGrid, SelectField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, type DataTableColumnSpec } from '@trada/ui/table'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import type {
  PactaAuditLog,
  PactaCatalog,
  PactaCompanyStamp,
  PactaRole,
  PactaRulesConfig,
  PactaShipFromWarehouseKind,
  PactaSyncStatus,
  PactaUserProfile,
} from '../types'

type AdminTab = 'roles' | 'stamps' | 'rules' | 'sync'

const ADMIN_TABS: readonly WorkspaceTab<AdminTab>[] = [
  { value: 'roles', label: '账号与权限', icon: <ShieldCheck size={14} aria-hidden="true" /> },
  { value: 'stamps', label: '发运章管理', icon: <Stamp size={14} aria-hidden="true" /> },
  { value: 'rules', label: '大仓与规则', icon: <Warehouse size={14} aria-hidden="true" /> },
  { value: 'sync', label: '同步与审计', icon: <Activity size={14} aria-hidden="true" /> },
]

const ROLES_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'account', width: 'identity', minWidth: 168 },
  { key: 'role', width: 'content', minWidth: 180 },
  { key: 'groups', width: 'wide-content', minWidth: 220 },
]

const STAMPS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'preview', width: 'status', minWidth: 84 },
  { key: 'name', width: 'identity', minWidth: 160 },
  { key: 'entity', width: 'wide-content', minWidth: 180 },
  { key: 'enabled', width: 'compact-control', minWidth: 72 },
  { key: 'actions', width: 'actions', minWidth: 96 },
]

const ALIAS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'alias', width: 'identity', minWidth: 160 },
  { key: 'kind', width: 'content', minWidth: 140 },
  { key: 'actions', width: 'actions', minWidth: 96 },
]

const AUDIT_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'time', width: 'date', minWidth: 156 },
  { key: 'actor', width: 'identity', minWidth: 140 },
  { key: 'action', width: 'content', minWidth: 160 },
  { key: 'target', width: 'content', minWidth: 160 },
]

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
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

  // Stamps
  const [stamps, setStamps] = useState<PactaCompanyStamp[]>([])
  const [stampName, setStampName] = useState('')
  const [stampEntityId, setStampEntityId] = useState(catalog.serviceCompanies[0]?.id ?? '')
  const [stampFile, setStampFile] = useState<File | null>(null)
  const [creatingStamp, setCreatingStamp] = useState(false)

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

  const loadTabData = async (activeTab: AdminTab) => {
    setLoading(true)
    setError('')
    try {
      if (activeTab === 'roles') {
        const res = await api.listUsers()
        setUsers(res.users)
      } else if (activeTab === 'stamps') {
        const res = await api.listStamps()
        setStamps(res.stamps)
      } else if (activeTab === 'rules') {
        const res = await api.getRules()
        setRules(res.rules)
      } else {
        const res = await api.getSyncStatus()
        setSyncStatus(res.status)
        setAuditLogs(res.auditLogs)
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

  const handleCreateStamp = async () => {
    if (!stampName.trim() || !stampEntityId || !stampFile) {
      toast('请填写印章名称、所属主体并选择图片', 'error')
      return
    }
    setCreatingStamp(true)
    try {
      const imageData = await readFileAsDataUrl(stampFile)
      await api.createStamp({
        name: stampName.trim(),
        entityId: stampEntityId,
        imageData,
        documentSides: ['pickup', 'delivery'],
        isDefault: true,
      })
      setStampName('')
      setStampFile(null)
      toast('发运章已保存至 Folio 共享签章库')
      await loadTabData('stamps')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '创建发运章失败', 'error')
    } finally {
      setCreatingStamp(false)
    }
  }

  const handleDeleteStamp = async (id: string) => {
    try {
      await api.deleteStamp(id)
      toast('已删除发运章')
      await loadTabData('stamps')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '删除发运章失败', 'error')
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
      {loading ? <LoadingState message="正在加载设置..." /> : null}

      {!loading && tab === 'roles' ? (
        <section className="panel">
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={ROLES_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>账号</th>
                  <th>角色</th>
                  <th>授权客户集团范围（留空表示全部）</th>
                </tr>
              </thead>
              <tbody>
                {users.length === 0 ? (
                  <TableEmptyState colSpan={ROLES_COLUMNS.length} title="暂无账号权限记录" />
                ) : users.map((user) => (
                  <tr key={user.authUserId} className="pacta-row">
                    <td>
                      <div className="pacta-cell-stack">
                        <span className="pacta-cell-primary">{user.displayName || user.username}</span>
                        <span className="pacta-row-code">{user.authUserId}</span>
                      </div>
                    </td>
                    <td style={{ width: 180 }}>
                      <SelectField
                        label="角色"
                        value={user.role}
                        onChange={(v) => void handleSaveUser(user, { role: v === 'admin' ? 'admin' : 'dispatcher' })}
                        options={[
                          { value: 'admin', label: '管理员（全集团）' },
                          { value: 'dispatcher', label: '履约制单员' },
                        ]}
                        showEmptyOption={false}
                      />
                    </td>
                    <td>
                      <ChoiceSelectControl
                        label="授权客户集团"
                        options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
                        selectedValues={user.customerGroupIds}
                        onSelectedValuesChange={(values) => void handleSaveUser(user, { customerGroupIds: values })}
                        allowMultiSelect
                        defaultMultiSelect
                        allLabel="全部集团"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollArea>
        </section>
      ) : null}

      {!loading && tab === 'stamps' ? (
        <section className="panel">
          <div className="pacta-form-stack">
            <FormGrid>
              <Field label="印章名称" value={stampName} onChange={setStampName} placeholder="如：恒伟实创发运专用章" />
              <SelectField
                label="所属我方主体"
                value={stampEntityId}
                onChange={setStampEntityId}
                options={catalog.serviceCompanies.map((s) => ({ value: s.id, label: s.name }))}
              />
              <FileInput
                label="印章图片"
                file={stampFile}
                placeholder="PNG / SVG / WebP"
                accept="image/png,image/svg+xml,image/webp,image/jpeg"
                onFileSelect={setStampFile}
              />
            </FormGrid>
            <FormActions>
              <Button
                variant="primary"
                icon={<Plus size={14} aria-hidden="true" />}
                loading={creatingStamp}
                onClick={() => void handleCreateStamp()}
              >
                上传发运章
              </Button>
            </FormActions>

            <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
              <table className="trada-data-table trada-data-table--sticky-first-col">
                <DataTableColumnGroup columns={STAMPS_COLUMNS} stickyFirstColumn />
                <thead>
                  <tr>
                    <th>印章预览</th>
                    <th>名称</th>
                    <th>所属主体</th>
                    <th>启用</th>
                    <th className="pacta-actions-col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {stamps.length === 0 ? (
                    <TableEmptyState colSpan={STAMPS_COLUMNS.length} title="尚未上传发运章" />
                  ) : stamps.map((stamp) => {
                    const entity = catalog.entities.find((e) => e.id === stamp.entityId)
                    return (
                      <tr key={stamp.id} className="pacta-row">
                        <td>
                          <img
                            src={stamp.imageUrl}
                            alt={stamp.name}
                            style={{ width: 52, height: 36, objectFit: 'contain' }}
                          />
                        </td>
                        <td className="pacta-cell-primary">{stamp.name}</td>
                        <td>{entity?.name || stamp.entityId || '—'}</td>
                        <td>
                          <Checkbox
                            ariaLabel={`启用 ${stamp.name}`}
                            checked={stamp.enabled}
                            onCheckedChange={(enabled) =>
                              void api.updateStamp(stamp.id, { enabled }).then(() => loadTabData('stamps'))
                            }
                          />
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <TextAction
                            danger
                            className="pacta-row-secondary-action"
                            icon={<Trash2 size={13} aria-hidden="true" />}
                            onClick={() => void handleDeleteStamp(stamp.id)}
                          >
                            删除
                          </TextAction>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </ScrollArea>
          </div>
        </section>
      ) : null}

      {!loading && tab === 'rules' ? (
        <section className="panel">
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

            <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
              <table className="trada-data-table trada-data-table--sticky-first-col">
                <DataTableColumnGroup columns={ALIAS_COLUMNS} stickyFirstColumn />
                <thead>
                  <tr>
                    <th>匹配关键字</th>
                    <th>归类性质</th>
                    <th className="pacta-actions-col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.warehouseAliases.length === 0 ? (
                    <TableEmptyState colSpan={ALIAS_COLUMNS.length} title="暂无大仓别名规则" />
                  ) : rules.warehouseAliases.map((rule) => (
                    <tr key={rule.id} className="pacta-row">
                      <td className="pacta-cell-primary">{rule.alias}</td>
                      <td>
                        {rule.warehouseKind === 'xsy_port_warehouse'
                          ? '星双耀港口大仓'
                          : rule.warehouseKind === 'supplier_factory'
                            ? '上游工厂'
                            : '其他仓库'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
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
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>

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
        </section>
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

            <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
              <table className="trada-data-table trada-data-table--sticky-first-col">
                <DataTableColumnGroup columns={AUDIT_COLUMNS} stickyFirstColumn />
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>操作人</th>
                    <th>动作</th>
                    <th>对象</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.length === 0 ? (
                    <TableEmptyState colSpan={AUDIT_COLUMNS.length} title="暂无审计日志" />
                  ) : auditLogs.map((log) => (
                    <tr key={log.id} className="pacta-row">
                      <td className="pacta-cell-secondary">{log.createdAt.slice(0, 19).replace('T', ' ')}</td>
                      <td>{log.actorAuthUserId}</td>
                      <td className="pacta-cell-primary">{log.action}</td>
                      <td className="pacta-row-code">
                        {log.targetType}:{log.targetId.slice(0, 12)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
          </div>
        </Panel>
      ) : null}
    </WorkspaceTabsPage>
  )
}
