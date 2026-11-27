import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Plus, RotateCcw } from 'lucide-react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { TableEmptyState, TableToolbar } from '@trada/ui/table'
import {
  assignAccountRoleTemplate,
  createRoleTemplate,
  deleteRoleTemplate,
  listAccounts,
  listRoleTemplates,
  requestErrorMessage,
  updateRoleTemplate,
  type AccountWithGrants,
  type RoleTemplate,
  type RoleTemplateModuleRoles,
} from '../api'
import { emitPassAuthToast } from '../components/toastEvents'
import { MODULE_ROLE_OPTIONS, defaultModuleRole, moduleRoleLabel, roleTemplateRoleForModule } from './orgRoleModel'
import {
  BUSINESS_APPS,
  SOFTWARE_CATEGORIES,
  accountDisplayName,
  templateOverrideSummary,
} from './passAuthModel'

type RoleViewMode = 'matrix' | 'reconcile'

interface RoleTemplatesViewProps {
  onOpenMemberDrawer: (accountId: string) => void
}

export function RoleTemplatesView({ onOpenMemberDrawer }: RoleTemplatesViewProps) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const [mode, setMode] = useState<RoleViewMode>('matrix')
  const [templates, setTemplates] = useState<RoleTemplate[]>([])
  const [accounts, setAccounts] = useState<AccountWithGrants[]>([])
  const [loading, setLoading] = useState(true)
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
  const [draftModuleRoles, setDraftModuleRoles] = useState<RoleTemplateModuleRoles>({})
  const [saving, setSaving] = useState(false)

  const loadData = useCallback(async () => {
    setError('')
    try {
      const [tplRes, accRes] = await Promise.all([listRoleTemplates(), listAccounts()])
      setTemplates(tplRes.templates)
      setAccounts(accRes.accounts)
    } catch (err) {
      setError(requestErrorMessage(err, '无法加载岗位角色数据'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const templateById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])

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
    setDraftModuleRoles({})
    setModalOpen(true)
  }

  function openEditModal(tpl: RoleTemplate) {
    setEditingTemplate(tpl)
    setDraftName(tpl.name)
    setDraftDescription(tpl.description)
    setDraftModuleKeys([...tpl.moduleKeys])
    setDraftModuleRoles({ ...tpl.moduleRoles })
    setModalOpen(true)
  }

  function toggleDraftModule(key: ModuleKey, checked: boolean) {
    if (checked) {
      setDraftModuleKeys((prev) => (prev.includes(key) ? prev : [...prev, key]))
      const defRole = defaultModuleRole(key)
      if (defRole && !roleTemplateRoleForModule(draftModuleRoles, key)) {
        setDraftModuleRoles((prev) => ({ ...prev, [key]: defRole }))
      }
    } else {
      setDraftModuleKeys((prev) => prev.filter((k) => k !== key))
      setDraftModuleRoles((prev) => {
        const next = { ...prev }
        delete next[key as keyof RoleTemplateModuleRoles]
        return next
      })
    }
  }

  async function handleSaveTemplate() {
    if (!draftName.trim()) return
    setSaving(true)
    try {
      const payload = {
        name: draftName.trim(),
        description: draftDescription.trim(),
        moduleKeys: draftModuleKeys,
        moduleRoles: draftModuleRoles,
      }
      if (editingTemplate) {
        await updateRoleTemplate(editingTemplate.id, payload)
        emitPassAuthToast(`已更新岗位模板「${payload.name}」`)
      } else {
        await createRoleTemplate(payload)
        emitPassAuthToast(`已创建岗位模板「${payload.name}」`)
      }
      setModalOpen(false)
      await loadData()
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '保存岗位模板失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteTemplate(tpl: RoleTemplate) {
    const ok = await confirm({
      title: `删除岗位模板「${tpl.name}」`,
      message: '删除后，已绑定该岗位的成员将转为「按人单配」，其已开通的软件权限不会被撤销。',
      confirmLabel: '确认删除',
      confirmVariant: 'danger',
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteRoleTemplate(tpl.id)
      setModalOpen(false)
      emitPassAuthToast(`已删除岗位模板「${tpl.name}」`)
      await loadData()
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '删除岗位模板失败'), 'error')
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
      emitPassAuthToast(`已将 ${accountDisplayName(acc)} 对齐至岗位模板`)
    } catch (err) {
      emitPassAuthToast(requestErrorMessage(err, '对齐岗位模板失败'), 'error')
    } finally {
      setSyncingAccountId(null)
    }
  }

  return (
    <Page className="pa-page" title="岗位角色">
      <div className="pa-view-topbar">
        <SegmentedControl
          ariaLabel="岗位角色视图"
          options={[
            { value: 'matrix', label: '岗位权限矩阵' },
            { value: 'reconcile', label: `绑定成员对账（${boundAccounts.length}）` },
          ]}
          value={mode}
          onChange={(next) => setMode(next as RoleViewMode)}
        />
        <div className="pa-view-topbar__right">
          <HelpTip
            content="将岗位模板分配给成员时，PassAuth 自动开通对应业务软件并同步软件内角色；后续可在成员抽屉按人微调。平台管理员始终继承全部软件管理员权限。"
            label="同步规则"
            triggerText="同步规则"
          />
          <Button icon={<Plus aria-hidden="true" size={15} />} variant="primary" onClick={openCreateModal}>
            新建岗位模板
          </Button>
        </div>
      </div>

      {loading ? (
        <LoadingState message="正在加载岗位角色..." />
      ) : error ? (
        <ErrorState message={error} action={<Button onClick={() => void loadData()}>重试</Button>} />
      ) : mode === 'matrix' ? (
        <div className="pa-table-surface">
          <ScrollArea className="pa-table-scroll">
            <table aria-label="岗位权限矩阵" className="data-table trada-data-table--sticky-first-col pa-matrix-table">
              <thead>
                <tr>
                  <th scope="col" className="pa-matrix-app-col">业务软件</th>
                  {templates.map((tpl) => {
                    const stat = templateStats.get(tpl.id) ?? { bound: 0, overrides: 0 }
                    return (
                      <th key={tpl.id} scope="col" className="pa-matrix-tpl-col">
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
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {templates.length === 0 ? (
                  <TableEmptyState colSpan={1} message="尚未创建任何岗位模板，点击右上角「新建岗位模板」开始配置。" />
                ) : (
                  SOFTWARE_CATEGORIES.map((category) => {
                    const apps = BUSINESS_APPS.filter((a) => a.category === category)
                    return (
                      <Fragment key={category}>
                        <tr className="pa-matrix-group-row">
                          <td colSpan={1 + templates.length}>{category}</td>
                        </tr>
                        {apps.map((app) => (
                          <tr key={app.key}>
                            <td className="pa-matrix-app-cell">
                              <strong>{app.label}</strong>
                              <span className="pa-hairline-row__cn">{app.cn}</span>
                            </td>
                            {templates.map((tpl) => {
                              const included = tpl.moduleKeys.includes(app.key)
                              if (!included) {
                                return (
                                  <td key={tpl.id} className="pa-matrix-cell pa-matrix-cell--empty">
                                    —
                                  </td>
                                )
                              }
                              const roleVal = roleTemplateRoleForModule(tpl.moduleRoles, app.key)
                              const roleText = moduleRoleLabel(app.key, roleVal)
                              return (
                                <td key={tpl.id} className="pa-matrix-cell">
                                  {roleText ? (
                                    <span className={`pa-matrix-badge${roleVal === 'admin' || roleVal === 'finance' ? ' pa-matrix-badge--strong' : ''}`}>
                                      {roleText}
                                    </span>
                                  ) : (
                                    <span className="pa-matrix-check">
                                      <Check aria-hidden="true" size={13} /> 开通
                                    </span>
                                  )}
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </Fragment>
                    )
                  })
                )}
              </tbody>
            </table>
          </ScrollArea>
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
              allLabel="全部岗位模板"
              label="岗位模板"
              options={templates.map((t) => ({ value: t.id, label: t.name }))}
              selectedValues={selectedTemplateFilter ? [selectedTemplateFilter] : []}
              onSelectedValuesChange={(values) => setSelectedTemplateFilter(values[0] ?? '')}
            />
            <Checkbox checked={onlyOverrides} size="compact" onCheckedChange={setOnlyOverrides}>
              <span>仅看含个人微调</span>
            </Checkbox>
          </TableToolbar>

          <div className="pa-table-surface">
            <ScrollArea className="pa-table-scroll">
              <table aria-label="绑定成员对账" className="data-table trada-data-table--sticky-first-col pa-directory-table">
                <thead>
                  <tr>
                    <th scope="col">成员</th>
                    <th scope="col">绑定岗位</th>
                    <th scope="col">微调差异明细</th>
                    <th scope="col">状态</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBoundAccounts.length === 0 ? (
                    <TableEmptyState colSpan={5} message="没有符合条件的已绑定成员。" />
                  ) : (
                    filteredBoundAccounts.map((acc) => {
                      const tpl = acc.roleTemplateId ? templateById.get(acc.roleTemplateId) ?? null : null
                      const diff = templateOverrideSummary(acc, tpl)
                      return (
                        <tr key={acc.id} className="pa-directory-row">
                          <td className="pa-cell-member">
                            <div className="pa-member-inline">
                              <strong className="pa-member-inline__name">{accountDisplayName(acc)}</strong>
                              <span className="pa-member-inline__user">@{acc.username}</span>
                            </div>
                          </td>
                          <td>{tpl?.name ?? '—'}</td>
                          <td>
                            {diff.count === 0 ? (
                              <span className="pa-muted-text">与模板完全一致</span>
                            ) : (
                              <span className="pa-override-tag">{diff.items.join('，')}</span>
                            )}
                          </td>
                          <td>
                            <StatusBadge indicator="dot" tone={acc.status === 'active' ? 'ok' : 'neutral'}>
                              {acc.status === 'active' ? '启用' : '已停用'}
                            </StatusBadge>
                          </td>
                          <td className="pa-cell-actions">
                            <div className="pa-row-actions">
                              {diff.count > 0 && acc.status === 'active' ? (
                                <TextAction
                                  disabled={syncingAccountId === acc.id}
                                  icon={<RotateCcw aria-hidden="true" size={13} />}
                                  onClick={() => void handleRealignAccount(acc)}
                                >
                                  对齐模板
                                </TextAction>
                              ) : null}
                              <TextAction onClick={() => onOpenMemberDrawer(acc.id)}>权限</TextAction>
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </ScrollArea>
          </div>
        </>
      )}

      <Modal
        open={modalOpen}
        title={editingTemplate ? `编辑岗位模板：${editingTemplate.name}` : '新建岗位模板'}
        onClose={() => setModalOpen(false)}
      >
        <div className="stack">
          <div className="pa-form-grid">
            <Field
              label="岗位名称"
              placeholder="如：销售主管、履约制单专员"
              value={draftName}
              onChange={setDraftName}
            />
            <Field
              label="岗位说明（可选）"
              placeholder="简要说明适用职责"
              value={draftDescription}
              onChange={setDraftDescription}
            />
          </div>

          <div className="pa-drawer-subpanel__label">包含的业务软件与默认角色（已选 {draftModuleKeys.length}/{BUSINESS_APPS.length}）</div>
          <div className="pa-hairline-list">
            {BUSINESS_APPS.map((app) => {
              const checked = draftModuleKeys.includes(app.key)
              const roleOptions = MODULE_ROLE_OPTIONS[app.key]
              const currentRole = roleTemplateRoleForModule(draftModuleRoles, app.key) ?? defaultModuleRole(app.key) ?? ''
              return (
                <div key={app.key} className="pa-tpl-app-row">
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
                  {checked && roleOptions ? (
                    <ChoiceSelectControl
                      label={`${app.label} 默认角色`}
                      options={roleOptions}
                      selectedValues={currentRole ? [currentRole] : []}
                      showEmptyOption={false}
                      sortOptions={false}
                      onSelectedValuesChange={(values) => {
                        if (values[0]) {
                          setDraftModuleRoles((prev) => ({ ...prev, [app.key]: values[0] }))
                        }
                      }}
                    />
                  ) : checked ? (
                    <span className="pa-muted-text">默认开通全功能</span>
                  ) : null}
                </div>
              )
            })}
          </div>

          <ModalActions>
            {editingTemplate ? (
              <Button variant="danger" onClick={() => void handleDeleteTemplate(editingTemplate)}>
                删除模板
              </Button>
            ) : null}
            <Button onClick={() => setModalOpen(false)}>取消</Button>
            <Button
              disabled={!draftName.trim()}
              loading={saving}
              variant="primary"
              onClick={() => void handleSaveTemplate()}
            >
              保存模板
            </Button>
          </ModalActions>
        </div>
      </Modal>

      {confirmDialog}
    </Page>
  )
}
