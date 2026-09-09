import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, GripVertical, RefreshCw, Save } from 'lucide-react'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { HelpTip } from '@trada/ui/surfaces'
import { putJson, requestErrorMessage, requestJson } from '../../api/client'
import { Button, Checkbox, CheckboxField, SelectField, DataTable, IconButton, Panel } from '../../components/Primitives'
import { DEFAULT_PLAN_MODEL, normalizePlanModel, PLAN_MODEL_LABELS, PLAN_MODELS } from '../../planModel'
import type { AppData, Customer, User } from '../../types'
import './CustomerWorkspacePreferences.css'

type CustomerReference = {
  customerId: string
  customerName: string
}

type CustomerDirectoryRow = {
  userId: string
  displayName: string
  status: string
  isCurrentUser: boolean
  responsibleCustomers: CustomerReference[]
  defaultCustomers: CustomerReference[]
  defaultAllCustomers: boolean
  updatedAt: string | null
}

type CustomerDirectoryTableRow = CustomerDirectoryRow & Record<string, unknown>

type CustomerWorkspaceDraft = {
  responsibleCustomerIds: string[]
  defaultCustomerIds: string[]
  defaultAllCustomers: boolean
}

export type CustomerWorkspacePreferenceResponse = Partial<Pick<
  User,
  'responsibleCustomerIds' | 'defaultCustomerIds' | 'defaultAllCustomers' | 'defaultCustomerId' | 'defaultManagedCustomerIds' | 'defaultPlanModel'
