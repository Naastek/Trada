import { useEffect, useMemo, useState } from 'react'
import { DatabaseBackup, RotateCcw, Save, Upload } from 'lucide-react'
import { ThemeMode, AppData, User } from '../../types'
import { ThemeChoiceGroup } from '@trada/ui/shell'
import { PermissionGate } from '@trada/ui/states'
import { patchJson, putJson, requestJson } from '../../api/client'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'
import { n, parameterLabel, valueText } from '../../utils/format'
import { Button, ChoiceSelectControl, DataTable, FileInput, Message, Page, Panel, Stack, TableActions, TextAction } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { StokaOperationGuideEntry } from './StokaOperationGuide'

const PARAMETER_CATEGORY_META: Record<string, { title: string; hint: string }> = {
  time: {
    title: '船期默认天数',
    hint: '新船期安排记录会带入这些默认天数，仍可在每条船期安排里单独调整。',
  },
  inventory: {
    title: '库存与计划',
    hint: '影响安全库存、计划放大比例和库存消耗速率判断。',
  },
  alert: {
    title: '预警阈值',
    hint: '影响缺口等级、库存见底和船期安排延误提示。',
  },
}

const INTEGER_DAY_PARAMETER_KEYS = new Set([
  'arrival_delay_days',
  'customs_inspection_days',
  'customs_days',
  'ciq_days',
  'port_to_warehouse_days',
])

const BOUNDED_DAY_PARAMETER_KEYS = new Set([
  'alert_runway_warning_days',
  'alert_runway_critical_days',
  'overstock_dos_threshold_days',
  'shipment_delay_warn_days',
  'risk_lead_p0_days',
  'risk_lead_p1_days',
  'risk_lead_p2_days',
  'demand_consumption_lookback_days',
])

const NON_NEGATIVE_NUMBER_PARAMETER_KEYS = new Set(['safety_stock_ratio', 'planning_buffer_pct'])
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
  if (INTEGER_DAY_PARAMETER_KEYS.has(key)) {
    if (!Number.isInteger(parsedNumber) || parsedNumber < 0) {
      return { ok: false, message: '必须是非负整数' }
    }
    return { ok: true, value: parsedNumber }
  }

  if (BOUNDED_DAY_PARAMETER_KEYS.has(key)) {
    if (!Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > 365) {
      return { ok: false, message: '必须是 1-365 的整数' }
    }
    return { ok: true, value: parsedNumber }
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
  theme,
  onThemeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  canManageBackups,
  canManageParameters,
}: {
  data: AppData
  reload: () => Promise<void>
  user: User
  onUserPreferencesChange: (preferences: UserPreferenceResponse) => void
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
  canManageBackups: boolean
  canManageParameters: boolean
}) {
  return (
    <Page title="系统设置" description="维护界面偏好、业务参数和备份恢复入口；账号和模块授权仍在 PassAuth 管理。">
      <div className="app-settings-layout app-settings-layout--dashboard">
        <section className="settings-dashboard-group" data-settings-section="preferences">
          <header className="settings-dashboard-group__header">
            <h2>个人偏好</h2>
          </header>
          <div className="settings-dashboard-group__body settings-dashboard-group__body--split">
            <div className="settings-section settings-section--customer">
              <CustomerPreferenceSettings data={data} user={user} onUserPreferencesChange={onUserPreferencesChange} />
            </div>
            <div className="settings-section settings-section--interface">
              <InterfacePreferenceSettings
                theme={theme}
                onThemeChange={onThemeChange}
                sidebarCollapsed={sidebarCollapsed}
                onSidebarCollapsedChange={onSidebarCollapsedChange}
              />
            </div>
          </div>
        </section>
        <section className="settings-dashboard-group" data-settings-section="admin">
          <header className="settings-dashboard-group__header">
            <h2>管理员维护</h2>
          </header>
          <div className="settings-dashboard-group__body">
            <PermissionGate allowed={canManageParameters}>
              <div className="settings-section settings-section--parameters">
                <BusinessParameterSettings data={data} reload={reload} />
              </div>
            </PermissionGate>
            <PermissionGate allowed={canManageBackups}>
              <div className="settings-section settings-section--backup">
                <BackupManagementPanels data={data} reload={reload} />
              </div>
            </PermissionGate>
          </div>
        </section>
        <section className="settings-dashboard-group" data-settings-section="guide">
          <header className="settings-dashboard-group__header">
            <h2>帮助指南</h2>
          </header>
          <div className="settings-section settings-section--guide">
          <StokaOperationGuideEntry />
          </div>
        </section>
      </div>
    </Page>
  )
}

