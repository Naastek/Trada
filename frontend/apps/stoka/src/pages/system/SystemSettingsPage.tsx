import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, DatabaseBackup, Link2, RotateCcw, Save, SlidersHorizontal, Upload, UserRound } from 'lucide-react'
import { AppData, BackupRow, User } from '../../types'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { fetchBackups, patchJson, putJson, requestErrorMessage, requestJson } from '../../api/client'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { n, parameterLabel, valueText } from '../../utils/format'
import { Button, Checkbox, ChoiceSelectControl, DataTable, FileInput, Message, Panel, Stack, SwitchField, TableActions, TextAction } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { StokaOperationGuideEntry } from './StokaOperationGuide'
import { FeishuBitablePanel } from '../../components/FeishuBitablePanel'
import { parsePlanningBufferPercentText } from '../../businessInputValidation'
import { FEISHU_SETTINGS_ELEMENT_ID, readSettingsSection, replaceSettingsSection, type StokaSettingsSection } from '../../settingsQuery'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import './systemSettings.css'

const PARAMETER_CATEGORY_META: Record<string, { title: string; hint: string }> = {
  inventory: {
    title: '库存与计划',
    hint: '影响安全库存、预留库存百分比和库存消耗速率判断。',
  },
  alert: {
    title: '预警阈值',
    hint: '影响缺口等级、库存见底和压仓提示。',
  },
}

const BOUNDED_DAY_PARAMETER_KEYS = new Set([
  'alert_runway_warning_days',
  'alert_runway_critical_days',
  'overstock_dos_threshold_days',
  'risk_lead_p0_days',
  'risk_lead_p1_days',
  'risk_lead_p2_days',
  'demand_consumption_lookback_days',
])

const NON_NEGATIVE_NUMBER_PARAMETER_KEYS = new Set(['safety_stock_ratio'])
const BOOLEAN_PARAMETER_KEYS = new Set<string>()

function parameterCategoryMeta(category: string) {
  return PARAMETER_CATEGORY_META[category] ?? {
    title: `${category} 参数`,
    hint: '业务计算读取的 Stoka 本地参数。',
  }
}

type ParsedParameterValue =
  | { ok: true; value: unknown }
  | { ok: false; message: string }

function parseParameterInputValue(key: string, rawValue: string): ParsedParameterValue {
  const trimmed = rawValue.trim()
  if (!trimmed) return { ok: false, message: '不能为空' }

  const parsedNumber = Number(trimmed)
  if (BOUNDED_DAY_PARAMETER_KEYS.has(key)) {
    if (!Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > 365) {
      return { ok: false, message: '必须是 1-365 的整数' }
    }
    return { ok: true, value: parsedNumber }
  }

  if (key === 'planning_buffer_pct') {
    return parsePlanningBufferPercentText(trimmed)
  }

  if (NON_NEGATIVE_NUMBER_PARAMETER_KEYS.has(key)) {
    if (!Number.isFinite(parsedNumber) || parsedNumber < 0) {
      return { ok: false, message: '不能小于 0' }
    }
    return { ok: true, value: parsedNumber }
  }

  if (BOOLEAN_PARAMETER_KEYS.has(key)) {
    if (trimmed === 'true') return { ok: true, value: true }
    if (trimmed === 'false') return { ok: true, value: false }
    return { ok: false, message: '只能是 true 或 false' }
  }

  if (trimmed === 'true') return { ok: true, value: true }
  if (trimmed === 'false') return { ok: true, value: false }
  return { ok: true, value: Number.isFinite(parsedNumber) ? parsedNumber : trimmed }
}

