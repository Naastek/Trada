import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Plus, RotateCcw } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { RowActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus, StatusBadge } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import {
  assignAccountRoleTemplate,
  createRoleTemplate,
  deleteRoleTemplate,
  getPermissionCatalogs,
  listAccounts,
  listRoleTemplates,
  requestErrorMessage,
  updateRoleTemplate,
  type AccountWithGrants,
  type AppPermissionCatalogEntry,
  type RoleTemplate,
  type RoleTemplateModulePermissions,
} from '../api'
import { GranularPermissionChecklist } from '../components/GranularPermissionChecklist'
import { emitPassAuthToast } from '../components/toastEvents'
import { useAutoRefresh } from '../components/useAutoRefresh'
import {
  platformAccountsCache,
  platformPermissionCatalogsCache,
  platformRoleTemplatesCache,
} from '../dataCache'
import {
  BUSINESS_APPS,
  accountDisplayName,
  templateOverrideSummary,
} from './passAuthModel'

type RoleViewMode = 'matrix' | 'reconcile'

interface RoleTemplatesViewProps {
  onOpenMemberDrawer: (accountId: string) => void
}

function summarizeTemplateAppPermissions(
  tpl: RoleTemplate,
  moduleKey: ModuleKey,
  catalogEntry: AppPermissionCatalogEntry | undefined,
): { label: string; strong: boolean; tooltip: string } {
  const configured = tpl.modulePermissions?.[moduleKey]
  const catalog = catalogEntry?.catalog ?? []
  const nonAdminItems = catalog.filter((item) => !item.adminOnly)
  const labelByKey = new Map(catalog.map((item) => [item.key, item.label]))

  if (!configured) {
    return {
      label: '默认权限',
      strong: false,
      tooltip: '未单独勾选细分权限，应用时按该软件默认权限生效',
    }
  }

  const validKeys = catalog.length > 0 ? configured.filter((key) => labelByKey.has(key)) : configured
  const total = nonAdminItems.length || catalog.length
  const labels = validKeys.map((key) => labelByKey.get(key) ?? key)
  const tooltip = labels.length > 0 ? labels.join('、') : '未勾选任何细分权限'

  if (total > 0 && validKeys.length >= total) {
    return { label: `全功能（${validKeys.length} 项）`, strong: true, tooltip }
  }
  if (validKeys.length === 0) {
    return { label: '仅访问（0 项）', strong: false, tooltip }
  }
  return {
    label: total > 0 ? `已选 ${validKeys.length}/${total} 项` : `已选 ${validKeys.length} 项`,
    strong: false,
    tooltip,
  }
}