type UserPreferenceResponse = Partial<Pick<
  User,
  'customerScope' | 'defaultCustomerId' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers' | 'defaultPlanModel'
>> & {
  userId?: string
}

function InterfacePreferenceSettings({
  theme,
  onThemeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
}: {
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
}) {
  return (
    <Panel title="界面偏好">
      <div className="settings-grid settings-grid--single">
        <section className="setting-row setting-row--wide">
          <span>
            <strong>主题</strong>
            <small>主题会按当前账号保存。</small>
          </span>
          <ThemeChoiceGroup theme={theme} onThemeChange={onThemeChange} />
        </section>
        <label className="setting-row setting-row--wide setting-row--toggle">
          <span>
            <strong>左侧导航</strong>
            <small>会议投屏时可收起导航，扩大表格可视空间。</small>
          </span>
          <span className="setting-switch">
            <input
              className="setting-switch__input"
              type="checkbox"
              checked={sidebarCollapsed}
              onChange={(event) => onSidebarCollapsedChange(event.target.checked)}
            />
            <span className="setting-switch__track" aria-hidden="true" />
          </span>
        </label>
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
            <small>进入计划录入和客户订单时默认打开这个客户。</small>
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
                  <label className="settings-customer-filter-option" key={customer.id}>
                    <input
                      checked={defaultManagedCustomerIds.includes(customer.id)}
                      type="checkbox"
                      onChange={() => toggleDefaultManagedCustomer(customer.id)}
                    />
                    <span>{customer.customer_name}</span>
                  </label>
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
  const parameters = data.parameters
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
      const categoryOrder = ['time', 'inventory', 'alert']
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
                    { key: 'label', title: '参数', render: (row) => parameterLabel(row) },
                    {
                      key: 'value',
                      title: '当前值',
                      render: (row) => (
                        <input
                          aria-label={`${parameterLabel(row)} 当前值`}
                          className="table-input settings-parameter-input"
                          value={values[String(row.key)] ?? ''}
                          onChange={(event) => setValues((prev) => ({ ...prev, [String(row.key)]: event.target.value }))}
                        />
                      ),
                    },
                    {
                      key: 'action',
                      title: '操作',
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

export function BackupManagementPanels({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  async function createBackup() {
    setMessage('')
    try {
      await requestJson('/api/backups', { method: 'POST', body: JSON.stringify({}) })
      await reload()
      setMessage('备份已创建')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '备份失败')
    }
  }

  async function importBackup(event: React.FormEvent) {
    event.preventDefault()
    if (!file) return
    setMessage('')
    const body = new FormData()
    body.append('file', file)
    try {
      await requestJson('/api/backups/import', { method: 'POST', body })
      await reload()
      setFile(null)
      setMessage('备份已导入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导入失败')
    }
  }

  async function restoreBackup(id: string) {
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
    if (!confirmed) {
      setMessage('已取消恢复')
      return
    }
    setMessage('')
    try {
      await requestJson(`/api/backups/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmation: '确认恢复' }),
      })
      await reload()
      setMessage('已从备份恢复')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复失败')
    }
  }

  return (
    <Panel title="备份管理" hint={<Message value={message} />}>
      <Stack compact>
        <div className="toolbar">
          <Button icon={<DatabaseBackup size={15} />} variant="primary" onClick={() => void createBackup()}>立即备份</Button>
          <form className="inline-upload" onSubmit={(event) => void importBackup(event)}>
            <FileInput
              accept="application/json,.json"
              className="inline-upload__file"
              file={file}
              label="备份文件"
              placeholder="请选择 JSON 备份文件"
              onFileSelect={setFile}
            />
            <Button disabled={!file} icon={<Upload size={15} />} type="submit">导入备份</Button>
          </form>
        </div>
        <DataTable rows={data.backups as unknown as Record<string, unknown>[]} columns={[
          { key: 'file', title: '文件', render: (row) => String(row.file_name) },
          { key: 'type', title: '类型', render: (row) => String(row.backup_type) },
          { key: 'size', title: '大小', render: (row) => `${Math.round(n(row.file_size_bytes) / 1024)} KB` },
          { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          { key: 'created', title: '创建时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          {
            key: 'action',
            title: '操作',
            render: (row) => (
              <TableActions>
                <TextAction icon={<RotateCcw size={13} />} onClick={() => void restoreBackup(String(row.id))}>恢复</TextAction>
              </TableActions>
            ),
          },
        ]} />
        {confirmDialog}
      </Stack>
    </Panel>
  )
}