export function SystemSettingsPage({
  data,
  reload,
  user,
  onUserPreferencesChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  canManageBackups,
  canManageParameters,
  onRestoreCompleted,
}: {
  data: AppData
  reload: () => Promise<void>
  user: User
  onUserPreferencesChange: (preferences: UserPreferenceResponse) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
  canManageBackups: boolean
  canManageParameters: boolean
  onRestoreCompleted: () => Promise<void>
}) {
  const [navigation, setNavigation] = useState(() => {
    const initial = readSettingsSection() ?? 'preferences'
    return { requested: initial, visited: [initial] as StokaSettingsSection[] }
  })
  const sections = [
    { id: 'preferences', label: '个人偏好', icon: UserRound, allowed: true, hint: '仅对当前账号生效，设置常用客户和界面显示。' },
    { id: 'parameters', label: '业务规则', icon: SlidersHorizontal, allowed: canManageParameters, hint: '影响 Stoka 的库存、计划和预警计算，请按业务口径调整。' },
    { id: 'feishu', label: '飞书接入', icon: Link2, allowed: true, hint: '管理 Stoka 专用连接，以及计划表和订单表的字段映射。' },
    { id: 'backups', label: '备份与恢复', icon: DatabaseBackup, allowed: canManageBackups, hint: '管理 Stoka 数据备份；恢复操作会覆盖当前数据，请谨慎确认。' },
    { id: 'guide', label: '使用帮助', icon: BookOpen, allowed: true, hint: '查看操作指南、业务口径和常见问题。' },
  ] as const
  const available = sections.filter((section) => section.allowed)
  const active = available.find((section) => section.id === navigation.requested) ?? available[0]

  const selectSection = useCallback((section: StokaSettingsSection) => {
    const next = (section === 'backups' && !canManageBackups) || (section === 'parameters' && !canManageParameters)
      ? 'preferences' : section
    replaceSettingsSection(next)
    setNavigation((current) => ({
      requested: next,
      visited: current.visited.includes(next) ? current.visited : [...current.visited, next],
    }))
  }, [canManageBackups, canManageParameters])

  useEffect(() => {
    const onPopState = () => selectSection(readSettingsSection() ?? 'preferences')
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [selectSection])

  useEffect(() => {
    replaceSettingsSection(active.id)
  }, [active.id])

  // Keep visited forms mounted so switching categories cannot discard edits or
  // interrupt the completion of an in-flight backup/restore request.
  function shouldRender(section: StokaSettingsSection) {
    return active.id === section || navigation.visited.includes(section)
  }

  return (
    <WorkspaceTabsPage
      title="系统设置"
      label="设置分类"
      value={active.id}
      onChange={selectSection}
      options={available.map(({ id, label, icon: Icon }) => ({ value: id, label, icon: <Icon size={16} aria-hidden="true" /> }))}
    >
          <p className="stoka-settings-scope">{active.hint}</p>
          {shouldRender('preferences') ? (
            <div id="stoka-settings-content-preferences" hidden={active.id !== 'preferences'} data-settings-section="preferences">
              <div className="stoka-settings-preferences">
                <div className="settings-section settings-section--customer">
                  <CustomerPreferenceSettings data={data} user={user} onUserPreferencesChange={onUserPreferencesChange} />
                </div>
                <div className="settings-section settings-section--interface">
                  <InterfacePreferenceSettings sidebarCollapsed={sidebarCollapsed} onSidebarCollapsedChange={onSidebarCollapsedChange} />
                </div>
              </div>
            </div>
          ) : null}
          <PermissionGate allowed={canManageParameters}>
            {shouldRender('parameters') ? (
              <div id="stoka-settings-content-parameters" hidden={active.id !== 'parameters'} data-settings-section="parameters">
                <BusinessParameterSettings data={data} reload={reload} />
              </div>
            ) : null}
          </PermissionGate>
          <PermissionGate allowed={canManageBackups}>
            {shouldRender('backups') ? (
              <div id="stoka-settings-content-backups" hidden={active.id !== 'backups'} data-settings-section="backups">
                <BackupManagementPanels reload={reload} onRestoreCompleted={onRestoreCompleted} active={active.id === 'backups'} />
              </div>
            ) : null}
          </PermissionGate>
          {active.id === 'feishu' ? (
            <div id="stoka-settings-content-feishu" hidden={active.id !== 'feishu'} data-settings-section="feishu">
              <div id={FEISHU_SETTINGS_ELEMENT_ID} className="settings-section settings-section--feishu">
                <FeishuBitablePanel variant="settings" canManage={canManageParameters} canSync={canManageParameters} draftOwnerId={user.id} />
              </div>
            </div>
          ) : null}
          {active.id === 'guide' ? (
            <div id="stoka-settings-content-guide" hidden={active.id !== 'guide'} data-settings-section="guide">
              <StokaOperationGuideEntry />
            </div>
          ) : null}
    </WorkspaceTabsPage>
  )
}

type UserPreferenceResponse = Partial<Pick<
  User,
  'customerScope' | 'defaultCustomerId' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers' | 'defaultPlanModel'
>> & {
  userId?: string
}

function InterfacePreferenceSettings({
  sidebarCollapsed,
  onSidebarCollapsedChange,
}: {
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
}) {
  return (
    <Panel title="界面偏好">
      <div className="settings-grid settings-grid--single">
        <SwitchField
          className="setting-row setting-row--wide setting-row--toggle"
          checked={sidebarCollapsed}
          description="会议投屏时可收起导航，扩大表格可视空间。"
          label="收起左侧导航"
          onCheckedChange={onSidebarCollapsedChange}
        />
      </div>
    </Panel>
  )
}

function CustomerPreferenceSettings({
  data,
  user,
  onUserPreferencesChange,
}: {
  data: AppData
  user: User
  onUserPreferencesChange: (preferences: UserPreferenceResponse) => void
}) {
  const customerOptions = useMemo(() => data.customers, [data.customers])
  const validDefaultCustomerId = useMemo(
    () => customerOptions.some((row) => row.id === user.defaultCustomerId) ? user.defaultCustomerId ?? '' : '',
    [customerOptions, user.defaultCustomerId],
  )
  const validDefaultManagedCustomerIds = useMemo(
    () => (user.defaultManagedCustomerIds ?? []).filter((customerId) => customerOptions.some((row) => row.id === customerId)),
    [customerOptions, user.defaultManagedCustomerIds],
  )
  const [defaultCustomerId, setDefaultCustomerId] = useState(validDefaultCustomerId)
  const [defaultManagedCustomerIds, setDefaultManagedCustomerIds] = useState<string[]>(validDefaultManagedCustomerIds)
  const [message, setMessage] = useState('')
  const [savingDefaultCustomer, setSavingDefaultCustomer] = useState(false)
  const [savingDefaultManagedCustomers, setSavingDefaultManagedCustomers] = useState(false)

  useEffect(() => {
    setDefaultCustomerId(validDefaultCustomerId)
  }, [validDefaultCustomerId])

  useEffect(() => {
    setDefaultManagedCustomerIds(validDefaultManagedCustomerIds)
  }, [validDefaultManagedCustomerIds])

  function toggleDefaultManagedCustomer(customerId: string) {
    setDefaultManagedCustomerIds((currentIds) => {
      const selected = new Set(currentIds)
      if (selected.has(customerId)) {
        selected.delete(customerId)
      } else {
        selected.add(customerId)
      }
      return customerOptions.filter((customer) => selected.has(customer.id)).map((customer) => customer.id)
    })
  }

  async function saveDefaultCustomer() {
    if (!defaultCustomerId) {
      setMessage('请选择默认客户')
      return
    }
    setMessage('')
    setSavingDefaultCustomer(true)
    try {
      const preferences = await putJson<UserPreferenceResponse>('/api/user-preferences/default-customer', {
        customerId: defaultCustomerId,
      })
      onUserPreferencesChange(preferences)
      setMessage('默认客户已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '默认客户保存失败')
    } finally {
      setSavingDefaultCustomer(false)
    }
  }

  async function saveDefaultManagedCustomers() {
    setMessage('')
    setSavingDefaultManagedCustomers(true)
    try {
      const preferences = await putJson<UserPreferenceResponse>('/api/user-preferences/default-managed-customers', {
        customerIds: defaultManagedCustomerIds,
      })
      onUserPreferencesChange(preferences)
      setMessage('默认客户筛选已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '默认客户筛选保存失败')
    } finally {
      setSavingDefaultManagedCustomers(false)
    }
  }

  return (
    <Panel title="客户偏好" hint={<Message value={message} />}>
      <div className="settings-grid">
        <section className="setting-row setting-row--wide">
          <span>
            <strong>默认客户</strong>
            <small>进入计划与订单时默认打开这个客户。</small>
          </span>
          <div className="settings-customer-preference-control">
            <ChoiceSelectControl
              label="默认客户"
              ariaLabel="默认客户"
              disabled={customerOptions.length === 0}
              selectedValues={defaultCustomerId ? [defaultCustomerId] : []}
              onSelectedValuesChange={(values) => setDefaultCustomerId(values[0] ?? '')}
              options={customerOptions.map((customer) => ({ value: customer.id, label: customer.customer_name }))}
              allLabel="选择客户"
            />
            <Button
              disabled={!defaultCustomerId || savingDefaultCustomer}
              onClick={() => void saveDefaultCustomer()}
            >
              保存默认客户
            </Button>
          </div>
        </section>
        <section className="setting-row setting-row--wide setting-row--stacked">
          <span>
            <strong>默认客户筛选</strong>
            <small>进入全盘透视和补货队列时预先筛选这些客户；清空后仍可查看全部客户。</small>
          </span>
          <div className="settings-customer-filter-control">
            {customerOptions.length === 0 ? (
              <p className="empty-inline">暂无可选客户。</p>
            ) : (
              <div className="settings-customer-filter-list" role="group" aria-label="默认客户筛选">
                {customerOptions.map((customer) => (
                  <div
                    className="settings-customer-filter-option"
                    key={customer.id}
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest('button')) return
                      toggleDefaultManagedCustomer(customer.id)
                    }}
                  >
                    <Checkbox
                      ariaLabel={customer.customer_name}
                      checked={defaultManagedCustomerIds.includes(customer.id)}
                      onCheckedChange={() => toggleDefaultManagedCustomer(customer.id)}
                    />
                    <span>{customer.customer_name}</span>
                  </div>
                ))}
              </div>
            )}
            <Button
              disabled={savingDefaultManagedCustomers}
              onClick={() => void saveDefaultManagedCustomers()}
            >
              保存默认客户筛选
            </Button>
          </div>
        </section>
      </div>
    </Panel>
  )
}