export function RoleTemplatesView({ onOpenMemberDrawer }: RoleTemplatesViewProps) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const initialTemplates = platformRoleTemplatesCache.read()
  const initialAccounts = platformAccountsCache.read()
  const initialCatalogs = platformPermissionCatalogsCache.read()
  const [mode, setMode] = useState<RoleViewMode>('matrix')
  const [templates, setTemplates] = useState<RoleTemplate[]>(() => initialTemplates ?? [])
  const [accounts, setAccounts] = useState<AccountWithGrants[]>(() => initialAccounts ?? [])
  const [catalogs, setCatalogs] = useState<AppPermissionCatalogEntry[]>(() => initialCatalogs ?? [])
  const [loading, setLoading] = useState(() => !(initialTemplates && initialAccounts))
  const [error, setError] = useState('')

  // Reconcile filters
  const [selectedTemplateFilter, setSelectedTemplateFilter] = useState<string>('')
  const [onlyOverrides, setOnlyOverrides] = useState(false)
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null)

  // Modal state
  const [editingTemplate, setEditingTemplate] = useState<RoleTemplate | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftModuleKeys, setDraftModuleKeys] = useState<ModuleKey[]>([])
  const [draftModulePermissions, setDraftModulePermissions] = useState<RoleTemplateModulePermissions>({})
  const [expandedDraftApp, setExpandedDraftApp] = useState<ModuleKey | null>(null)
  const [saving, setSaving] = useState(false)

  const loadData = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    const hasCached = Boolean(platformRoleTemplatesCache.read() && platformAccountsCache.read())
    if (!silent && !hasCached) setError('')
    try {
      const [tplRes, accRes, catRes] = await Promise.all([
        listRoleTemplates(),
        listAccounts(),
        getPermissionCatalogs().catch(() => ({ catalogs: [] as AppPermissionCatalogEntry[] })),
      ])
      platformRoleTemplatesCache.write(tplRes.templates)
      platformAccountsCache.write(accRes.accounts)
      platformPermissionCatalogsCache.write(catRes.catalogs)
      setTemplates(tplRes.templates)
      setAccounts(accRes.accounts)
      setCatalogs(catRes.catalogs)
      if (!silent) setError('')
    } catch (err) {
      if (!silent && !hasCached) {
        setError(requestErrorMessage(err, '无法加载人员角色数据'))
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useAutoRefresh({
    enabled: !loading && !modalOpen && !saving,
    onRefresh: () => loadData({ silent: true }),
  })

  const templateById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])
  const catalogByModule = useMemo(
    () => new Map(catalogs.map((entry) => [entry.moduleKey, entry])),
    [catalogs],
  )

  const boundAccounts = useMemo(
    () => accounts.filter((acc) => !acc.isPlatformAdmin && Boolean(acc.roleTemplateId)),
    [accounts],
  )

  const templateStats = useMemo(() => {
    const map = new Map<string, { bound: number; overrides: number }>()
    for (const tpl of templates) {
      map.set(tpl.id, { bound: 0, overrides: 0 })
    }
    for (const acc of boundAccounts) {
      if (!acc.roleTemplateId) continue
      const entry = map.get(acc.roleTemplateId)
      if (!entry) continue
      entry.bound += 1
      const tpl = templateById.get(acc.roleTemplateId) ?? null
      if (templateOverrideSummary(acc, tpl).count > 0) {
        entry.overrides += 1
      }
    }
    return map
  }, [templates, boundAccounts, templateById])

  const filteredBoundAccounts = useMemo(() => {
    return boundAccounts.filter((acc) => {
      if (selectedTemplateFilter && acc.roleTemplateId !== selectedTemplateFilter) return false
      if (onlyOverrides) {
        const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
        if (templateOverrideSummary(acc, tpl).count === 0) return false
      }
      return true
    })
  }, [boundAccounts, selectedTemplateFilter, onlyOverrides, templateById])

  function openCreateModal() {
    setEditingTemplate(null)
    setDraftName('')
    setDraftDescription('')
    setDraftModuleKeys([])
    setDraftModulePermissions({})
    setExpandedDraftApp(null)
    setModalOpen(true)
  }

  function openEditModal(tpl: RoleTemplate) {
    setEditingTemplate(tpl)
    setDraftName(tpl.name)
    setDraftDescription(tpl.description)
    setDraftModuleKeys([...tpl.moduleKeys])
    const initialPermissions: RoleTemplateModulePermissions = {}
    for (const key of tpl.moduleKeys) {
      if (tpl.modulePermissions?.[key]) {
        initialPermissions[key] = [...tpl.modulePermissions[key]!]
      } else {
        const cat = catalogByModule.get(key)
        if (cat?.available && Array.isArray(cat.defaultPermissionKeys)) {
          initialPermissions[key] = [...cat.defaultPermissionKeys]
        }
      }
    }
    setDraftModulePermissions(initialPermissions)
    setExpandedDraftApp(tpl.moduleKeys[0] ?? null)
    setModalOpen(true)
  }

  function toggleDraftModule(key: ModuleKey, checked: boolean) {
    if (checked) {
      setDraftModuleKeys((prev) => (prev.includes(key) ? prev : [...prev, key]))
      setDraftModulePermissions((prev) => {
        if (prev[key] !== undefined) return prev
        const cat = catalogByModule.get(key)
        return {
          ...prev,
          [key]: cat?.available && Array.isArray(cat.defaultPermissionKeys) ? [...cat.defaultPermissionKeys] : [],
        }
      })
      setExpandedDraftApp(key)
    } else {
      setDraftModuleKeys((prev) => prev.filter((k) => k !== key))
      setDraftModulePermissions((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      setExpandedDraftApp((cur) => (cur === key ? null : cur))
    }
  }

  async function handleSaveTemplate() {
    if (!draftName.trim()) return
    setSaving(true)
    try {
      const modulePermissions: RoleTemplateModulePermissions = {}
      for (const key of draftModuleKeys) {
        if (draftModulePermissions[key] !== undefined) {
          modulePermissions[key] = draftModulePermissions[key]
        }
      }
      const payload = {
        name: draftName.trim(),
        description: draftDescription.trim(),
        moduleKeys: draftModuleKeys,
        modulePermissions,
      }
      if (editingTemplate) {
        await updateRoleTemplate(editingTemplate.id, payload)
        emitPassAuthToast(`已更新人员角色「${payload.name}」`, 'success')
      } else {
        await createRoleTemplate(payload)
        emitPassAuthToast(`已创建人员角色「${payload.name}」`, 'success')
      }
      setModalOpen(false)
      await loadData()
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '保存人员角色失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteTemplate(tpl: RoleTemplate) {
    const ok = await confirm({
      title: `删除人员角色「${tpl.name}」`,
      message: '删除后，已绑定该角色的成员将转为「按人单配」，其已开通的软件与细分权限不会被撤销。',
      confirmLabel: '确认删除',
      confirmVariant: 'danger',
      confirmMode: 'hold',
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteRoleTemplate(tpl.id)
      setModalOpen(false)
      emitPassAuthToast(`已删除人员角色「${tpl.name}」`, 'success')
      await loadData()
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '删除人员角色失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  async function handleRealignAccount(acc: AccountWithGrants) {
    if (!acc.roleTemplateId) return
    setSyncingAccountId(acc.id)
    try {
      await assignAccountRoleTemplate(acc.id, acc.roleTemplateId, true)
      await loadData()
      emitPassAuthToast(`已将 ${accountDisplayName(acc)} 对齐至人员角色`, 'success')
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '对齐人员角色失败'), 'error')
    } finally {
      setSyncingAccountId(null)
    }
  }

  return (
    <Page className="pa-page" title="人员角色">
      <div className="pa-view-topbar">
        <SegmentedControl
          ariaLabel="人员角色视图"
          options={[
            { value: 'matrix', label: '角色权限矩阵' },
            { value: 'reconcile', label: `绑定成员对账（${boundAccounts.length}）` },
          ]}
          value={mode}
          onChange={(next) => setMode(next as RoleViewMode)}
        />
        <div className="pa-view-topbar__right">
          <HelpTip
            content="人员角色直接定义各软件的细分权限勾选项，不再区分软件内角色。绑定成员时自动开通对应软件并同步细分权限；系统管理员始终拥有全部权限。"
            label="同步规则"
            triggerText="同步规则"
          />
          <Button icon={<Plus aria-hidden="true" size={15} />} variant="primary" onClick={openCreateModal}>
            新建人员角色
          </Button>
        </div>
      </div>

      {loading ? (
        <LoadingState message="正在加载人员角色..." />
      ) : error ? (
        <ErrorState message={error} action={<Button onClick={() => void loadData()}>重试</Button>} />
      ) : mode === 'matrix' ? (
        <div className="pa-table-surface">
          <DataTable
            ariaLabel="人员角色权限矩阵"
            columns={[
              {
                key: 'app',
                title: '业务软件',
                width: 'identity',
                headerCellProps: { className: 'pa-matrix-app-col' },
                getCellProps: () => ({ className: 'pa-matrix-app-cell' }),
                render: (app: (typeof BUSINESS_APPS)[number]) => (
                  <>
                    <strong>{app.label}</strong>
                    <span className="pa-hairline-row__cn">{app.cn}</span>
                  </>
                ),
              },
              ...templates.map((tpl): DataTableColumn<(typeof BUSINESS_APPS)[number]> => {
                const stat = templateStats.get(tpl.id) ?? { bound: 0, overrides: 0 }
                return {
                  key: tpl.id,
                  title: tpl.name,
                  width: 'content',
                  headerCellProps: { className: 'pa-matrix-tpl-col' },
                  titleContent: (
                    <div className="pa-matrix-th">
                      <div className="pa-matrix-th__top">
                        <strong>{tpl.name}</strong>
                        <TextAction onClick={() => openEditModal(tpl)}>编辑</TextAction>
                      </div>
                      <div className="pa-matrix-th__meta">
                        <button
                          className="pa-link-subtle"
                          type="button"
                          onClick={() => {
                            setSelectedTemplateFilter(tpl.id)
                            setOnlyOverrides(false)
                            setMode('reconcile')
                          }}
                        >
                          {stat.bound} 人绑定{stat.overrides > 0 ? `（${stat.overrides} 微调）` : ''}
                        </button>
                        <span className="pa-muted-text">{tpl.moduleKeys.length} 款</span>
                      </div>
                    </div>
                  ),
                  getCellProps: (app) => {
                    const included = tpl.moduleKeys.includes(app.key)
                    if (!included) return { className: 'pa-matrix-cell pa-matrix-cell--empty' }
                    const summary = summarizeTemplateAppPermissions(tpl, app.key, catalogByModule.get(app.key))
                    return { className: 'pa-matrix-cell', title: summary.tooltip }
                  },
                  render: (app) => {
                    const included = tpl.moduleKeys.includes(app.key)
                    if (!included) return '—'
                    const summary = summarizeTemplateAppPermissions(tpl, app.key, catalogByModule.get(app.key))
                    return (
                      <MicroStatus tone={summary.strong ? 'ok' : 'info'}>
                        {summary.label}
                      </MicroStatus>
                    )
                  },
                }
              }),
            ]}
            emptyMessage="尚未创建任何人员角色，点击右上角「新建人员角色」开始配置。"
            rowGroupPath={(app) => [{ key: app.category, label: app.category }]}
            rowKey={(app) => app.key}
            rows={templates.length === 0 ? [] : BUSINESS_APPS}
            stickyFirstColumn
            tableClassName="pa-matrix-table"
            tableId="platform.role_template_matrix"
            viewMode="compact"
            viewProtection={{ lockGrouping: true }}
            viewportClassName="pa-table-scroll"
          />
        </div>
      ) : (
        <>
          <TableToolbar
            summary={`共 ${filteredBoundAccounts.length} 人`}
            onReset={selectedTemplateFilter || onlyOverrides ? () => {
              setSelectedTemplateFilter('')
              setOnlyOverrides(false)
            } : undefined}
          >
            <ChoiceSelectControl
              allLabel="全部人员角色"
              label="人员角色"
              options={templates.map((t) => ({ value: t.id, label: t.name }))}
              selectedValues={selectedTemplateFilter ? [selectedTemplateFilter] : []}
              onSelectedValuesChange={(values) => setSelectedTemplateFilter(values[0] ?? '')}
            />
            <Checkbox checked={onlyOverrides} size="compact" onCheckedChange={setOnlyOverrides}>
              <span>仅看含个人微调</span>
            </Checkbox>
          </TableToolbar>

          <div className="pa-table-surface">
            <DataTable
              ariaLabel="绑定成员对账"
              tableId="platform.role_template_reconcile"
              viewMode="compact"
              columns={[
                {
                  key: 'member',
                  title: '成员',
                  width: 'identity',
                  required: true,
                  getValue: (acc) => `${accountDisplayName(acc)} @${acc.username}`,
                  getCellProps: () => ({ className: 'pa-cell-member' }),
                  render: (acc) => (
                    <div className="pa-member-inline">
                      <strong className="pa-member-inline__name">{accountDisplayName(acc)}</strong>
                      <span className="pa-member-inline__user">@{acc.username}</span>
                    </div>
                  ),
                },
                {
                  key: 'role',
                  title: '绑定角色',
                  width: 'content',
                  render: (acc) => {
                    const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                    return tpl?.name ?? '—'
                  },
                },
                {
                  key: 'overrides',
                  title: '微调差异明细',
                  width: 'wide-content',
                  render: (acc) => {
                    const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                    const diff = templateOverrideSummary(acc, tpl)
                    return diff.count === 0 ? (
                      <span className="pa-muted-text">与角色完全一致</span>
                    ) : (
                      <span className="pa-override-tag">{diff.items.join('，')}</span>
                    )
                  },
                },
                {
                  key: 'status',
                  title: '状态',
                  width: 'status',
                  filterType: 'enum',
                  getValue: (acc) => (acc.status === 'disabled' ? '已停用' : acc.mustChangePassword ? '待改密' : '启用'),
                  render: (acc) => (
                    <StatusBadge tone={acc.status === 'disabled' ? 'neutral' : acc.mustChangePassword ? 'warning' : 'ok'}>
                      {acc.status === 'disabled' ? '已停用' : acc.mustChangePassword ? '待改密' : '启用'}
                    </StatusBadge>
                  ),
                },
                {
                  key: 'actions',
                  title: '操作',
                  width: 'actions',
                  getCellProps: () => ({ className: 'pa-cell-actions' }),
                  render: (acc) => {
                    const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                    const diff = templateOverrideSummary(acc, tpl)
                    return (
                      <RowActions className="pa-row-actions" revealOnHover>
                        {diff.count > 0 && acc.status === 'active' ? (
                          <TextAction
                            disabled={syncingAccountId === acc.id}
                            icon={<RotateCcw aria-hidden="true" size={13} />}
                            onClick={() => void handleRealignAccount(acc)}
                          >
                            对齐角色
                          </TextAction>
                        ) : null}
                        <TextAction muted onClick={() => onOpenMemberDrawer(acc.id)}>权限</TextAction>
                      </RowActions>
                    )
                  },
                },
              ]}
              emptyMessage="没有符合条件的已绑定成员。"
              rowClassName={() => 'pa-directory-row'}
              rowKey={(acc) => acc.id}
              rows={filteredBoundAccounts}
              stickyFirstColumn
              tableClassName="pa-directory-table"
              viewportClassName="pa-table-scroll"
            />
          </div>
        </>
      )}

      <Modal
        className="pa-role-modal"
        mobilePresentation="sheet"
        open={modalOpen}
        title={editingTemplate ? `编辑人员角色：${editingTemplate.name}` : '新建人员角色'}
        onClose={() => setModalOpen(false)}
      >
        <div className="stack">
          <div className="pa-form-grid">
            <Field
              label="角色名称"
              placeholder="如：老板、财务、业务销售、销售助理"
              value={draftName}
              onChange={setDraftName}
            />
            <Field
              label="角色说明（可选）"
              placeholder="简要说明适用职责"
              value={draftDescription}
              onChange={setDraftDescription}
            />
          </div>

          <div className="pa-drawer-subpanel__label">
            包含的业务软件与细分权限（已选 {draftModuleKeys.length}/{BUSINESS_APPS.length}）
          </div>
          <div className="pa-hairline-list">
            {BUSINESS_APPS.map((app) => {
              const checked = draftModuleKeys.includes(app.key)
              const expanded = checked && expandedDraftApp === app.key
              const catalogEntry = catalogByModule.get(app.key)
              const catalogItems = Array.isArray(catalogEntry?.catalog) ? catalogEntry.catalog : []
              const defaultKeys = Array.isArray(catalogEntry?.defaultPermissionKeys) ? catalogEntry.defaultPermissionKeys : []
              const hasCatalog = Boolean(catalogEntry?.available && catalogItems.length > 0)
              const selectedKeys = draftModulePermissions[app.key] ?? defaultKeys
              const nonAdminCount = catalogItems.filter((item) => !item.adminOnly).length
              const selectedCount = catalogItems.length > 0
                ? selectedKeys.filter((key) => catalogItems.some((item) => item.key === key)).length
                : selectedKeys.length

              return (
                <div key={app.key} className="pa-tpl-app-row">
                  <div className="pa-tpl-app-row__head">
                    <Checkbox
                      checked={checked}
                      size="compact"
                      onCheckedChange={(next) => toggleDraftModule(app.key, next)}
                    >
                      <span className="pa-hairline-row__app">
                        <strong>{app.label}</strong>
                        <span className="pa-hairline-row__cn">{app.cn}</span>
                      </span>
                    </Checkbox>
                    <span className="pa-tpl-app-row__summary">
                      {!checked
                        ? '未启用'
                        : hasCatalog
                          ? `已选 ${selectedCount}/${nonAdminCount || catalogItems.length} 项细分权限`
                          : '已启用'}
                    </span>
                    {checked ? (
                      <button
                        aria-expanded={expanded}
                        aria-label={`展开 ${app.label} 细分权限`}
                        className="pa-hairline-row__chevron"
                        type="button"
                        onClick={() => setExpandedDraftApp((cur) => (cur === app.key ? null : app.key))}
                      >
                        {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    ) : <span />}
                  </div>
                  {expanded ? (
                    <div className="pa-tpl-app-row__body">
                      {hasCatalog ? (
                        <GranularPermissionChecklist
                          catalog={catalogItems}
                          selectedKeys={selectedKeys}
                          onChange={(nextKeys) =>
                            setDraftModulePermissions((prev) => ({ ...prev, [app.key]: nextKeys }))
                          }
                          onResetDefault={() =>
                            setDraftModulePermissions((prev) => ({
                              ...prev,
                              [app.key]: [...defaultKeys],
                            }))
                          }
                        />
                      ) : (
                        <span className="pa-muted-note">
                          {catalogEntry?.error || '暂未获取到该软件的细分权限目录'}
                        </span>
                      )}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <ModalActions>
            {editingTemplate ? (
              <Button variant="danger-subtle" onClick={() => void handleDeleteTemplate(editingTemplate)}>
                删除角色
              </Button>
            ) : null}
            <Button onClick={() => setModalOpen(false)}>取消</Button>
            <Button
              disabled={!draftName.trim()}
              loading={saving}
              variant="primary"
              onClick={() => void handleSaveTemplate()}
            >
              保存角色
            </Button>
          </ModalActions>
        </div>
      </Modal>

      {confirmDialog}
    </Page>
  )
}
