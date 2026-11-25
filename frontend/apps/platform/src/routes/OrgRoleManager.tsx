import { type DragEvent, type FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Briefcase,
  ExternalLink,
  GripVertical,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { SearchField, SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import {
  assignAccountRoleTemplate,
  createRoleTemplate,
  deleteRoleTemplate,
  getOrgTree,
  requestErrorMessage,
  setAccountManager,
  updateRoleTemplate,
  type OrgTreeAccount,
  type RoleTemplate,
  type RoleTemplateModuleRoles,
  type RoleTemplateSyncResult,
} from '../api'
import { dispatchToast } from '../components/toastEvents'
import { OrgChartCanvas, type CanvasNotice } from './OrgChartCanvas'
import {
  buildOrgForest,
  canAssignManager,
  defaultModuleRole,
  isAccountPlacedInOrgTree,
  MODULE_ROLE_OPTIONS,
  moduleRoleLabel,
  partitionOrgAccounts,
  recomputeOrgAccountCounts,
  roleTemplateRoleForModule,
} from './orgRoleModel'

type OrgRoleTab = 'tree' | 'templates'

const POOL_OPTION_VALUE = '__standalone_pool__'
const ROOT_OPTION_VALUE = '__org_root__'

interface OrgRoleManagerProps {
  onOpenAccountPermissions?: (accountId: string) => void
}

function accountDisplayName(account: { displayName?: string; username: string }) {
  return account.displayName?.trim() || account.username
}

function moduleLabel(moduleKey: ModuleKey) {
  return getTradaApp(moduleKey).label
}

function syncResultSummary(result: RoleTemplateSyncResult): string {
  if (!result.applied) return '已更新岗位模板归属（未改动模块权限）。'
  if (result.skippedForPlatformAdmin) {
    return '已记录岗位模板归属；平台管理员始终保持全模块管理员权限，未做降级同步。'
  }
  const parts: string[] = []
  if (result.enabledModules.length > 0) {
    parts.push(`自动开通 ${result.enabledModules.map(moduleLabel).join('、')}`)
  }
  if (result.syncedRoles.length > 0) {
    parts.push(
      `同步角色：${result.syncedRoles
        .map((item) => `${moduleLabel(item.moduleKey)}（${moduleRoleLabel(item.moduleKey, item.role) ?? item.role}）`)
        .join('、')}`,
    )
  }
  if (parts.length === 0 && result.warnings.length === 0) {
    return '岗位模板已应用，账号权限与模板一致。'
  }
  if (result.warnings.length > 0) {
    const warningText = result.warnings.map((w) => `${moduleLabel(w.moduleKey)}：${w.message}`).join('；')
    return `${parts.length > 0 ? `${parts.join('；')}。` : ''}部分模块暂未同步：${warningText}`
  }
  return `岗位模板已同步：${parts.join('；')}。`
}

interface RoleTemplateEditorModalProps {
  open: boolean
  editingTemplate: RoleTemplate | null
  onClose: () => void
  onSaved: (template: RoleTemplate, isEdit: boolean) => void
}

function RoleTemplateEditorModal({ open, editingTemplate, onClose, onSaved }: RoleTemplateEditorModalProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedModules, setSelectedModules] = useState<Set<ModuleKey>>(() => new Set())
  const [moduleRoles, setModuleRoles] = useState<RoleTemplateModuleRoles>({})
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    if (editingTemplate) {
      setName(editingTemplate.name)
      setDescription(editingTemplate.description)
      setSelectedModules(new Set(editingTemplate.moduleKeys))
      setModuleRoles({ ...editingTemplate.moduleRoles })
    } else {
      setName('')
      setDescription('')
      setSelectedModules(new Set())
      setModuleRoles({})
    }
  }, [editingTemplate, open])

  function toggleModule(moduleKey: ModuleKey, checked: boolean) {
    setSelectedModules((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(moduleKey)
      } else {
        next.delete(moduleKey)
      }
      return next
    })
    setModuleRoles((current) => {
      const next = { ...current }
      if (checked) {
        const fallback = defaultModuleRole(moduleKey)
        if (fallback && !roleTemplateRoleForModule(next, moduleKey)) {
          if (moduleKey === 'formdesk') next.formdesk = fallback as RoleTemplateModuleRoles['formdesk']
          if (moduleKey === 'stoka') next.stoka = fallback as RoleTemplateModuleRoles['stoka']
          if (moduleKey === 'seal') next.seal = fallback as RoleTemplateModuleRoles['seal']
          if (moduleKey === 'richer') next.richer = fallback as RoleTemplateModuleRoles['richer']
        }
      } else {
        if (moduleKey === 'formdesk') delete next.formdesk
        if (moduleKey === 'stoka') delete next.stoka
        if (moduleKey === 'seal') delete next.seal
        if (moduleKey === 'richer') delete next.richer
      }
      return next
    })
  }

  function updateModuleRole(moduleKey: ModuleKey, role: string) {
    setModuleRoles((current) => {
      const next = { ...current }
      if (moduleKey === 'formdesk') next.formdesk = role as RoleTemplateModuleRoles['formdesk']
      if (moduleKey === 'stoka') next.stoka = role as RoleTemplateModuleRoles['stoka']
      if (moduleKey === 'seal') next.seal = role as RoleTemplateModuleRoles['seal']
      if (moduleKey === 'richer') next.richer = role as RoleTemplateModuleRoles['richer']
      return next
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) {
      setError('请填写岗位名称')
      return
    }
    setIsSaving(true)
    setError('')
    const moduleKeys = MODULE_KEYS.filter((key) => selectedModules.has(key))
    try {
      const response = editingTemplate
        ? await updateRoleTemplate(editingTemplate.id, { name: name.trim(), description: description.trim(), moduleKeys, moduleRoles })
        : await createRoleTemplate({ name: name.trim(), description: description.trim(), moduleKeys, moduleRoles })
      onSaved(response.template, Boolean(editingTemplate))
      onClose()
    } catch (requestError) {
      setError(requestErrorMessage(requestError, editingTemplate ? '保存岗位模板失败' : '创建岗位模板失败'))
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={editingTemplate ? `编辑岗位模板 · ${editingTemplate.name}` : '新建跨软件岗位模板'}
      onClose={onClose}
    >
      <form id="role-template-editor-form" className="role-template-editor-form" onSubmit={(event) => void handleSubmit(event)}>
        <p className="summary-copy">
          将岗位模板分配给普通账号时，系统会自动开通勾选的软件并同步对应软件内角色；之后仍可在「用户与权限」按人微调。平台管理员不受普通岗位降级。
        </p>
        <label className="passauth-field">
          岗位名称
          <input
            className="passauth-text-input"
            maxLength={60}
            placeholder="例如：销售主管、外贸业务员、财务专员"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="passauth-field">
          岗位说明（可选）
          <input
            className="passauth-text-input"
            maxLength={200}
            placeholder="说明该岗位的职责范围与默认软件组合"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        <div>
          <div className="panel-title-row" style={{ marginBottom: 8 }}>
            <strong>开通软件与对应业务角色</strong>
            <span className="muted">已选 {selectedModules.size} 个软件</span>
          </div>
          <div className="role-template-module-grid">
            {MODULE_KEYS.map((moduleKey) => {
              const enabled = selectedModules.has(moduleKey)
              const roleOptions = MODULE_ROLE_OPTIONS[moduleKey]
              const currentRole = roleTemplateRoleForModule(moduleRoles, moduleKey) ?? defaultModuleRole(moduleKey) ?? ''
              return (
                <div key={moduleKey} className={`role-template-module-item ${enabled ? 'is-enabled' : ''}`}>
                  <div className="role-template-module-toggle">
                    <span>{moduleLabel(moduleKey)}</span>
                    <Checkbox
                      ariaLabel={`岗位开通 ${moduleLabel(moduleKey)}`}
                      checked={enabled}
                      size="compact"
                      onCheckedChange={(checked) => toggleModule(moduleKey, checked)}
                    />
                  </div>
                  {enabled && roleOptions ? (
                    <SelectField
                      ariaLabel={`${moduleLabel(moduleKey)} 业务角色`}
                      label="软件内角色"
                      options={roleOptions}
                      sortOptions={false}
                      value={currentRole}
                      onChange={(value) => updateModuleRole(moduleKey, value)}
                    />
                  ) : enabled ? (
                    <span className="muted" style={{ fontSize: 12 }}>仅需开通访问授权</span>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>

        {error ? <ErrorState message={error} /> : null}
      </form>
      <ModalActions align="end">
        <Button onClick={onClose}>取消</Button>
        <Button disabled={!name.trim() || isSaving} loading={isSaving} type="submit" form="role-template-editor-form" variant="primary">
          {editingTemplate ? '保存模板' : '创建模板'}
        </Button>
      </ModalActions>
    </Modal>
  )
}

export function OrgRoleManager({ onOpenAccountPermissions }: OrgRoleManagerProps) {
  const [activeTab, setActiveTab] = useState<OrgRoleTab>('tree')
  const [accounts, setAccounts] = useState<OrgTreeAccount[]>([])
  const [templates, setTemplates] = useState<RoleTemplate[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<CanvasNotice | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [showDisabled, setShowDisabled] = useState(false)
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [draggingAccountId, setDraggingAccountId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | 'root' | 'pool' | null>(null)
  const [savingManager, setSavingManager] = useState(false)
  const [savingRoleAssign, setSavingRoleAssign] = useState(false)
  const [selectedTemplateDraft, setSelectedTemplateDraft] = useState<string>('')
  const [applyPermissionsDraft, setApplyPermissionsDraft] = useState(true)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<RoleTemplate | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  const showNotice = useCallback((tone: CanvasNotice['tone'], message: string) => {
    setNotice({ tone, message })
    dispatchToast(message, tone)
  }, [])

  const loadOrgData = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    if (silent) {
      setIsRefreshing(true)
    } else {
      setIsLoading(true)
      setError('')
    }
    try {
      const response = await getOrgTree()
      setAccounts(response.accounts)
      setTemplates(response.templates)
      if (!silent) {
        setError('')
      }
    } catch (requestError) {
      const message = requestErrorMessage(requestError, '无法加载组织架构与岗位模板')
      if (silent) {
        showNotice('error', message)
      } else {
        setError(message)
      }
    } finally {
      if (silent) {
        setIsRefreshing(false)
      } else {
        setIsLoading(false)
      }
    }
  }, [showNotice])

  useEffect(() => {
    void loadOrgData()
  }, [loadOrgData])

  const templateById = useMemo(
    () => new Map(templates.map((template) => [template.id, template])),
    [templates],
  )

  const visibleAccounts = useMemo(
    () => accounts.filter((account) => showDisabled || account.status === 'active'),
    [accounts, showDisabled],
  )

  const { treeAccounts, standaloneAccounts } = useMemo(
    () => partitionOrgAccounts(visibleAccounts),
    [visibleAccounts],
  )

  const forest = useMemo(() => buildOrgForest(treeAccounts), [treeAccounts])

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  )

  useEffect(() => {
    if (!selectedAccount) {
      setSelectedTemplateDraft('')
      setApplyPermissionsDraft(true)
      return
    }
    setSelectedTemplateDraft(selectedAccount.roleTemplateId ?? '')
    setApplyPermissionsDraft(true)
  }, [selectedAccount])

  const normalizedSearch = searchQuery.trim().toLowerCase()

  const summaryItems = useMemo<DynamicSummaryItem[]>(() => {
    const state = isLoading ? 'loading' : error ? 'error' : 'ready'
    const activeAccounts = accounts.filter((account) => account.status === 'active')
    const activePartition = partitionOrgAccounts(activeAccounts)
    const assignedRoleCount = activeAccounts.filter((account) => Boolean(account.roleTemplateId)).length
    return [
      { id: 'org-active-members', label: '启用成员', value: `${activeAccounts.length} 人`, state, active: activeAccounts.length > 0, priority: 1 },
      { id: 'org-in-tree', label: '已入画板架构', value: `${activePartition.treeAccounts.length} 人`, state, active: activePartition.treeAccounts.length > 0, priority: 2 },
      { id: 'org-standalone-pool', label: '独立 / 未入树', value: `${activePartition.standaloneAccounts.length} 人`, state, active: activePartition.standaloneAccounts.length > 0, priority: 3 },
      { id: 'org-role-assigned', label: '已分配岗位', value: `${assignedRoleCount} 人`, state, active: assignedRoleCount > 0, priority: 4 },
    ]
  }, [accounts, error, isLoading])

  async function handleManagerChange(
    targetAccountId: string,
    nextManagerId: string | null,
    options?: { inOrgTree?: boolean },
  ) {
    const target = accounts.find((account) => account.id === targetAccountId)
    if (!target) return

    const nextInOrgTree = nextManagerId ? true : options?.inOrgTree !== false
    const currentPlaced = isAccountPlacedInOrgTree(target, accounts)
    if ((target.managerAccountId ?? null) === nextManagerId && currentPlaced === nextInOrgTree) {
      return
    }

    if (!nextInOrgTree && target.directSubordinateCount > 0) {
      showNotice('error', '该成员仍有直属下属，请先调整其下属的直属上级后再移入独立账号池。')
      return
    }

    if (!canAssignManager(accounts, targetAccountId, nextManagerId)) {
      showNotice('error', '不能将成员拖到自己或自己的下属节点下（禁止循环汇报）。')
      return
    }

    const previousAccounts = accounts
    const optimistic = recomputeOrgAccountCounts(
      accounts.map((account) => {
        if (account.id === targetAccountId) {
          return { ...account, managerAccountId: nextManagerId, inOrgTree: nextInOrgTree }
        }
        if (nextManagerId && account.id === nextManagerId) {
          return { ...account, inOrgTree: true }
        }
        return account
      }),
    )
    setAccounts(optimistic)
    setSavingManager(true)

    try {
      await setAccountManager(targetAccountId, nextManagerId, { inOrgTree: nextInOrgTree })
      if (!nextInOrgTree) {
        showNotice('success', `已将「${accountDisplayName(target)}」移入独立账号池（不占组织顶层，系统权限不变）。`)
      } else if (nextManagerId) {
        const manager = accounts.find((account) => account.id === nextManagerId)
        const managerName = accountDisplayName(manager ?? { username: nextManagerId })
        const adminSuffix = target.isPlatformAdmin ? '（平台管理员权限不受影响）' : ''
        showNotice('success', `已调整「${accountDisplayName(target)}」的直属上级为「${managerName}」${adminSuffix}。`)
      } else {
        showNotice('success', `已将「${accountDisplayName(target)}」设为画板顶层负责人（无直属上级）。`)
      }
      await loadOrgData({ silent: true })
    } catch (requestError) {
      setAccounts(previousAccounts)
      showNotice('error', requestErrorMessage(requestError, '调整组织归属失败'))
    } finally {
      setSavingManager(false)
    }
  }

  async function handleAssignRoleTemplate() {
    if (!selectedAccount) return
    setSavingRoleAssign(true)
    try {
      const nextTemplateId = selectedTemplateDraft || null
      const response = await assignAccountRoleTemplate(selectedAccount.id, nextTemplateId, applyPermissionsDraft)
      setAccounts((current) =>
        current.map((account) =>
          account.id === selectedAccount.id
            ? { ...account, roleTemplateId: nextTemplateId, grants: response.account.grants ?? account.grants }
            : account,
        ),
      )
      showNotice('success', syncResultSummary(response.syncResult))
      await loadOrgData({ silent: true })
    } catch (requestError) {
      showNotice('error', requestErrorMessage(requestError, '岗位分配失败'))
    } finally {
      setSavingRoleAssign(false)
    }
  }

  async function handleDeleteTemplate(template: RoleTemplate) {
    const ok = await confirm({
      title: `删除岗位模板「${template.name}」？`,
      message: template.assignedAccountCount > 0
        ? `当前有 ${template.assignedAccountCount} 名成员绑定了此岗位模板。删除仅解除岗位标签绑定，不会收回这些账号已开通的软件与业务角色。`
        : '删除后不可恢复，确定删除此岗位模板吗？',
      confirmLabel: '删除模板',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await deleteRoleTemplate(template.id)
      showNotice('success', `已删除岗位模板「${template.name}」。`)
      await loadOrgData({ silent: true })
    } catch (requestError) {
      showNotice('error', requestErrorMessage(requestError, '删除岗位模板失败'))
    }
  }

  function handleDragStartAccount(event: DragEvent<HTMLElement>, accountId: string) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', accountId)
    setDraggingAccountId(accountId)
  }

  function handleDragEndAccount() {
    setDraggingAccountId(null)
    setDropTargetId(null)
  }

  function handleNodeDragOver(event: DragEvent<HTMLElement>, candidateManagerId: string) {
    if (!draggingAccountId) return
    const valid = canAssignManager(accounts, draggingAccountId, candidateManagerId)
    event.preventDefault()
    event.dataTransfer.dropEffect = valid ? 'move' : 'none'
    setDropTargetId(candidateManagerId)
  }

  function handleNodeDragLeave(candidateManagerId: string) {
    if (dropTargetId === candidateManagerId) setDropTargetId(null)
  }

  function handleNodeDrop(event: DragEvent<HTMLElement>, candidateManagerId: string) {
    event.preventDefault()
    const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
    setDraggingAccountId(null)
    setDropTargetId(null)
    if (!draggedId || draggedId === candidateManagerId) return
    void handleManagerChange(draggedId, candidateManagerId, { inOrgTree: true })
  }

  function handleRootDragOver(event: DragEvent<HTMLElement>) {
    if (!draggingAccountId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropTargetId('root')
  }

  function handleRootDragLeave() {
    if (dropTargetId === 'root') setDropTargetId(null)
  }

  function handleRootDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
    setDraggingAccountId(null)
    setDropTargetId(null)
    if (!draggedId) return
    void handleManagerChange(draggedId, null, { inOrgTree: true })
  }

  function handlePoolDragOver(event: DragEvent<HTMLElement>) {
    if (!draggingAccountId) return
    const dragged = accounts.find((account) => account.id === draggingAccountId)
    const allowed = !dragged || dragged.directSubordinateCount === 0
    event.preventDefault()
    event.dataTransfer.dropEffect = allowed ? 'move' : 'none'
    setDropTargetId('pool')
  }

  function handlePoolDragLeave() {
    if (dropTargetId === 'pool') setDropTargetId(null)
  }

  function handlePoolDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    const draggedId = draggingAccountId || event.dataTransfer.getData('text/plain')
    setDraggingAccountId(null)
    setDropTargetId(null)
    if (!draggedId) return
    void handleManagerChange(draggedId, null, { inOrgTree: false })
  }

  const selectedAccountPlaced = useMemo(
    () => (selectedAccount ? isAccountPlacedInOrgTree(selectedAccount, accounts) : false),
    [accounts, selectedAccount],
  )

  const selectedPlacementValue = useMemo(() => {
    if (!selectedAccount) return POOL_OPTION_VALUE
    if (selectedAccount.managerAccountId) return selectedAccount.managerAccountId
    return selectedAccountPlaced ? ROOT_OPTION_VALUE : POOL_OPTION_VALUE
  }, [selectedAccount, selectedAccountPlaced])

  const managerSelectOptions = useMemo(() => {
    if (!selectedAccount) return []
    const options: Array<{ value: string; label: string }> = []
    if (selectedAccount.directSubordinateCount === 0) {
      options.push({ value: POOL_OPTION_VALUE, label: '独立账号池（不入汇报树）' })
    }
    options.push({ value: ROOT_OPTION_VALUE, label: '画板顶层负责人（无直属上级）' })
    for (const candidate of accounts) {
      if (candidate.status !== 'active' && candidate.id !== selectedAccount.managerAccountId) continue
      if (!canAssignManager(accounts, selectedAccount.id, candidate.id)) continue
      const candidatePlaced = isAccountPlacedInOrgTree(candidate, accounts)
      options.push({
        value: candidate.id,
        label: `${accountDisplayName(candidate)} (@${candidate.username})${candidatePlaced ? '' : ' · 独立池'}`,
      })
    }
    return options
  }, [accounts, selectedAccount])

  const roleTemplateSelectOptions = useMemo(
    () => [
      { value: '', label: '未绑定岗位模板' },
      ...templates.map((template) => ({ value: template.id, label: template.name })),
    ],
    [templates],
  )

  function handleInspectorPlacementChange(nextValue: string) {
    if (!selectedAccount) return
    if (nextValue === POOL_OPTION_VALUE) {
      void handleManagerChange(selectedAccount.id, null, { inOrgTree: false })
    } else if (nextValue === ROOT_OPTION_VALUE) {
      void handleManagerChange(selectedAccount.id, null, { inOrgTree: true })
    } else {
      void handleManagerChange(selectedAccount.id, nextValue, { inOrgTree: true })
    }
  }

  const draggingHasSubordinates = useMemo(() => {
    if (!draggingAccountId) return false
    const dragged = accounts.find((account) => account.id === draggingAccountId)
    return Boolean(dragged && dragged.directSubordinateCount > 0)
  }, [accounts, draggingAccountId])

  return (
    <Page
      className="manager-screen"
      title="角色与组织"
      action={(
        <div className="admin-header-actions">
          <Button
            icon={<RefreshCw aria-hidden="true" size={15} />}
            loading={isRefreshing}
            onClick={() => void loadOrgData({ silent: true })}
          >
            刷新
          </Button>
          <Button
            icon={<Plus aria-hidden="true" size={15} />}
            variant="primary"
            onClick={() => {
              setEditingTemplate(null)
              setEditorOpen(true)
            }}
          >
            新建岗位模板
          </Button>
        </div>
      )}
    >
      <DynamicSummary
        defaultVisibleCount={4}
        items={summaryItems}
        preferenceKey="org-roles"
        scopeLabel="组织架构与岗位"
        title="组织与岗位概览"
      />

      {error ? <ErrorState message={error} /> : null}

      <div className="org-role-tabs" role="tablist" aria-label="角色与组织视图切换">
        <Button
          icon={<Network aria-hidden="true" size={15} />}
          variant={activeTab === 'tree' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('tree')}
        >
          组织架构画板
        </Button>
        <Button
          icon={<Briefcase aria-hidden="true" size={15} />}
          variant={activeTab === 'templates' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('templates')}
        >
          岗位模板（{templates.length}）
        </Button>
      </div>

      {isLoading ? <LoadingState message="正在加载组织架构与岗位模板..." /> : null}

      {!isLoading && activeTab === 'tree' ? (
        <div className="org-tree-workspace">
          <div className="org-tree-canvas-panel">
            <Panel
              title="汇报关系画板"
              titleHint="拖拽任意成员卡片放到目标上级卡片上即可连线并调整直属上级；调整时画板原地静默更新，不会跳回页面顶端。"
            >
              <div className="org-role-toolbar">
                <div className="org-role-toolbar-controls">
                  <SearchField
                    ariaLabel="定位组织成员"
                    placeholder="搜索姓名、用户名或岗位"
                    value={searchQuery}
                    onValueChange={setSearchQuery}
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <Checkbox
                      ariaLabel="显示已停用账号"
                      checked={showDisabled}
                      size="compact"
                      onCheckedChange={setShowDisabled}
                    />
                    显示已停用账号
                  </label>
                </div>
                <HelpTip
                  label="组织画板操作说明"
                  content="1) 拖拽成员卡片到另一张卡片上设为下属，拖到画板顶部虚线区设为顶层负责人；2) 非老板的平台管理员可留在右侧「独立账号池」不占老板顶层，也可挂在老板/主管下方，均保持全模块管理员权限；3) 系统自动阻止循环汇报。"
                />
              </div>

              <OrgChartCanvas
                allAccounts={accounts}
                draggingAccountId={draggingAccountId}
                dropTargetId={dropTargetId}
                forest={forest}
                normalizedSearch={normalizedSearch}
                notice={notice}
                selectedAccountId={selectedAccountId}
                templateById={templateById}
                onDismissNotice={() => setNotice(null)}
                onDragEndAccount={handleDragEndAccount}
                onDragStartAccount={handleDragStartAccount}
                onNodeDragLeave={handleNodeDragLeave}
                onNodeDragOver={handleNodeDragOver}
                onNodeDrop={handleNodeDrop}
                onRootDragLeave={handleRootDragLeave}
                onRootDragOver={handleRootDragOver}
                onRootDrop={handleRootDrop}
                onSelectAccount={setSelectedAccountId}
              />
            </Panel>
          </div>

          <div className="org-sidebar-column">
            <Panel
              title={`独立 / 未入树账号（${standaloneAccounts.length}）`}
              titleHint="非老板的平台管理员或暂未安排汇报关系的账号可留在此处，不占老板顶层且保留全部系统权限；也可直接拖入画板。"
            >
              <div
                className={`org-pool-dropzone ${
                  dropTargetId === 'pool'
                    ? draggingHasSubordinates
                      ? 'is-invalid'
                      : 'is-active'
                    : ''
                }`}
                data-testid="org-standalone-pool"
                onDragOver={handlePoolDragOver}
                onDragLeave={handlePoolDragLeave}
                onDrop={handlePoolDrop}
              >
                {standaloneAccounts.length === 0 ? (
                  <p className="org-pool-empty-hint">
                    所有可见账号均已在画板中。拖拽画板上无下属的成员卡片到此处，可移出架构树放入独立池。
                  </p>
                ) : (
                  <ul className="org-pool-list" aria-label="独立与未入树账号池">
                    {standaloneAccounts.map((account) => {
                      const template = account.roleTemplateId ? templateById.get(account.roleTemplateId) : null
                      const isSelected = selectedAccountId === account.id
                      const isDragging = draggingAccountId === account.id
                      const isSearchMatch = Boolean(
                        normalizedSearch &&
                        `${accountDisplayName(account)} ${account.username} ${template?.name ?? ''}`.toLowerCase().includes(normalizedSearch),
                      )
                      return (
                        <li key={account.id}>
                          <div
                            className={[
                              'org-pool-card',
                              isSelected ? 'is-selected' : '',
                              isDragging ? 'is-dragging' : '',
                              isSearchMatch ? 'is-search-match' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            data-account-id={account.id}
                            draggable
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedAccountId(account.id)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault()
                                setSelectedAccountId(account.id)
                              }
                            }}
                            onDragStart={(event) => handleDragStartAccount(event, account.id)}
                            onDragEnd={handleDragEndAccount}
                          >
                            <span className="org-node-grip" aria-hidden="true" title="拖拽到画板中">
                              <GripVertical size={14} />
                            </span>
                            <div className="org-pool-card-body">
                              <div className="org-pool-card-title">
                                <span>{accountDisplayName(account)}</span>
                                <span className="org-node-username">@{account.username}</span>
                                {account.status === 'disabled' ? (
                                  <span className="status-pill status-disabled">停用</span>
                                ) : null}
                              </div>
                              <div className="org-pool-card-meta">
                                {account.isPlatformAdmin ? (
                                  <span className="org-pill org-pill--admin">
                                    <ShieldCheck aria-hidden="true" size={11} />
                                    平台管理员
                                  </span>
                                ) : null}
                                {template ? (
                                  <span className="org-pill org-pill--role">{template.name}</span>
                                ) : (
                                  <span className="org-pill org-pill--muted">未配岗位</span>
                                )}
                              </div>
                            </div>
                            <Button
                              aria-label={`将${accountDisplayName(account)}放入画板顶层`}
                              className="org-compact-btn"
                              disabled={savingManager}
                              icon={<ArrowUpRight aria-hidden="true" size={13} />}
                              title="放入画板顶层"
                              onClick={(event) => {
                                event.stopPropagation()
                                void handleManagerChange(account.id, null, { inOrgTree: true })
                              }}
                            >
                              置顶
                            </Button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </Panel>

            <Panel
              title={selectedAccount ? `成员配置 · ${accountDisplayName(selectedAccount)}` : '成员配置'}
            >
              {!selectedAccount ? (
                <EmptyState title={null} message="点击画板或独立池中的任意成员卡片，查看上下级关系并配置岗位模板。" />
              ) : (
                <div>
                  <div className="org-inspector-section">
                    <dl className="field-list compact-field-list">
                      <div>
                        <dt>用户名</dt>
                        <dd>{selectedAccount.username}</dd>
                      </div>
                      <div>
                        <dt>账号类型</dt>
                        <dd>{selectedAccount.isPlatformAdmin ? '平台管理员' : '普通账号'}</dd>
                      </div>
                      <div>
                        <dt>架构状态</dt>
                        <dd>
                          {selectedAccount.managerAccountId
                            ? `汇报给 ${accountDisplayName(accounts.find((a) => a.id === selectedAccount.managerAccountId) ?? { username: selectedAccount.managerAccountId })}`
                            : selectedAccountPlaced
                              ? '画板顶层负责人'
                              : '独立账号池（未入汇报树）'}
                        </dd>
                      </div>
                      <div>
                        <dt>下属统计</dt>
                        <dd>直属 {selectedAccount.directSubordinateCount} 人 / 团队共 {selectedAccount.totalSubordinateCount} 人</dd>
                      </div>
                    </dl>

                    {selectedAccount.isPlatformAdmin ? (
                      <div className="org-admin-callout">
                        <strong>非老板平台管理员说明：</strong>
                        <span>
                          平台管理员的系统权限独立于汇报架构。若该账号不是公司老板，可保留在「独立账号池」不占顶层，或将直属上级设为老板/对应负责人，均不影响全模块管理权限。
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className="org-inspector-section">
                    <SelectField
                      ariaLabel="组织归属与直属上级"
                      label="组织归属 / 直属上级"
                      options={managerSelectOptions}
                      sortOptions={false}
                      value={selectedPlacementValue}
                      disabled={savingManager}
                      onChange={handleInspectorPlacementChange}
                    />
                    {selectedAccountPlaced && selectedAccount.directSubordinateCount === 0 ? (
                      <Button
                        className="org-compact-btn"
                        disabled={savingManager}
                        icon={<UserMinus aria-hidden="true" size={14} />}
                        onClick={() => void handleManagerChange(selectedAccount.id, null, { inOrgTree: false })}
                      >
                        移出架构树（放回独立账号池）
                      </Button>
                    ) : null}
                    <span className="muted" style={{ fontSize: 12 }}>
                      上级在 Richer 中可自动查看全部下属（含多级下属）的业务与合同；Seal 用印权限保持独立。
                    </span>
                  </div>

                  <div className="org-inspector-section">
                    <SelectField
                      ariaLabel="所属岗位模板"
                      label="跨软件岗位模板"
                      options={roleTemplateSelectOptions}
                      sortOptions={false}
                      value={selectedTemplateDraft}
                      disabled={savingRoleAssign}
                      onChange={setSelectedTemplateDraft}
                    />
                    {selectedTemplateDraft && templateById.get(selectedTemplateDraft) ? (
                      <div className="role-template-module-list">
                        {templateById.get(selectedTemplateDraft)!.moduleKeys.map((moduleKey) => {
                          const role = roleTemplateRoleForModule(templateById.get(selectedTemplateDraft)!.moduleRoles, moduleKey)
                          const roleText = moduleRoleLabel(moduleKey, role)
                          return (
                            <span key={moduleKey} className="org-pill org-pill--role">
                              {moduleLabel(moduleKey)}{roleText ? ` · ${roleText}` : ''}
                            </span>
                          )
                        })}
                      </div>
                    ) : null}

                    {selectedAccount.isPlatformAdmin ? (
                      <span className="muted" style={{ fontSize: 12 }}>
                        平台管理员始终保持全模块管理员权限；绑定岗位模板仅作组织架构展示，不会降级任何权限。
                      </span>
                    ) : (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <Checkbox
                          ariaLabel="自动开通软件并同步模块角色"
                          checked={applyPermissionsDraft}
                          size="compact"
                          onCheckedChange={setApplyPermissionsDraft}
                        />
                        自动开通对应软件并同步软件内角色
                      </label>
                    )}

                    <div className="org-inspector-actions">
                      <Button
                        disabled={savingRoleAssign}
                        loading={savingRoleAssign}
                        variant="primary"
                        onClick={() => void handleAssignRoleTemplate()}
                      >
                        保存岗位分配
                      </Button>
                      {onOpenAccountPermissions ? (
                        <Button
                          icon={<ExternalLink aria-hidden="true" size={14} />}
                          onClick={() => onOpenAccountPermissions(selectedAccount.id)}
                        >
                          单人权限微调
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )}
            </Panel>
          </div>
        </div>
      ) : null}

      {!isLoading && activeTab === 'templates' ? (
        <Panel
          title="跨软件岗位模板列表"
          titleHint="配置好岗位对应的软件与模块角色后，可在组织架构画板中一键分配给员工；已分配员工仍可在「用户与权限」按人微调。"
        >
          {templates.length === 0 ? (
            <EmptyState
              title="尚未创建岗位模板"
              message="点击右上角「新建岗位模板」，为销售、财务、运营等岗位配置标准软件组合与业务角色。"
            />
          ) : (
            <div className="role-template-grid">
              {templates.map((template) => (
                <article key={template.id} className="role-template-card">
                  <div className="role-template-card-header">
                    <div>
                      <h3>{template.name}</h3>
                      {template.description ? (
                        <p className="role-template-card-desc">{template.description}</p>
                      ) : null}
                    </div>
                    <span className="org-pill">
                      <Users aria-hidden="true" size={12} />
                      {template.assignedAccountCount} 人已分配
                    </span>
                  </div>

                  <div className="role-template-module-list">
                    {template.moduleKeys.length === 0 ? (
                      <span className="org-pill org-pill--muted">未配置默认软件</span>
                    ) : (
                      template.moduleKeys.map((moduleKey) => {
                        const role = roleTemplateRoleForModule(template.moduleRoles, moduleKey)
                        const roleText = moduleRoleLabel(moduleKey, role)
                        return (
                          <span key={moduleKey} className="org-pill org-pill--role">
                            {moduleLabel(moduleKey)}{roleText ? ` · ${roleText}` : ''}
                          </span>
                        )
                      })
                    )}
                  </div>

                  <div className="role-template-card-footer">
                    <Button
                      className="org-compact-btn"
                      icon={<Pencil aria-hidden="true" size={14} />}
                      onClick={() => {
                        setEditingTemplate(template)
                        setEditorOpen(true)
                      }}
                    >
                      编辑
                    </Button>
                    <Button
                      className="org-compact-btn"
                      icon={<Trash2 aria-hidden="true" size={14} />}
                      variant="danger"
                      onClick={() => void handleDeleteTemplate(template)}
                    >
                      删除
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </Panel>
      ) : null}

      <RoleTemplateEditorModal
        editingTemplate={editingTemplate}
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        onSaved={(template, isEdit) => {
          showNotice('success', isEdit ? `已更新岗位模板「${template.name}」。` : `已创建岗位模板「${template.name}」。`)
          void loadOrgData({ silent: true })
        }}
      />

      {confirmDialog}
    </Page>
  )
}