>> & {
  userId?: string
}

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function unique(ids: Array<string | null | undefined>) {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

function knownIds(ids: string[], customers: Customer[]) {
  const available = new Set(customers.map((customer) => customer.id))
  return ids.filter((id) => available.has(id))
}

function legacyDefaultCustomerIds(user: User) {
  if (Array.isArray(user.defaultCustomerIds)) return user.defaultCustomerIds
  return unique([user.defaultCustomerId, ...(user.defaultManagedCustomerIds ?? [])])
}

function draftFromUser(user: User, customers: Customer[]): CustomerWorkspaceDraft {
  return {
    responsibleCustomerIds: knownIds(unique(user.responsibleCustomerIds ?? []), customers),
    defaultCustomerIds: user.defaultAllCustomers ? [] : knownIds(unique(legacyDefaultCustomerIds(user)), customers),
    defaultAllCustomers: user.defaultAllCustomers === true,
  }
}

function staleIds(ids: string[], customers: Customer[]) {
  const available = new Set(customers.map((customer) => customer.id))
  return ids.filter((id) => !available.has(id))
}

function moveId(ids: string[], from: number, to: number) {
  if (to < 0 || to >= ids.length || from === to) return ids
  const next = [...ids]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

function statusLabel(status: string) {
  if (status === 'active') return '正常'
  if (status === 'disabled') return '已停用'
  return status || '状态待确认'
}

function isCustomerReference(value: unknown): value is CustomerReference {
  return typeof value === 'object' && value !== null
    && typeof (value as CustomerReference).customerId === 'string'
    && typeof (value as CustomerReference).customerName === 'string'
}

function isDirectoryRow(value: unknown): value is CustomerDirectoryRow {
  return typeof value === 'object' && value !== null
    && typeof (value as CustomerDirectoryRow).userId === 'string'
    && typeof (value as CustomerDirectoryRow).displayName === 'string'
    && typeof (value as CustomerDirectoryRow).status === 'string'
    && typeof (value as CustomerDirectoryRow).isCurrentUser === 'boolean'
    && Array.isArray((value as CustomerDirectoryRow).responsibleCustomers)
    && (value as CustomerDirectoryRow).responsibleCustomers.every(isCustomerReference)
    && Array.isArray((value as CustomerDirectoryRow).defaultCustomers)
    && (value as CustomerDirectoryRow).defaultCustomers.every(isCustomerReference)
    && typeof (value as CustomerDirectoryRow).defaultAllCustomers === 'boolean'
    && ((value as CustomerDirectoryRow).updatedAt === null || typeof (value as CustomerDirectoryRow).updatedAt === 'string')
}

function updatedLabel(value: string | null) {
  if (!value) return '尚未设置'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间待确认'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function orderedCustomerReferences(customers: CustomerReference[]) {
  if (!customers.length) return '未设置'
  return <ol className="customer-workspace-roster-priority-list">
    {customers.map((customer, index) => <li key={customer.customerId}>
      <span aria-label={`优先级 ${index + 1}`}>{index + 1}.</span>{customer.customerName}
    </li>)}
  </ol>
}

function orderedCustomerIds(values: string[], customers: Customer[]) {
  const available = new Set(customers.map((customer) => customer.id))
  return unique(values).filter((id) => available.has(id))
}

function OrderedCustomerPicker({
  customers,
  disabled,
  hint,
  label,
  selectedIds,
  onChange,
}: {
  customers: Customer[]
  disabled?: boolean
  hint: string
  label: string
  selectedIds: string[]
  onChange: (ids: string[]) => void
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const names = useMemo(() => new Map(customers.map((customer) => [customer.id, customer.customer_name])), [customers])
  const selected = useMemo(() => orderedCustomerIds(selectedIds, customers), [customers, selectedIds])

  function toggle(customerId: string) {
    if (disabled) return
    onChange(selected.includes(customerId)
      ? selected.filter((id) => id !== customerId)
      : [...selected, customerId])
  }

  function reorder(fromId: string, targetId: string) {
    const from = selected.indexOf(fromId)
    const to = selected.indexOf(targetId)
    if (from === -1 || to === -1) return
    onChange(moveId(selected, from, to))
  }

  function onDrop(event: DragEvent<HTMLLIElement>, targetId: string) {
    event.preventDefault()
    if (draggedId && !disabled) reorder(draggedId, targetId)
    setDraggedId(null)
  }

  return <section className="customer-workspace-picker" aria-label={label}>
    <div className="customer-workspace-picker__heading">
      <strong>{label}</strong>
      <HelpTip label={`${label}说明`} content={hint} />
    </div>
    {customers.length === 0 ? <p className="empty-inline">暂无可选客户。</p> : <>
      <div className="customer-workspace-picker__options" role="group" aria-label={`${label}客户选择`}>
        {customers.map((customer) => <Checkbox
          ariaLabel={`${label}：${customer.customer_name}`}
          checked={selected.includes(customer.id)}
          disabled={disabled}
          key={customer.id}
          onCheckedChange={() => toggle(customer.id)}
        >{customer.customer_name}</Checkbox>)}
      </div>
      {selected.length ? <ol className="customer-workspace-picker__priorities" aria-label={`${label}优先顺序`}>
        {selected.map((customerId, index) => {
          const name = names.get(customerId) ?? '客户信息待确认'
          return <li
            className="customer-workspace-picker__priority-row"
            draggable={!disabled}
            key={customerId}
            onDragEnd={() => setDraggedId(null)}
            onDragOver={(event) => event.preventDefault()}
            onDragStart={() => setDraggedId(customerId)}
            onDrop={(event) => onDrop(event, customerId)}
          >
            <span className="customer-workspace-picker__priority-number" aria-label={`优先级 ${index + 1}`}>{index + 1}</span>
            <GripVertical aria-hidden="true" className="customer-workspace-picker__drag-handle" size={16} />
            <span className="customer-workspace-picker__priority-name">{name}</span>
            <span className="customer-workspace-picker__priority-actions">
              <IconButton disabled={disabled || index === 0} icon={<ArrowUp aria-hidden="true" size={14} />} label={`将${name}上移`} onClick={() => onChange(moveId(selected, index, index - 1))} />
              <IconButton disabled={disabled || index === selected.length - 1} icon={<ArrowDown aria-hidden="true" size={14} />} label={`将${name}下移`} onClick={() => onChange(moveId(selected, index, index + 1))} />
            </span>
          </li>
        })}
      </ol> : null}
    </>}
  </section>
}

function PlanModelPreference({ user, onUserPreferencesChange }: {
  user: User
  onUserPreferencesChange: (preferences: CustomerWorkspacePreferenceResponse) => void
}) {
  const preferredModel = normalizePlanModel(user.defaultPlanModel ?? DEFAULT_PLAN_MODEL)
  const [savedModel, setSavedModel] = useState(preferredModel)
  const [draftModel, setDraftModel] = useState(preferredModel)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveMessage, setSaveMessage] = useState('')

  useEffect(() => {
    if (saving || preferredModel === savedModel) return
    setSavedModel(preferredModel)
    setDraftModel(preferredModel)
  }, [preferredModel, savedModel, saving])

  async function save() {
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const response = await putJson<CustomerWorkspacePreferenceResponse>('/api/user-preferences/default-plan-model', { planModel: draftModel })
      const persisted = normalizePlanModel(response.defaultPlanModel ?? draftModel)
      setSavedModel(persisted)
      setDraftModel(persisted)
      onUserPreferencesChange(response)
      setSaveMessage('默认计划口径已保存。')
    } catch (error) {
      setSaveError(requestErrorMessage(error, '保存默认计划口径失败，请重试。'))
    } finally {
      setSaving(false)
    }
  }

  return <Panel title="计划需求口径" titleHint="每次进入 Stoka 时用此默认值初始化；右上角切换只影响当前会话。">
    <div className="plan-model-preference">
      <SelectField
        ariaLabel="默认计划口径"
        disabled={saving}
        fieldClassName="plan-model-preference__field"
        label="默认计划口径"
        onChange={(next) => {
          if (!next) return
          setDraftModel(normalizePlanModel(next))
          setSaveError('')
          setSaveMessage('')
        }}
        options={PLAN_MODELS.map((model) => ({ value: model, label: PLAN_MODEL_LABELS[model] }))}
        required
        sortOptions={false}
        value={draftModel}
      />
      {saveError ? <ErrorState message={saveError} /> : null}
      {saveMessage ? <p className="plan-model-preference__success" role="status">{saveMessage}</p> : null}
      <div className="plan-model-preference__actions">
        {draftModel !== savedModel && !saving ? <small aria-live="polite">有未保存的修改</small> : null}
        <Button disabled={saving || draftModel === savedModel} icon={<Save aria-hidden="true" size={15} />} onClick={() => void save()} variant="primary">{saving ? '正在保存' : '保存默认口径'}</Button>
      </div>
    </div>
  </Panel>
}

export function CustomerWorkspacePreferences({
  data,
  user,
  onUserPreferencesChange,
}: {
  data: AppData
  user: User
  onUserPreferencesChange: (preferences: CustomerWorkspacePreferenceResponse) => void
}) {
  const customers = data.customers
  const preferenceSourceKey = useMemo(() => JSON.stringify({
    userId: user.id,
    customerIds: customers.map((customer) => customer.id),
    responsibleCustomerIds: user.responsibleCustomerIds ?? [],
    defaultCustomerIds: user.defaultCustomerIds,
    defaultCustomerId: user.defaultCustomerId ?? null,
    defaultManagedCustomerIds: user.defaultManagedCustomerIds ?? [],
    defaultAllCustomers: user.defaultAllCustomers === true,
  }), [customers, user.defaultAllCustomers, user.defaultCustomerId, user.defaultCustomerIds, user.defaultManagedCustomerIds, user.id, user.responsibleCustomerIds])
  const userDraft = useMemo(() => draftFromUser(user, customers), [customers, user])
  const [savedDraft, setSavedDraft] = useState(userDraft)
  const [draft, setDraft] = useState(userDraft)
  const [syncedSourceKey, setSyncedSourceKey] = useState(preferenceSourceKey)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveMessage, setSaveMessage] = useState('')
  const [directoryRows, setDirectoryRows] = useState<CustomerDirectoryRow[] | null>(null)
  const [directoryError, setDirectoryError] = useState('')
  const [directoryLoading, setDirectoryLoading] = useState(false)

  const initialStaleResponsible = useMemo(
    () => staleIds(unique(user.responsibleCustomerIds ?? []), customers),
    [customers, user.responsibleCustomerIds],
  )
  const initialStaleDefaults = useMemo(
    () => user.defaultAllCustomers ? [] : staleIds(unique(legacyDefaultCustomerIds(user)), customers),
    [customers, user],
  )

  useEffect(() => {
    if (saving || preferenceSourceKey === syncedSourceKey) return
    setSavedDraft(userDraft)
    setDraft(userDraft)
    setSyncedSourceKey(preferenceSourceKey)
  }, [preferenceSourceKey, saving, syncedSourceKey, userDraft])

  const loadDirectory = useCallback(async () => {
    setDirectoryLoading(true)
    setDirectoryError('')
    try {
      const response = await requestJson<{ rows?: CustomerDirectoryRow[] }>('/api/user-preferences/customer-directory')
      if (!Array.isArray(response.rows) || !response.rows.every(isDirectoryRow)) {
        setDirectoryRows(null)
        setDirectoryError('团队客户配置响应不完整，请重新读取。')
        return
      }
      setDirectoryRows(response.rows)
    } catch (error) {
      setDirectoryError(requestErrorMessage(error, '无法读取团队客户配置，请重试。'))
    } finally {
      setDirectoryLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDirectory()
  }, [loadDirectory])

  const dirty = draft.defaultAllCustomers !== savedDraft.defaultAllCustomers
    || !sameIds(draft.responsibleCustomerIds, savedDraft.responsibleCustomerIds)
    || !sameIds(draft.defaultCustomerIds, savedDraft.defaultCustomerIds)
  const defaultSelectionInvalid = !draft.defaultAllCustomers && draft.defaultCustomerIds.length === 0
  const directoryTableRows = useMemo(
    () => (directoryRows ?? []) as CustomerDirectoryTableRow[],
    [directoryRows],
  )

  async function save() {
    if (defaultSelectionInvalid) {
      setSaveError('请选择至少一个“我的默认客户”，或改为默认打开全部客户。')
      return
    }
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const response = await putJson<CustomerWorkspacePreferenceResponse>('/api/user-preferences/customer-workspace', {
        responsibleCustomerIds: draft.responsibleCustomerIds,
        defaultCustomerIds: draft.defaultAllCustomers ? [] : draft.defaultCustomerIds,
        defaultAllCustomers: draft.defaultAllCustomers,
      })
      onUserPreferencesChange(response)
      const responseUser = { ...user, ...response }
      const persisted = draftFromUser(responseUser, customers)
      setSavedDraft(persisted)
      setDraft(persisted)
      setSyncedSourceKey(preferenceSourceKey)
      setSaveMessage('个人客户偏好已保存。')
      void loadDirectory()
    } catch (error) {
      setSaveError(requestErrorMessage(error, '保存个人客户偏好失败，请重试。'))
    } finally {
      setSaving(false)
    }
  }

  return <div className="customer-workspace-preferences">
    <PlanModelPreference user={user} onUserPreferencesChange={onUserPreferencesChange} />
    <Panel title="我的客户工作区" titleHint="此处编辑本人的客户分工与默认顺序，不改变客户数据权限。">
      <div className="customer-workspace-preferences__editor">
        {(initialStaleResponsible.length || initialStaleDefaults.length) ? <p className="customer-workspace-preferences__stale" role="status">
          已保存的 {initialStaleResponsible.length + initialStaleDefaults.length} 个客户当前不在可选范围内；保存后会按当前可选客户更新。
        </p> : null}
        <OrderedCustomerPicker
          customers={customers}
          disabled={saving}
          hint="可多选，通过拖动或上下箭头调整优先顺序。"
          label="我负责的客户"
          onChange={(responsibleCustomerIds) => { setDraft((current) => ({ ...current, responsibleCustomerIds })); setSaveError(''); setSaveMessage('') }}
          selectedIds={draft.responsibleCustomerIds}
        />
        <section className="customer-workspace-defaults" aria-label="默认客户设置">
          <CheckboxField
            checked={draft.defaultAllCustomers}
            disabled={saving}
            label="默认打开全部客户"
            onCheckedChange={(defaultAllCustomers) => { setDraft((current) => ({ ...current, defaultAllCustomers })); setSaveError(''); setSaveMessage('') }}
          />
          <OrderedCustomerPicker
            customers={customers}
            disabled={saving || draft.defaultAllCustomers}
            hint="进入计划与订单时同时显示所选客户，按保存顺序排列；开启全部客户时不使用此筛选。"
            label="我的默认客户"
            onChange={(defaultCustomerIds) => { setDraft((current) => ({ ...current, defaultCustomerIds })); setSaveError(''); setSaveMessage('') }}
            selectedIds={draft.defaultCustomerIds}
          />
        </section>
        {saveError ? <ErrorState message={saveError} /> : null}
        {saveMessage ? <p className="customer-workspace-preferences__success" role="status">{saveMessage}</p> : null}
        <div className="customer-workspace-preferences__actions">
          {dirty && !saving ? <small aria-live="polite">有未保存的修改</small> : null}
          <Button disabled={saving || !dirty} icon={<Save aria-hidden="true" size={15} />} onClick={() => void save()} variant="primary">{saving ? '正在保存' : '保存个人偏好'}</Button>
        </div>
      </div>
    </Panel>
    <Panel title="团队客户配置" titleHint="所有 Stoka 用户均可查看客户分工和默认顺序。此处只能编辑自己的配置。">
      {directoryLoading && directoryRows === null ? <LoadingState message="正在读取团队客户配置" /> : null}
      {directoryError ? <ErrorState action={<Button icon={<RefreshCw aria-hidden="true" size={14} />} onClick={() => void loadDirectory()}>重新读取</Button>} message={directoryError} /> : null}
      {directoryRows && !directoryError ? <DataTable
        ariaLabel="团队客户配置"
        columns={[
          { key: 'user', title: '用户', width: 'identity', render: (raw) => { const row = raw as CustomerDirectoryTableRow; return <span>{row.displayName || '待关联用户'}{row.isCurrentUser ? '（我）' : ''}</span> } },
          { key: 'status', title: '状态', width: 'status', render: (raw) => statusLabel((raw as CustomerDirectoryTableRow).status) },
          { key: 'responsible', title: '负责客户', width: 'wide-content', render: (raw) => orderedCustomerReferences((raw as CustomerDirectoryTableRow).responsibleCustomers) },
          { key: 'defaults', title: '默认客户', width: 'wide-content', render: (raw) => { const row = raw as CustomerDirectoryTableRow; return row.defaultAllCustomers ? '全部客户' : orderedCustomerReferences(row.defaultCustomers) } },
          { key: 'updated', title: '更新时间', width: 'date', render: (raw) => updatedLabel((raw as CustomerDirectoryTableRow).updatedAt) },
        ]}
        empty="暂无团队客户配置"
        rows={directoryTableRows}
      /> : null}
    </Panel>
  </div>
}