function BusinessParameterSettings({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const parameters = useMemo(
    () => data.parameters.filter((row) => row.category !== 'time' && row.key !== 'planning_buffer_pct'),
    [data.parameters],
  )
  const [values, setValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')

  useEffect(() => {
    setValues(Object.fromEntries(parameters.map((row) => [row.key, valueText(row.value_json)])))
  }, [parameters])

  const groupedParameters = useMemo(() => {
    const groups = new Map<string, typeof parameters>()

    for (const row of parameters) {
      const rows = groups.get(row.category) ?? []
      rows.push(row)
      groups.set(row.category, rows)
    }

    return Array.from(groups.entries()).sort(([categoryA], [categoryB]) => {
      const categoryOrder = ['inventory', 'alert']
      const indexA = categoryOrder.indexOf(categoryA)
      const indexB = categoryOrder.indexOf(categoryB)
      return (indexA === -1 ? categoryOrder.length : indexA) - (indexB === -1 ? categoryOrder.length : indexB)
    })
  }, [parameters])

  async function save(key: string) {
    setMessage('')
    try {
      const row = parameters.find((item) => item.key === key)
      const label = row ? parameterLabel(row as unknown as Record<string, unknown>) : key
      const parsed = parseParameterInputValue(key, values[key] ?? '')
      if (!parsed.ok) {
        if (row) {
          setValues((prev) => ({ ...prev, [key]: valueText(row.value_json) }))
        }
        setMessage(`「${label}」${parsed.message}，已保留原值`)
        return
      }
      await patchJson(`/api/parameters/${key}`, { value: parsed.value })
      await reload()
      setMessage(`「${label}」已更新`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  return (
    <Panel title="业务参数" hint={<Message value={message} />}>
      <div className="settings-parameter-stack">
        {groupedParameters.length === 0 ? (
          <p className="empty-inline">暂无可维护参数。</p>
        ) : (
          groupedParameters.map(([category, rows]) => {
            const meta = parameterCategoryMeta(category)

            return (
              <section className="settings-parameter-group" key={category}>
                <div className="settings-parameter-group__header">
                  <strong>{meta.title}</strong>
                  <span>{meta.hint}</span>
                </div>
                <DataTable
                  rows={rows as unknown as Record<string, unknown>[]}
                  columns={[
                    { key: 'label', title: '参数', width: 'identity', render: (row) => parameterLabel(row) },
                    {
                      key: 'value',
                      title: '当前值',
                      width: 'wide-content',
                      render: (row) => (
                        <input
                          aria-label={`${parameterLabel(row)} 当前值`}
                          className="table-input settings-parameter-input"
                          inputMode={String(row.key) === 'planning_buffer_pct' ? 'decimal' : undefined}
                          max={String(row.key) === 'planning_buffer_pct' ? 9999.99 : undefined}
                          min={String(row.key) === 'planning_buffer_pct' ? 100 : undefined}
                          step={String(row.key) === 'planning_buffer_pct' ? 0.01 : undefined}
                          title={String(row.key) === 'planning_buffer_pct'
                            ? '请输入 100-9999.99，最多 2 位小数'
                            : undefined}
                          type="text"
                          value={values[String(row.key)] ?? ''}
                          onChange={(event) => setValues((prev) => ({ ...prev, [String(row.key)]: event.target.value }))}
                        />
                      ),
                    },
                    {
                      key: 'action',
                      title: '操作',
                      width: 'actions',
                      render: (row) => (
                        <TextAction icon={<Save size={13} />} onClick={() => void save(String(row.key))}>
                          保存
                        </TextAction>
                      ),
                    },
                  ]}
                />
              </section>
            )
          })
        )}
      </div>
    </Panel>
  )
}

export function BackupManagementPanels({
  reload,
  onRestoreCompleted,
  active = true,
}: {
  active?: boolean
  reload: () => Promise<void>
  onRestoreCompleted: () => Promise<void>
}) {
  const [backups, setBackups] = useState<BackupRow[]>([])
  const [backupsLoading, setBackupsLoading] = useState(true)
  const [backupsError, setBackupsError] = useState('')
  const [message, setMessage] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busyAction, setBusyAction] = useState<'create' | 'import' | 'restore' | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const ownerActiveRef = useRef(false)
  const writeInProgressRef = useRef(false)
  const writeBusy = busyAction !== null
  const progressMessage = busyAction === 'create'
    ? '正在创建备份...'
    : busyAction === 'import'
      ? '正在导入备份...'
      : busyAction === 'restore'
        ? '正在恢复备份...'
        : ''

  function beginWrite(action: 'create' | 'import' | 'restore') {
    if (!ownerActiveRef.current || writeInProgressRef.current) return false
    writeInProgressRef.current = true
    setBusyAction(action)
    setMessage('')
    return true
  }

  function finishWrite() {
    writeInProgressRef.current = false
    if (ownerActiveRef.current) setBusyAction(null)
  }

  const loadBackups = useCallback(async () => {
    if (!ownerActiveRef.current) return
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setBackupsLoading(true)
    setBackupsError('')
    try {
      const rows = await fetchBackups(controller.signal)
      if (ownerActiveRef.current && !controller.signal.aborted) {
        setBackups(rows)
      }
    } catch (loadError) {
      if (ownerActiveRef.current && !controller.signal.aborted) {
        setBackupsError(requestErrorMessage(loadError, '备份加载失败'))
      }
    } finally {
      if (ownerActiveRef.current && !controller.signal.aborted) {
        setBackupsLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    ownerActiveRef.current = true
    void loadBackups()
    return () => {
      ownerActiveRef.current = false
      controllerRef.current?.abort()
    }
  }, [loadBackups])

  async function createBackup() {
    if (!beginWrite('create')) return
    try {
      await requestJson('/api/backups', { method: 'POST', body: JSON.stringify({}) })
      if (!ownerActiveRef.current) return
      await loadBackups()
      if (!ownerActiveRef.current) return
      setMessage('备份已创建')
    } catch (error) {
      if (ownerActiveRef.current) {
        setMessage(error instanceof Error ? error.message : '备份失败')
      }
    } finally {
      finishWrite()
    }
  }

  async function importBackup(event: React.FormEvent) {
    event.preventDefault()
    if (!file) return
    if (!beginWrite('import')) return
    const body = new FormData()
    body.append('file', file)
    try {
      await requestJson('/api/backups/import', { method: 'POST', body })
      if (!ownerActiveRef.current) return
      await Promise.all([reload(), loadBackups()])
      if (!ownerActiveRef.current) return
      setFile(null)
      setMessage('备份已导入')
    } catch (error) {
      if (ownerActiveRef.current) {
        setMessage(error instanceof Error ? error.message : '导入失败')
      }
    } finally {
      finishWrite()
    }
  }

  async function restoreBackup(id: string) {
    if (!ownerActiveRef.current) return
    if (!beginWrite('restore')) return
    try {
      await requestJson(`/api/backups/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmation: '确认恢复' }),
      })
      if (!ownerActiveRef.current) return
      await onRestoreCompleted()
    } catch (error) {
      if (ownerActiveRef.current) {
        setMessage(error instanceof Error ? error.message : '恢复失败')
      }
    } finally {
      finishWrite()
    }
  }

  return (
    <Panel
      title="备份管理"
      hint={(
        <>
          <Message value={message} />
          {progressMessage ? <span role="status" aria-live="polite">{progressMessage}</span> : null}
        </>
      )}
    >
      <Stack compact>
        <div className="toolbar">
          <Button disabled={writeBusy} icon={<DatabaseBackup size={15} />} variant="primary" onClick={() => void createBackup()}>立即备份</Button>
          <form className="inline-upload" onSubmit={(event) => void importBackup(event)}>
            <FileInput
              accept="application/json,.json"
              className="inline-upload__file"
              disabled={writeBusy}
              file={file}
              label="备份文件"
              placeholder="请选择 JSON 备份文件"
              onFileSelect={setFile}
            />
            <Button disabled={writeBusy || !file} icon={<Upload size={15} />} type="submit">导入备份</Button>
          </form>
        </div>
        {backupsLoading ? <LoadingState message="备份加载中..." /> : null}
        {backupsError ? (
          <ErrorState
            title="备份加载失败"
            message={backupsError}
            action={<Button onClick={() => void loadBackups()}>重试加载备份</Button>}
          />
        ) : null}
        {!backupsLoading && !backupsError && backups.length === 0 ? <EmptyState title="暂无备份" /> : null}
        {!backupsLoading && !backupsError && backups.length > 0 ? <DataTable rows={backups as unknown as Record<string, unknown>[]} columns={[
          { key: 'file', title: '文件', width: 'wide-content', render: (row) => String(row.file_name) },
          { key: 'type', title: '类型', width: 'content', render: (row) => String(row.backup_type) },
          { key: 'size', title: '大小', width: 'quantity', render: (row) => `${Math.round(n(row.file_size_bytes) / 1024)} KB` },
          { key: 'status', title: '状态', width: 'status', render: (row) => <Badge value={String(row.status)} /> },
          { key: 'created', title: '创建时间', width: 'date', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          {
            key: 'action',
            title: '操作',
            width: 'wide-actions',
            render: (row) => {
              const status = String(row.status).toLowerCase()
              const unavailableReason = String(row.message ?? '').trim()
                || (status === 'failed' ? '备份失败，无法恢复' : '备份尚未完成，完成后可恢复')
              return (
                <TableActions>
                  {status === 'completed' ? (
                    active ? <BackupRestoreAction disabled={writeBusy} onRestore={() => restoreBackup(String(row.id))} /> : null
                  ) : (
                    <span>{unavailableReason}</span>
                  )}
                </TableActions>
              )
            },
          },
        ]} /> : null}
      </Stack>
    </Panel>
  )
}

// The confirmation belongs to the visible category; an approved restore belongs
// to BackupManagementPanels and must finish even if the category is changed.
function BackupRestoreAction({ disabled, onRestore }: { disabled: boolean; onRestore: () => Promise<void> }) {
  const { confirm, confirmDialog } = useConfirmDialog()

  async function requestRestore() {
    const confirmed = await confirm({
      title: '确认恢复备份',
      message: '恢复会覆盖当前业务数据，并在恢复前自动创建 pre-restore 备份。',
      impact: [
        '当前客户、产品、库存、计划、订单、船期和参数会被备份内容覆盖。',
        '恢复完成后会重新计算库存覆盖结果。',
      ],
      requiredText: '确认恢复',
      confirmLabel: '恢复备份',
    })
    if (confirmed) await onRestore()
  }

  return (
    <>
      <TextAction disabled={disabled} icon={<RotateCcw size={13} />} onClick={() => void requestRestore()}>恢复</TextAction>
      {confirmDialog}
    </>
  )
}
