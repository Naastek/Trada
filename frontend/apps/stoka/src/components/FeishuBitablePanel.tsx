import { HelpTip } from '@trada/ui/surfaces'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { MotionSurface } from '@trada/ui/motion'
import { AlertTriangle, ChevronDown, RefreshCw, Save, Settings2, Table2, Unplug } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { postJson, putJson, requestErrorMessage, requestJson, rows } from '../api/client'
import { dispatchToast } from './toastEvents'
import { publishFeishuSyncStatus, subscribeFeishuSyncStatus } from '../feishuSyncEvents'
import { Button, FieldFrame, FormActions, FormGrid, Modal, ModalActions, Panel, Stack } from './Primitives'
import {
  constrainMappingToFieldNames,
  displayFeishuCapability,
  fallbackUnconfiguredStatus,
  FEISHU_CAPABILITY_LABELS,
  fieldNamesForTable,
  fieldOptionsForTable,
  isFeishuBitablePublicStatus,
  isFeishuBitableSyncSummary,
  mappingHasSelection,
  mappingSummary,
  ORDER_MAPPING_FIELDS,
  parseFeishuBitableLocator,
  PLAN_MAPPING_FIELDS,
  type FeishuBitablePublicStatus,
} from '../feishuBitable'
import {
  buildFeishuSettingsDraft,
  FEISHU_SETTINGS_DRAFT_SAVE_DELAY_MS,
  feishuSettingsDraftSections,
  panelHasFeishuDraft,
  pruneRefreshedFeishuDraft,
  readFeishuSettingsDraft,
  writeFeishuSettingsDraft,
} from '../feishuBitableDraft'
import {
  closeFeishuSettingsPanel,
  openFeishuBitableSettings,
  openFeishuSettingsPanel,
  readFeishuSettingsPanel,
  type FeishuSettingsPanel,
} from '../settingsQuery'
import { DataTable } from './TableSystem'
import type { Customer, Product, WarehouseRow } from '../types'
import { kg, productPackageUnit } from '../utils/format'
import { productSpecification } from '../productSpecification'
import './feishuBitablePanel.css'
import './feishuWorkspace.css'

type BitablePreviewRow = {
  recordId: string
  sourceBoxQty: string
  customerId: string
  productId: string
  warehouseId: string
  qtyTon: string
  boxQty: number
  packageUnit?: string
  packageWeightKg?: string
  planStartDate?: string
  planEndDate?: string
  outboundDate?: string
}

type BitablePreview = {
  table: 'plans' | 'orders'
  mode: string
  recordsRead: number
  validCount: number
  issues: Array<{ table: 'plans' | 'orders'; recordId?: string; message: string }>
  rows: BitablePreviewRow[]
  truncated: boolean
}

type MappingDetectionTable = {
  tableId: string | null
  productField: string | null
  sourceProducts: string[]
  pendingProducts: Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>
  recordsRead: number | null
  error: string | null
}

type MappingDetection = {
  tables: {
    plans: MappingDetectionTable
    orders: MappingDetectionTable
  }
}

function stokaProductLabel(product: Product) {
  const specification = productSpecification(product)?.trim() || '未填规格说明'
  const packageUnit = productPackageUnit(product)
  const conversion = Number(product.box_weight_kg) > 0 ? `${kg(product.box_weight_kg)} kg/${packageUnit}` : '重量换算待配置'
  return `${product.product_name}（${product.product_code} · ${specification} · ${conversion}）`
}

function isMappingDetection(value: unknown): value is MappingDetection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const tables = (value as { tables?: unknown }).tables
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) return false
  return ['plans', 'orders'].every((key) => {
    const table = (tables as Record<string, unknown>)[key]
    return Boolean(table && typeof table === 'object' && !Array.isArray(table)
      && Array.isArray((table as { sourceProducts?: unknown }).sourceProducts)
      && Array.isArray((table as { pendingProducts?: unknown }).pendingProducts))
  })
}

function sourceProductsForCurrentMapping(
  table: MappingDetectionTable | undefined,
  tableId: string,
  productField: string,
) {
  if (!table || !mappingDetectionMatchesCurrentConfig(table, tableId, productField)) return []
  return table.sourceProducts
}

function mappingDetectionMatchesCurrentConfig(
  table: MappingDetectionTable | undefined,
  tableId: string,
  productField: string,
) {
  return Boolean(table
    && table.tableId === (tableId || null)
    && table.productField === (productField || null))
}

function pendingProductMappingsForCurrentDraft(
  sourceProducts: string[],
  mapping: Record<string, string>,
  products: Product[],
): Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }> {
  const activeProductIds = new Set(products.filter((product) => product.status === 'active' && product.storage_state !== 'pending').map((product) => product.id))
  return sourceProducts.reduce<Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>>((pending, sourceValue) => {
    const targetId = mapping[sourceValue]?.trim()
    if (!targetId) pending.push({ sourceValue, reason: 'unmapped' })
    else if (!activeProductIds.has(targetId)) pending.push({ sourceValue, reason: 'target_unavailable' })
    return pending
  }, [])
}

function mappingDetectionTableSummary(
  label: string,
  table: MappingDetectionTable,
  pendingProducts: Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>,
  isCurrentConfig: boolean,
) {
  if (!isCurrentConfig) return `${label}：检测结果对应的表格或产品列已变更，请刷新待匹配项`
  if (table.error) return `${label}：检测未完成，${table.error}`
  if (table.recordsRead === null) return `${label}：尚未检测（请先选择产品列并保存表格配置）`
  if (!pendingProducts.length) return `${label}：已读取 ${table.recordsRead} 条记录，暂无待匹配产品`
  return `${label}：已读取 ${table.recordsRead} 条记录，${pendingProducts.length} 个产品待手动匹配`
}

function fieldSelectOptions(fieldNames: string[]) {
  return fieldNames.map((name) => ({ value: name, label: name }))
}

function mappingSelectValue(stored: string | undefined, fieldNames: string[]): string {
  const value = stored?.trim() ?? ''
  return fieldNames.includes(value) ? value : ''
}

function tableOptions(status: FeishuBitablePublicStatus | null, currentId: string) {
  const discovered = status?.discoveredTables ?? []
  const options = discovered.map((table) => ({
    value: table.tableId,
    label: `${table.tableName}（${table.tableId}）`,
  }))
  if (currentId && !options.some((option) => option.value === currentId)) {
    options.unshift({ value: currentId, label: currentId })
  }
  return options
}

function HelpInput({
  label,
  description,
  value,
  onChange,
  placeholder,
  type = 'text',
  autoComplete,
}: {
  label: string
  description?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  autoComplete?: string
}) {
  return (
    <FieldFrame label={label} description={description}>
      <input
        autoComplete={autoComplete}
        placeholder={placeholder}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  )
}

function HelpSelect({
  label,
  description,
  value,
  onChange,
  options,
  emptyLabel,
  required = false,
}: {
  label: string
  description?: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  emptyLabel: string
  required?: boolean
}) {
  return (
    <FieldFrame label={label} description={description} highlight={required && !value ? 'required' : false}>
      <ChoiceSelectControl
        ariaLabel={label}
        label={label}
        selectedValues={value ? [value] : []}
        onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
        options={options}
        allLabel={emptyLabel}
        required={required}
        sortOptions={false}
      />
    </FieldFrame>
  )
}

function displayFeishuTime(value: string | null, emptyLabel: string) {
  if (!value) return emptyLabel
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date) + ' · 北京时间'
}

function StatusSummary({
  status,
  extraActions,
}: {
  status: FeishuBitablePublicStatus
  extraActions?: ReactNode
}) {
  const capability = displayFeishuCapability(status)
  const summary = status.lastSyncSummary
  const issues = summary?.mappingIssues ?? []
  const syncLabels: Record<string, string> = { success: '同步完成', partial: '部分同步成功', failed: '同步失败' }
  const syncLabel = status.lastSyncStatus
    ? syncLabels[status.lastSyncStatus] ?? '同步状态待确认'
    : '尚未同步'
  return (
    <div className="feishu-summary">
      <div className="feishu-summary__overview">
        <div className="feishu-summary__connection">
          <span className="muted">接入状态</span>
          <strong>{FEISHU_CAPABILITY_LABELS[capability]}</strong>
          {status.mode === 'mock' ? <span className="muted">本地 Mock</span> : null}
        </div>
        <span className="feishu-summary__time muted">
          上次探测 {displayFeishuTime(status.lastProbeAt, '尚未探测')}
        </span>
      </div>
      <div className="feishu-summary__tables">
        {(['plans', 'orders'] as const).map((table) => (
          <div key={table} className="feishu-summary__table">
            <span className="muted">{table === 'plans' ? '计划表' : '订单表'}</span>
            <span>{status.tables[table].tableName || status.tables[table].tableId || '未配置'}</span>
            {(status.tables[table].missingFieldLabels ?? []).length ? (
              <span className="muted">缺列：{status.tables[table].missingFieldLabels.join('、')}</span>
            ) : null}
          </div>
        ))}
      </div>
      <div className="feishu-summary__sync" aria-live="polite">
        <div className="feishu-summary__overview">
          <strong>{syncLabel}</strong>
          <span className="feishu-summary__time muted">上次同步 {displayFeishuTime(status.lastSyncAt, '尚未同步')}</span>
        </div>
        {summary ? (
          <div className="feishu-summary__counts muted">
            <span>计划：读取 {summary.plansRead} · 写入 {summary.plansUpserted} · 移除 {summary.plansRemoved}</span>
            <span>订单：读取 {summary.ordersRead} · 写入 {summary.ordersUpserted} · 移除 {summary.ordersRemoved}</span>
          </div>
        ) : null}
        {status.lastSyncError ? <ErrorState className="feishu-summary__error" message={status.lastSyncError} /> : null}
      </div>
      {issues.length ? (
        <details className="feishu-summary__details">
          <summary>
            <strong>查看异常明细（{issues.length} 项）</strong>
            <span className="muted">{(['plans', 'orders'] as const).map((table) => `${table === 'plans' ? '计划表' : '订单表'} ${issues.filter((issue) => issue.table === table).length} 项`).join(' · ')}</span>
          </summary>
          <div className="feishu-summary__issues" role="region" aria-label="同步异常明细" tabIndex={0}>
            {(['plans', 'orders'] as const).map((table) => {
              const tableIssues = issues.filter((issue) => issue.table === table)
              if (!tableIssues.length) return null
              return (
                <section key={table}>
                  <h4>{table === 'plans' ? '计划表' : '订单表'} · {tableIssues.length} 项</h4>
                  <ol>
                    {tableIssues.map((issue, index) => (
                      <li key={`${issue.recordId ?? 'table'}-${index}`}>
                        <span>{issue.message}</span>
                        {issue.recordId ? <small className="muted">飞书记录：{issue.recordId}</small> : null}
                      </li>
                    ))}
                  </ol>
                </section>
              )
            })}
          </div>
        </details>
      ) : null}
      {status.lastProbeError ? <ErrorState className="feishu-summary__error" title="连接探测异常" message={status.lastProbeError} /> : null}
      {status.notes.length ? <div className="feishu-summary__notes muted">{status.notes.map((note) => <p key={note}>{note}</p>)}</div> : null}
      <details className="feishu-summary__details">
        <summary>连接详情</summary>
        <dl className="feishu-summary__credentials">
          <div><dt>App ID</dt><dd>{status.appIdMasked || '未配置'}</dd></div>
          <div><dt>App Secret</dt><dd>{status.appSecretConfigured ? '已配置' : '未配置'}</dd></div>
          <div><dt>表格 Token</dt><dd>{status.bitableAppTokenMasked || '未配置'}</dd></div>
        </dl>
      </details>
      {extraActions}
    </div>
  )
}

function workspaceIssues(status: FeishuBitablePublicStatus) {
  const configuredTables = (['plans', 'orders'] as const).filter((table) => status.tables[table].configured)
  const issues = (status.lastSyncSummary?.mappingIssues ?? []).filter((issue) => status.tables[issue.table].configured)
  const missingFields = configuredTables.flatMap((table) => status.tables[table].missingFieldLabels ?? [])
  const incompleteMappings = configuredTables.filter((table) => !status.tables[table].fieldMappingComplete)
  const tableReadErrors = configuredTables.filter((table) => Boolean(status.tables[table].lastError))
  return {
    count: issues.length + missingFields.length + incompleteMappings.length + tableReadErrors.length + Number(Boolean(status.lastSyncError)) + Number(Boolean(status.lastProbeError)),
    label: issues.length || missingFields.length || incompleteMappings.length || tableReadErrors.length || status.lastSyncError || status.lastProbeError
      ? '需要处理'
      : '状态正常',
  }
}

function WorkspaceFeishuStrip({
  status,
  busy,
  canPreviewPlans,
  canPreviewOrders,
  previewingTable,
  onOpenSettings,
  onRefresh,
  onPreview,
}: {
  status: FeishuBitablePublicStatus
  busy: boolean
  canPreviewPlans: boolean
  canPreviewOrders: boolean
  previewingTable: 'plans' | 'orders' | null
  onOpenSettings: () => void
  onRefresh: () => void
  onPreview: (table: 'plans' | 'orders') => void
}) {
  const [expanded, setExpanded] = useState(false)
  const capability = displayFeishuCapability(status)
  const issues = workspaceIssues(status)
  const syncLabels: Record<string, string> = { success: '同步完成', partial: '部分同步成功', failed: '同步失败' }
  const syncLabel = status.lastSyncStatus ? syncLabels[status.lastSyncStatus] ?? '同步状态待确认' : '尚未同步'
  const connectionLabel = !status.credentialsConfigured || !status.bitableAppTokenConfigured
    ? '连接未配置'
    : !(['plans', 'orders'] as const).some((table) => status.tables[table].configured)
      ? '尚未选择计划或订单表'
      : FEISHU_CAPABILITY_LABELS[capability]

  return (
    <MotionSurface as="section" className={`feishu-workspace ${expanded ? 'is-expanded' : ''}`} variant="notice">
      <div className="feishu-workspace__bar">
        <button
          aria-controls="feishu-workspace-detail"
          aria-expanded={expanded}
          className="feishu-workspace__toggle"
          onClick={() => setExpanded((value) => !value)}
          type="button"
        >
          <span className="feishu-workspace__icon" aria-hidden="true"><Table2 size={16} /></span>
          <span className="feishu-workspace__copy">
            <strong>飞书计划与订单</strong>
            <span className="feishu-workspace__status" role="status" aria-atomic="true">
              {connectionLabel}{status.mode === 'mock' ? ' · 本地 Mock' : ''} · {syncLabel}
            </span>
          </span>
          {issues.count ? (
            <span className="feishu-workspace__badge feishu-workspace__badge--alert" title="展开查看飞书连接或映射异常">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{issues.label} · {issues.count} 项</span>
            </span>
          ) : null}
          <ChevronDown className="feishu-workspace__chevron" size={16} aria-hidden="true" />
        </button>
        <Button className="feishu-workspace__settings" icon={<Settings2 size={15} />} onClick={onOpenSettings}>连接飞书多维表格</Button>
      </div>
      {expanded ? (
        <div id="feishu-workspace-detail" className="feishu-workspace__detail">
          <StatusSummary
            status={status}
            extraActions={(
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={onRefresh}>重新读取状态</Button>
                {canPreviewPlans ? <Button disabled={previewingTable !== null} onClick={() => onPreview('plans')}>{previewingTable === 'plans' ? '正在预览…' : '预览计划换算'}</Button> : null}
                {canPreviewOrders ? <Button disabled={previewingTable !== null} onClick={() => onPreview('orders')}>{previewingTable === 'orders' ? '正在预览…' : '预览订单换算'}</Button> : null}
              </FormActions>
            )}
          />
        </div>
      ) : null}
    </MotionSurface>
  )
}

function SettingsEditorRow({
  title,
  summary,
  hasDraft,
  actionLabel,
  onOpen,
}: {
  title: string
  summary: string
  hasDraft: boolean
  actionLabel: string
  onOpen: () => void
}) {
  return (
    <section className="setting-row setting-row--wide">
      <span>
        <strong>{title}</strong>
        <small>
          {summary}
          {hasDraft ? ' · 有未完成草稿' : ''}
        </small>
      </span>
      <Button icon={<Settings2 size={15} />} onClick={onOpen}>{actionLabel}</Button>
    </section>
  )
}

export function FeishuBitablePanel({
  variant,
  canManage = false,
  canSync = false,
  draftOwnerId = '',
  onSynced,
  onOpenSettings,
  inPlaceSettings = false,
}: {
  variant: 'workspace' | 'settings'
  canManage?: boolean
  canSync?: boolean
  draftOwnerId?: string
  onSynced?: () => Promise<void>
  onOpenSettings?: () => void
  /** Settings is rendered inside a workspace Modal; never mutate its background URL. */
  inPlaceSettings?: boolean
}) {
  const [status, setStatus] = useState<FeishuBitablePublicStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [bitableAppToken, setBitableAppToken] = useState('')
  const [planTableId, setPlanTableId] = useState('')
  const [orderTableId, setOrderTableId] = useState('')
  const [planMapping, setPlanMapping] = useState<Record<string, string>>({})
  const [planProductMapping, setPlanProductMapping] = useState<Record<string, string>>({})
  const [planCustomerMapping, setPlanCustomerMapping] = useState<Record<string, string>>({})
  const [planWarehouseMapping, setPlanWarehouseMapping] = useState<Record<string, string>>({})
  const [orderMapping, setOrderMapping] = useState<Record<string, string>>({})
  const [orderProductMapping, setOrderProductMapping] = useState<Record<string, string>>({})
  const [orderCustomerMapping, setOrderCustomerMapping] = useState<Record<string, string>>({})
  const [orderWarehouseMapping, setOrderWarehouseMapping] = useState<Record<string, string>>({})
  const [products, setProducts] = useState<Product[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([])
  const [preview, setPreview] = useState<BitablePreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewingTable, setPreviewingTable] = useState<'plans' | 'orders' | null>(null)
  const [mappingDetection, setMappingDetection] = useState<MappingDetection | null>(null)
  const [mappingDetectionError, setMappingDetectionError] = useState('')
  const [detectingMappings, setDetectingMappings] = useState(false)
  const [panel, setPanel] = useState<FeishuSettingsPanel | null>(() => (
    variant === 'settings' && canManage && !inPlaceSettings ? readFeishuSettingsPanel() : null
  ))
  const [draftSavedAt, setDraftSavedAt] = useState('')
  const persistReadyRef = useRef(false)
  const statusRequestRef = useRef(0)
  const statusInitializedRef = useRef(false)
  const formRef = useRef({
    appId,
    bitableAppToken,
    planTableId,
    orderTableId,
    planMapping,
    planProductMapping,
    planCustomerMapping,
    planWarehouseMapping,
    orderMapping,
    orderProductMapping,
    orderCustomerMapping,
    orderWarehouseMapping,
  })
  const persistDraftNowRef = useRef<() => void>(() => undefined)

  useLayoutEffect(() => {
    formRef.current = {
      appId,
      bitableAppToken,
      planTableId,
      orderTableId,
      planMapping,
      planProductMapping,
      planCustomerMapping,
      planWarehouseMapping,
      orderMapping,
      orderProductMapping,
      orderCustomerMapping,
      orderWarehouseMapping,
    }
  })

  const refreshMasterData = useCallback(async () => {
    const [nextProducts, nextCustomers, nextWarehouses] = await Promise.all([
      rows<Product>('/api/products'), rows<Customer>('/api/customers'), rows<WarehouseRow>('/api/warehouses'),
    ])
    setProducts(Array.isArray(nextProducts) ? nextProducts : [])
    setCustomers(Array.isArray(nextCustomers) ? nextCustomers : [])
    setWarehouses(Array.isArray(nextWarehouses) ? nextWarehouses : [])
  }, [])

  useEffect(() => {
    let active = true
    rows<Product>('/api/products')
      .then((data) => {
        if (!active) return
        setProducts(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        // Silently ignore
      })
    rows<Customer>('/api/customers')
      .then((data) => {
        if (!active) return
        setCustomers(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        // Silently ignore
      })
    rows<WarehouseRow>('/api/warehouses')
      .then((data) => {
        if (!active) return
        setWarehouses(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        // A missing lookup must not silently manufacture a warehouse mapping.
      })
    return () => {
      active = false
    }
  }, [])

  const applyStatus = useCallback((next: FeishuBitablePublicStatus, draft = variant === 'settings' ? readFeishuSettingsDraft(draftOwnerId) : null) => {
    const nextPlanTableId = draft?.planTableId ?? next.tables.plans.tableId ?? ''
    const nextOrderTableId = draft?.orderTableId ?? next.tables.orders.tableId ?? ''
    const planFields = fieldNamesForTable(next, nextPlanTableId)
    const orderFields = fieldNamesForTable(next, nextOrderTableId)
    const nextPlanMapping = draft?.planMapping ?? next.mapping.plans
    const nextPlanProductMapping = draft?.planProductMapping ?? next.mapping.plans.productMapping ?? {}
    const nextPlanCustomerMapping = draft?.planCustomerMapping ?? next.mapping.plans.customerMapping ?? {}
    const nextPlanWarehouseMapping = draft?.planWarehouseMapping ?? next.mapping.plans.warehouseMapping ?? {}
    const nextOrderMapping = draft?.orderMapping ?? next.mapping.orders
    const nextOrderProductMapping = draft?.orderProductMapping ?? next.mapping.orders.productMapping ?? {}
    const nextOrderCustomerMapping = draft?.orderCustomerMapping ?? next.mapping.orders.customerMapping ?? {}
    const nextOrderWarehouseMapping = draft?.orderWarehouseMapping ?? next.mapping.orders.warehouseMapping ?? {}
    setStatus(next)
    setAppId(draft?.appId ?? next.appId ?? '')
    setPlanTableId(nextPlanTableId)
    setOrderTableId(nextOrderTableId)
    setPlanMapping(planFields.length ? constrainMappingToFieldNames(nextPlanMapping, planFields, PLAN_MAPPING_FIELDS) : { ...nextPlanMapping })
    setPlanProductMapping({ ...nextPlanProductMapping })
    setPlanCustomerMapping({ ...nextPlanCustomerMapping })
    setPlanWarehouseMapping({ ...nextPlanWarehouseMapping })
    setOrderMapping(orderFields.length ? constrainMappingToFieldNames(nextOrderMapping, orderFields, ORDER_MAPPING_FIELDS) : { ...nextOrderMapping })
    setOrderProductMapping({ ...nextOrderProductMapping })
    setOrderCustomerMapping({ ...nextOrderCustomerMapping })
    setOrderWarehouseMapping({ ...nextOrderWarehouseMapping })
    setBitableAppToken(draft?.bitableAppToken ?? '')
    setAppSecret('')
    setDraftSavedAt(draft?.updatedAt ?? '')
  }, [draftOwnerId, variant])

  const loadStatus = useCallback(async () => {
    const requestId = ++statusRequestRef.current
    persistReadyRef.current = false
    setLoading(true)
    setError('')
    try {
      const payload = await requestJson<unknown>('/api/feishu-bitable/status')
      if (requestId !== statusRequestRef.current) return
      if (!isFeishuBitablePublicStatus(payload)) {
        applyStatus(fallbackUnconfiguredStatus())
        return
      }
      applyStatus(payload)
      statusInitializedRef.current = true
    } catch (loadError) {
      if (requestId !== statusRequestRef.current) return
      setStatus(null)
      setError(requestErrorMessage(loadError, '无法读取飞书多维表格接入状态'))
    } finally {
      if (requestId === statusRequestRef.current) {
        persistReadyRef.current = true
        setLoading(false)
      }
    }
  }, [applyStatus])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  useEffect(() => subscribeFeishuSyncStatus(draftOwnerId, (next) => {
    // A completed sync supersedes an older status read. Only initialize forms
    // once; subsequent external syncs must not replace unsaved mapping drafts.
    statusRequestRef.current += 1
    if (!statusInitializedRef.current) applyStatus(next)
    else setStatus(next)
    statusInitializedRef.current = true
    persistReadyRef.current = true
    setLoading(false)
    setError('')
  }), [applyStatus, draftOwnerId])

  const detectPendingMappings = useCallback(async (showToast = false) => {
    if (!canManage) return
    setDetectingMappings(true)
    setMappingDetectionError('')
    try {
      const [payload] = await Promise.all([
        postJson<unknown>('/api/feishu-bitable/detect-mappings', {}),
        refreshMasterData(),
      ])
      if (!isMappingDetection(payload)) throw new Error('检测后未返回可用的待匹配产品结果')
      setMappingDetection(payload)
      const failedTables = (['plans', 'orders'] as const).filter((table) => payload.tables[table].error)
      if (failedTables.length) {
        const labels = failedTables.map((table) => table === 'plans' ? '计划表' : '订单表').join('、')
        const message = `${labels}待匹配产品检测未完成，请查看检测结果后重试。`
        setMappingDetectionError(message)
        if (showToast) dispatchToast(message, 'error')
      } else if (showToast) {
        dispatchToast('已刷新飞书待匹配产品；请逐项手动选择 Stoka SKU。', 'info')
      }
    } catch (detectionError) {
      const message = requestErrorMessage(detectionError, '无法检测飞书待匹配产品')
      setMappingDetectionError(message)
      if (showToast) dispatchToast(message, 'error')
    } finally {
      setDetectingMappings(false)
    }
  }, [canManage, refreshMasterData])

  const liveDraft = useMemo(() => {
    if (!status) return null
    return buildFeishuSettingsDraft({
      status,
      appId,
      bitableAppToken,
      planTableId,
      orderTableId,
      planMapping,
      planProductMapping,
      planCustomerMapping,
      planWarehouseMapping,
      orderMapping,
      orderProductMapping,
      orderCustomerMapping,
      orderWarehouseMapping,
    })
  }, [status, appId, bitableAppToken, planTableId, orderTableId, planMapping, planProductMapping, planCustomerMapping, planWarehouseMapping, orderMapping, orderProductMapping, orderCustomerMapping, orderWarehouseMapping])

  const detectedPlanSourceProducts = useMemo(() => sourceProductsForCurrentMapping(
    mappingDetection?.tables.plans,
    planTableId,
    planMapping.product?.trim() ?? '',
  ), [mappingDetection, planMapping.product, planTableId])
  const planDetectionMatchesCurrentConfig = useMemo(() => mappingDetectionMatchesCurrentConfig(
    mappingDetection?.tables.plans,
    planTableId,
    planMapping.product?.trim() ?? '',
  ), [mappingDetection, planMapping.product, planTableId])
  const detectedOrderSourceProducts = useMemo(() => sourceProductsForCurrentMapping(
    mappingDetection?.tables.orders,
    orderTableId,
    orderMapping.product?.trim() ?? '',
  ), [mappingDetection, orderMapping.product, orderTableId])
  const orderDetectionMatchesCurrentConfig = useMemo(() => mappingDetectionMatchesCurrentConfig(
    mappingDetection?.tables.orders,
    orderTableId,
    orderMapping.product?.trim() ?? '',
  ), [mappingDetection, orderMapping.product, orderTableId])

  const discoveredProductOptions = useMemo(() => {
    const selectedField = planMapping.product?.trim()
    const options = selectedField ? fieldOptionsForTable(status, planTableId, selectedField) : []
    const fromMapping = Object.keys(planProductMapping)
    return Array.from(new Set([...options, ...fromMapping, ...detectedPlanSourceProducts])).filter(Boolean)
  }, [planMapping.product, status, planTableId, planProductMapping, detectedPlanSourceProducts])

  const discoveredPlanCustomerOptions = useMemo(() => {
    const selectedField = planMapping.customer?.trim()
    const options = selectedField ? fieldOptionsForTable(status, planTableId, selectedField) : []
    const fromMapping = Object.keys(planCustomerMapping)
    const fromIssues = (selectedField && fieldNamesForTable(status, planTableId).includes(selectedField) ? [] : status?.lastSyncSummary?.mappingIssues ?? [])
      .filter((issue) => issue.table === 'plans')
      .map((issue) => {
        const match = issue.message.match(/客户“([^”]+)”无法匹配/)
        return match ? match[1] : null
      })
      .filter(Boolean) as string[]
    return Array.from(new Set([...options, ...fromMapping, ...fromIssues])).filter(Boolean)
  }, [planMapping.customer, status, planTableId, planCustomerMapping])

  const discoveredOrderCustomerOptions = useMemo(() => {
    const selectedField = orderMapping.customer?.trim()
    const options = selectedField ? fieldOptionsForTable(status, orderTableId, selectedField) : []
    const fromMapping = Object.keys(orderCustomerMapping)
    const fromIssues = (selectedField && fieldNamesForTable(status, orderTableId).includes(selectedField) ? [] : status?.lastSyncSummary?.mappingIssues ?? [])
      .filter((issue) => issue.table === 'orders')
      .map((issue) => {
        const match = issue.message.match(/客户“([^”]+)”无法匹配/)
        return match ? match[1] : null
      })
      .filter(Boolean) as string[]
    return Array.from(new Set([...options, ...fromMapping, ...fromIssues])).filter(Boolean)
  }, [orderMapping.customer, status, orderTableId, orderCustomerMapping])

  const discoveredOrderProductOptions = useMemo(() => {
    const selectedField = orderMapping.product?.trim()
    const options = selectedField ? fieldOptionsForTable(status, orderTableId, selectedField) : []
    const fromMapping = Object.keys(orderProductMapping)
    return Array.from(new Set([...options, ...fromMapping, ...detectedOrderSourceProducts])).filter(Boolean)
  }, [orderMapping.product, status, orderTableId, orderProductMapping, detectedOrderSourceProducts])

  const discoveredPlanWarehouseOptions = useMemo(() => {
    const field = planMapping.warehouse?.trim()
    return Array.from(new Set([
      ...(field ? fieldOptionsForTable(status, planTableId, field) : []),
      ...Object.keys(planWarehouseMapping),
    ])).filter(Boolean)
  }, [planMapping.warehouse, planTableId, planWarehouseMapping, status])
  const discoveredOrderWarehouseOptions = useMemo(() => {
    const field = orderMapping.warehouse?.trim()
    return Array.from(new Set([
      ...(field ? fieldOptionsForTable(status, orderTableId, field) : []),
      ...Object.keys(orderWarehouseMapping),
    ])).filter(Boolean)
  }, [orderMapping.warehouse, orderTableId, orderWarehouseMapping, status])

  const stokaProductSelectOptions = useMemo(() => {
    const list = Array.isArray(products) ? products : []
    return list
      .filter((p) => p && p.status === 'active' && p.storage_state !== 'pending')
      .map((p) => ({
        value: p.id,
        label: stokaProductLabel(p),
      }))
  }, [products])


  const stokaCustomerSelectOptions = useMemo(() => {
    const list = Array.isArray(customers) ? customers : []
    return list.map((c) => ({
      value: c.id,
      label: `${c.customer_name}（${c.customer_code}）`,
    }))
  }, [customers])

  const stokaWarehouseSelectOptions = useMemo(() => (Array.isArray(warehouses) ? warehouses : [])
    .filter((warehouse) => warehouse.status === 'active')
    .map((warehouse) => ({ value: warehouse.id, label: `${warehouse.warehouse_name}（${warehouse.port_name || warehouse.warehouse_code}）` })), [warehouses])
  const customerNameById = useMemo(() => new Map(customers.map((customer) => [customer.id, customer.customer_name])), [customers])
  const productNameById = useMemo(() => new Map(products.map((product) => [product.id, product.product_name])), [products])
  const warehouseNameById = useMemo(() => new Map(warehouses.map((warehouse) => [warehouse.id, warehouse.warehouse_name])), [warehouses])
  const pendingPlanProductMappings = useMemo(
    () => pendingProductMappingsForCurrentDraft(detectedPlanSourceProducts, planProductMapping, products),
    [detectedPlanSourceProducts, planProductMapping, products],
  )
  const pendingOrderProductMappings = useMemo(
    () => pendingProductMappingsForCurrentDraft(detectedOrderSourceProducts, orderProductMapping, products),
    [detectedOrderSourceProducts, orderProductMapping, products],
  )

  const draftSections = feishuSettingsDraftSections(liveDraft)

  const persistDraftNow = useCallback(() => {
    if (variant !== 'settings' || !canManage || !draftOwnerId || !status || !persistReadyRef.current) return
    const next = buildFeishuSettingsDraft({
      status,
      ...formRef.current,
    })
    writeFeishuSettingsDraft(draftOwnerId, next)
    setDraftSavedAt(next?.updatedAt ?? '')
  }, [canManage, draftOwnerId, status, variant])
  useLayoutEffect(() => { persistDraftNowRef.current = persistDraftNow }, [persistDraftNow])

  useEffect(() => {
    if (variant !== 'settings' || !canManage || !draftOwnerId || !status || !persistReadyRef.current) return
    const handle = window.setTimeout(() => {
      persistDraftNow()
    }, FEISHU_SETTINGS_DRAFT_SAVE_DELAY_MS)
    return () => window.clearTimeout(handle)
  }, [canManage, draftOwnerId, liveDraft, persistDraftNow, status, variant])

  useEffect(() => () => {
    persistDraftNowRef.current()
  }, [])

  const planOptions = useMemo(() => tableOptions(status, planTableId), [planTableId, status])
  const orderOptions = useMemo(() => tableOptions(status, orderTableId), [orderTableId, status])
  const planFieldNames = useMemo(() => fieldNamesForTable(status, planTableId), [planTableId, status])
  const orderFieldNames = useMemo(() => fieldNamesForTable(status, orderTableId), [orderTableId, status])

  function applyBitableLink(raw: string) {
    const locator = parseFeishuBitableLocator(raw)
    setBitableAppToken(raw)
    if (locator.tableId) setPlanTableId((current) => current || locator.tableId || '')
  }

  function applyTableId(raw: string, kind: 'plan' | 'order') {
    const locator = parseFeishuBitableLocator(raw)
    const tableId = locator.tableId ?? raw.trim()
    if (kind === 'plan') {
      setPlanTableId(tableId)
      setPlanProductMapping({})
      setPlanCustomerMapping({})
      setPlanWarehouseMapping({})
    } else {
      setOrderTableId(tableId)
      setOrderProductMapping({})
      setOrderCustomerMapping({})
      setOrderWarehouseMapping({})
    }
    if ((locator.kind === 'wiki' || locator.kind === 'base') && !bitableAppToken.trim()) {
      setBitableAppToken(raw)
    }
  }

  function selectPlanTable(tableId: string) {
    setPlanTableId(tableId)
    const fieldNames = fieldNamesForTable(status, tableId)
    setPlanMapping((current) => constrainMappingToFieldNames(current, fieldNames, PLAN_MAPPING_FIELDS))
    setPlanProductMapping({})
    setPlanCustomerMapping({})
    setPlanWarehouseMapping({})
  }

  function selectOrderTable(tableId: string) {
    setOrderTableId(tableId)
    const fieldNames = fieldNamesForTable(status, tableId)
    setOrderMapping((current) => constrainMappingToFieldNames(current, fieldNames, ORDER_MAPPING_FIELDS))
    setOrderProductMapping({})
    setOrderCustomerMapping({})
    setOrderWarehouseMapping({})
  }

  function jumpToSettings() {
    // The workspace supplies an in-place settings modal. Keep URL navigation as
    // a fallback for older callers which have not supplied that workspace action.
    if (onOpenSettings) {
      onOpenSettings()
      return
    }
    openFeishuBitableSettings()
  }

  function openPanel(next: FeishuSettingsPanel) {
    if (next === 'plan-mapping' || next === 'order-mapping') {
      void loadStatus()
      void refreshMasterData().catch(error => dispatchToast(requestErrorMessage(error, '无法刷新 Stoka 客户、产品和仓库，请重试'), 'error'))
    }
    if (!inPlaceSettings) openFeishuSettingsPanel(next)
    setPanel(next)
  }

  function handleClosePanel() {
    persistDraftNow()
    if (!inPlaceSettings) closeFeishuSettingsPanel()
    setPanel(null)
  }

  function discardPanelDraft(nextPanel: FeishuSettingsPanel) {
    if (!status) return
    if (nextPanel === 'credentials') {
      setAppId(status.appId ?? '')
      setAppSecret('')
      return
    }
    if (nextPanel === 'tables') {
      setBitableAppToken('')
      setPlanTableId(status.tables.plans.tableId ?? '')
      setOrderTableId(status.tables.orders.tableId ?? '')
      return
    }
    if (nextPanel === 'plan-mapping') {
      const resetPlans = status.mapping.plans
      const planFields = fieldNamesForTable(status, planTableId)
      setPlanMapping(planFields.length ? constrainMappingToFieldNames(resetPlans, planFields, PLAN_MAPPING_FIELDS) : { ...resetPlans })
      setPlanProductMapping({ ...(resetPlans.productMapping ?? {}) })
      setPlanCustomerMapping({ ...(resetPlans.customerMapping ?? {}) })
      setPlanWarehouseMapping({ ...(resetPlans.warehouseMapping ?? {}) })
      return
    }
    const resetOrders = status.mapping.orders
    const orderFields = fieldNamesForTable(status, orderTableId)
    setOrderMapping(orderFields.length ? constrainMappingToFieldNames(resetOrders, orderFields, ORDER_MAPPING_FIELDS) : { ...resetOrders })
    setOrderProductMapping({ ...(resetOrders.productMapping ?? {}) })
    setOrderCustomerMapping({ ...(resetOrders.customerMapping ?? {}) })
    setOrderWarehouseMapping({ ...(resetOrders.warehouseMapping ?? {}) })
  }

  async function savePanel(nextPanel: FeishuSettingsPanel) {
    setBusy(true)
    try {
      let payload: Record<string, unknown>
      if (nextPanel === 'credentials') {
        payload = { appId: appId.trim(), appSecret: appSecret.trim() || undefined }
      } else if (nextPanel === 'tables') {
        payload = {
          bitableAppToken: bitableAppToken.trim() || undefined,
          planTableId,
          orderTableId,
        }
      } else if (nextPanel === 'plan-mapping') {
        payload = {
          mapping: {
            plans: {
              ...constrainMappingToFieldNames(planMapping, planFieldNames, PLAN_MAPPING_FIELDS),
              productMapping: { ...planProductMapping },
              customerMapping: { ...planCustomerMapping },
              warehouseMapping: { ...planWarehouseMapping },
            },
            orders: status?.mapping.orders ?? {},
          },
          planTableId,
        }
      } else {
        payload = {
          mapping: {
            plans: status?.mapping.plans ?? {},
            orders: {
              ...constrainMappingToFieldNames(orderMapping, orderFieldNames, ORDER_MAPPING_FIELDS),
              productMapping: { ...orderProductMapping },
              customerMapping: { ...orderCustomerMapping },
              warehouseMapping: { ...orderWarehouseMapping },
            },
          },
          orderTableId,
        }
      }
      const saved = await putJson<unknown>('/api/feishu-bitable/settings', payload)
      if (!isFeishuBitablePublicStatus(saved)) throw new Error('保存后未返回真实接入状态')
      const publicSaved: FeishuBitablePublicStatus = saved
      persistReadyRef.current = false
      const remaining = nextPanel === 'credentials'
        ? buildFeishuSettingsDraft({
            status: publicSaved,
            appId: publicSaved.appId ?? '',
            bitableAppToken,
            planTableId,
            orderTableId,
            planMapping,
            planProductMapping,
            planCustomerMapping,
            planWarehouseMapping,
            orderMapping,
            orderProductMapping,
            orderCustomerMapping,
            orderWarehouseMapping,
          })
        : nextPanel === 'tables'
          ? buildFeishuSettingsDraft({
              status: publicSaved,
              appId,
              bitableAppToken: '',
              planTableId: publicSaved.tables.plans.tableId ?? '',
              orderTableId: publicSaved.tables.orders.tableId ?? '',
              planMapping,
            planProductMapping,
            planCustomerMapping,
            planWarehouseMapping,
            orderMapping,
            orderProductMapping,
            orderCustomerMapping,
            orderWarehouseMapping,
            })
          : nextPanel === 'plan-mapping'
            ? buildFeishuSettingsDraft({
                status: publicSaved,
                appId,
                bitableAppToken,
                planTableId,
                orderTableId,
                planMapping: { ...publicSaved.mapping.plans },
                planProductMapping: { ...(publicSaved.mapping.plans.productMapping ?? {}) },
                planCustomerMapping: { ...(publicSaved.mapping.plans.customerMapping ?? {}) },
                planWarehouseMapping: { ...(publicSaved.mapping.plans.warehouseMapping ?? {}) },
                orderMapping,
                orderProductMapping,
                orderCustomerMapping,
                orderWarehouseMapping,
              })
            : buildFeishuSettingsDraft({
                status: publicSaved,
                appId,
                bitableAppToken,
                planTableId,
                orderTableId,
                planMapping,
                planProductMapping,
                planCustomerMapping,
                planWarehouseMapping,
                orderMapping: { ...publicSaved.mapping.orders },
                orderProductMapping: { ...(publicSaved.mapping.orders.productMapping ?? {}) },
                orderCustomerMapping: { ...(publicSaved.mapping.orders.customerMapping ?? {}) },
                orderWarehouseMapping: { ...(publicSaved.mapping.orders.warehouseMapping ?? {}) },
              })
      writeFeishuSettingsDraft(draftOwnerId, remaining)
      applyStatus(publicSaved, remaining)
      persistReadyRef.current = true
      dispatchToast(
        nextPanel === 'credentials'
          ? '飞书应用凭证已保存。'
          : nextPanel === 'tables'
            ? '飞书多维表格已保存。'
            : nextPanel === 'plan-mapping'
              ? '计划列映射已保存。'
              : '订单列映射已保存。',
        'success',
      )
      return true
    } catch (saveError) {
      dispatchToast(requestErrorMessage(saveError, '保存飞书配置失败'), 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function saveTablesAndProbe() {
    if (!await savePanel('tables')) return
    await probe()
  }

  const probe = useCallback(async () => {
    persistDraftNow()
    setBusy(true)
    try {
      const payload = await postJson<unknown>('/api/feishu-bitable/probe', {})
      if (!isFeishuBitablePublicStatus(payload)) throw new Error('探测后未返回真实接入状态')
      persistReadyRef.current = false
      const remaining = readFeishuSettingsDraft(draftOwnerId)
      const refreshedDraft = pruneRefreshedFeishuDraft(remaining, payload)
      writeFeishuSettingsDraft(draftOwnerId, refreshedDraft)
      applyStatus(payload, refreshedDraft)
      persistReadyRef.current = true
      await detectPendingMappings()
      dispatchToast(payload.mode === 'mock' ? '已读取本地 Mock 表结构，仍不是真实飞书接入。' : '已刷新飞书字段与选项，请手动匹配新增客户、产品和仓库。', payload.mode === 'mock' ? 'info' : 'success')
    } catch (probeError) {
      dispatchToast(requestErrorMessage(probeError, '探测飞书多维表格失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }, [applyStatus, detectPendingMappings, draftOwnerId, loadStatus, persistDraftNow])

  const autoProbedRef = useRef('')
  useEffect(() => {
    if (panel !== 'plan-mapping' && panel !== 'order-mapping') {
      autoProbedRef.current = ''
      return
    }
    if (!canManage || busy || loading) return
    if (!status?.credentialsConfigured || !status?.bitableAppTokenConfigured) return
    const currentTableId = panel === 'plan-mapping' ? planTableId : orderTableId
    const savedTableId = status.tables[panel === 'plan-mapping' ? 'plans' : 'orders'].tableId
    if (!currentTableId || currentTableId !== savedTableId || bitableAppToken || appId !== (status.appId ?? '')) return
    const key = `${panel}:${currentTableId}`
    if (autoProbedRef.current === key) return
    autoProbedRef.current = key
    void probe()
  }, [appId, bitableAppToken, busy, canManage, loading, panel, planTableId, orderTableId, probe, status])

  const autoDetectedMappingsRef = useRef('')
  useEffect(() => {
    if (variant !== 'settings' || !canManage || !status?.credentialsConfigured || !status.bitableAppTokenConfigured) return
    const key = [
      status.tables.plans.tableId,
      status.mapping.plans.product,
      status.tables.orders.tableId,
      status.mapping.orders.product,
      status.lastProbeAt,
    ].join('|')
    if (!status.mapping.plans.product && !status.mapping.orders.product) return
    if (autoDetectedMappingsRef.current === key) return
    autoDetectedMappingsRef.current = key
    void detectPendingMappings()
  }, [canManage, detectPendingMappings, status, variant])

  async function previewConversion(table: 'plans' | 'orders') {
    setPreviewingTable(table)
    setPreviewError('')
    try {
      const payload = await postJson<BitablePreview>('/api/feishu-bitable/preview', { table })
      setPreview(payload)
    } catch (previewRequestError) {
      setPreview(null)
      setPreviewError(requestErrorMessage(previewRequestError, '无法预览飞书换算'))
    } finally {
      setPreviewingTable(null)
    }
  }

  async function sync(table?: 'plans' | 'orders') {
    setBusy(true)
    try {
      const payload = await postJson<{ status?: unknown; summary?: unknown }>('/api/feishu-bitable/sync', table ? { table } : {})
      if (!isFeishuBitablePublicStatus(payload.status) || !isFeishuBitableSyncSummary(payload.summary)) {
        throw new Error('同步后未返回完整的接入状态与同步结果，请重新读取状态')
      }
      publishFeishuSyncStatus(payload.status, draftOwnerId)
      persistReadyRef.current = false
      applyStatus(payload.status, readFeishuSettingsDraft(draftOwnerId))
      persistReadyRef.current = true
      const issues = payload.summary.mappingIssues
      if (issues.length) {
        dispatchToast(`${table === 'plans' ? '计划' : table === 'orders' ? '订单' : '计划和订单'}已刷新飞书字段与选项，但有 ${issues.length} 项同步问题，请检查列映射和新增项目。`, 'error')
      } else {
        const scope = table === 'plans' ? '计划' : table === 'orders' ? '订单' : '计划和订单'
        dispatchToast(payload.status.mode === 'mock' ? `已从本地 Mock 同步${scope}，不是真实飞书数据。` : `已刷新飞书字段与选项并同步${scope}。`, payload.status.mode === 'mock' ? 'info' : 'success')
      }
      if (canManage) await refreshMasterData().catch(error => dispatchToast(requestErrorMessage(error, '同步已完成，但 Stoka 候选列表刷新失败，请重试'), 'error'))
      await onSynced?.()
    } catch (syncError) {
      dispatchToast(requestErrorMessage(syncError, '同步飞书多维表格失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  const title = variant === 'settings' ? '连接飞书多维表格' : '飞书计划与订单'
  const titleHint = variant === 'settings'
    ? '先填应用凭证和表格链接，点「试连接」读取飞书表头，再用下拉匹配列。不要手工填写列名，也不要使用 Seal 或 Expenses 的凭据。'
    : '每次同步会先刷新飞书字段与选项；新增客户、产品和仓库需在系统设置中手动匹配。计划和订单从飞书多维表格同步；计划放大由全局计划放大控件统一管理。'
  const credentialsSummary = status?.appId
    ? `App ID ${status.appIdMasked}${status.appSecretConfigured ? ' · Secret 已保存' : ' · 尚未保存 Secret'}`
    : '尚未填写 Stoka 专用 App ID / App Secret'
  const tablesSummary = [
    status?.bitableAppTokenMasked ? `表格 ${status.bitableAppTokenMasked}` : '未贴表格链接',
    `计划表 ${status?.tables.plans.tableName || status?.tables.plans.tableId || '未配置'}`,
    `订单表 ${status?.tables.orders.tableName || status?.tables.orders.tableId || '未配置'}`,
  ].join(' · ')
  const planMappingSummaryBase = planFieldNames.length
    ? mappingHasSelection(planMapping, PLAN_MAPPING_FIELDS)
      ? `从飞书列选择：${mappingSummary(planMapping, PLAN_MAPPING_FIELDS)}`
      : '已读取飞书列，请从下拉选择匹配'
    : '请先试连接，再从下拉选择飞书列'
  const orderMappingSummaryBase = orderFieldNames.length
    ? mappingHasSelection(orderMapping, ORDER_MAPPING_FIELDS)
      ? `从飞书列选择：${mappingSummary(orderMapping, ORDER_MAPPING_FIELDS)}`
      : '已读取飞书列，请从下拉选择匹配'
    : '请先试连接，再从下拉选择飞书列'
  const planMappingSummary = pendingPlanProductMappings.length
    ? `${planMappingSummaryBase} · ${pendingPlanProductMappings.length} 个产品待匹配`
    : planMappingSummaryBase
  const orderMappingSummary = pendingOrderProductMappings.length
    ? `${orderMappingSummaryBase} · ${pendingOrderProductMappings.length} 个产品待匹配`
    : orderMappingSummaryBase
  function mappingSaveIssues(
    mapping: Record<string, string>,
    fields: readonly { key: string; title: string; required?: boolean }[],
    fieldNames: string[],
    groups: { label: string; values: string[]; mapping: Record<string, string> }[],
  ): string[] {
    if (!fieldNames.length) return ['请先刷新飞书字段与选项，再选择对应列。']
    const missingFields = fields.filter(field => field.required && !fieldNames.includes(mapping[field.key]?.trim()))
    const issues = missingFields.length ? [`请选择必填列：${missingFields.map(field => field.title).join('、')}。`] : []
    for (const group of groups) {
      const missing = group.values.filter(value => !group.mapping[value]?.trim())
      if (missing.length) issues.push(`请完成${group.label}映射：${missing.join('、')}。`)
    }
    return issues
  }
  const planSaveIssues = mappingSaveIssues(planMapping, PLAN_MAPPING_FIELDS, planFieldNames, [
    { label: '客户', values: discoveredPlanCustomerOptions, mapping: planCustomerMapping },
    { label: '产品', values: discoveredProductOptions, mapping: planProductMapping },
    { label: '港口大仓', values: discoveredPlanWarehouseOptions, mapping: planWarehouseMapping },
  ])
  const orderSaveIssues = mappingSaveIssues(orderMapping, ORDER_MAPPING_FIELDS, orderFieldNames, [
    { label: '客户', values: discoveredOrderCustomerOptions, mapping: orderCustomerMapping },
    { label: '产品', values: discoveredOrderProductOptions, mapping: orderProductMapping },
    { label: '港口大仓', values: discoveredOrderWarehouseOptions, mapping: orderWarehouseMapping },
  ])
  const editorSaveIssues = panel === 'plan-mapping' ? planSaveIssues : panel === 'order-mapping' ? orderSaveIssues : []
  const canPreviewPlans = canManage && Boolean(status?.tables.plans.fieldMappingComplete)
  const canPreviewOrders = canManage && Boolean(status?.tables.orders.fieldMappingComplete)

  const editorModal = variant === 'settings' && canManage && panel && status ? (
    <Modal
      open
      title={
        panel === 'credentials'
          ? '配置飞书应用凭证'
          : panel === 'tables'
            ? '配置多维表格'
            : panel === 'plan-mapping'
              ? '配置计划列映射'
              : '配置订单列映射'
      }
      onClose={handleClosePanel}
    >
      <Stack compact>
        {panel === 'credentials' ? (
          <>
            <div className="toolbar"><span>请使用 Stoka 专用飞书应用</span><HelpTip label="飞书凭证说明" content="从飞书开放平台的企业自建应用中复制 App ID 和 App Secret。密钥留空保留原值，保存后不回显明文，也不写入自动保存的草稿。" /></div>
            <FormGrid>
              <HelpInput
                label="App ID"
                value={appId}
                placeholder="cli_..."
                autoComplete="off"
                onChange={setAppId}
              />
              <HelpInput
                label="App Secret"
                value={appSecret}
                placeholder={status.appSecretConfigured ? '已保存；留空保持不变' : '从凭证与基础信息复制'}
                type="password"
                autoComplete="new-password"
                onChange={setAppSecret}
              />
            </FormGrid>
          </>
        ) : null}
        {panel === 'tables' ? (
          <>
            <HelpTip label="飞书表格连接说明" content="粘贴完整表格链接，计划表会自动识别，也可在试连接后选择。请先将 Stoka 应用加入表格；只同步计划时，订单表可留空。" />
            <FormGrid>
              <HelpInput
                label="飞书表格链接"
                value={bitableAppToken}
                placeholder={status.bitableAppTokenMasked ? `已保存 ${status.bitableAppTokenMasked}` : '粘贴飞书表格完整链接'}
                autoComplete="off"
                onChange={applyBitableLink}
              />
              <HelpInput
                label="计划表 ID"
                value={planTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'plan')}
              />
              <HelpInput
                label="订单表 ID"
                value={orderTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'order')}
              />
              {planOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择计划表"
                    value={planTableId}
                  onChange={selectPlanTable}
                  options={planOptions}
                  emptyLabel="未选择"
                />
              ) : null}
              {orderOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择订单表"
                    value={orderTableId}
                  onChange={selectOrderTable}
                  options={orderOptions}
                  emptyLabel="未选择"
                />
              ) : null}
            </FormGrid>
          </>
        ) : null}
        {panel === 'plan-mapping' ? (
          <>
            <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: 'var(--color-surface-subtle, #f8fafc)', borderRadius: '6px', border: '1px solid var(--color-border-subtle, #e2e8f0)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span style={{ fontWeight: 600 }}>当前表格：</span>
                <span>{status.tables.plans.tableName || '客户计划表'}</span>
              </div>
              <Button icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void probe()}>
                刷新飞书字段与选项
              </Button>
            </div>
            {planOptions.length > 1 ? (
              <div style={{ marginBottom: '1rem' }}>
                <HelpSelect
                  label="切换计划表"
                  value={planTableId}
                  onChange={selectPlanTable}
                  options={planOptions}
                  emptyLabel="请选择计划表"
                />
              </div>
            ) : null}
            {planFieldNames.length === 0 ? (
              <>
                <p>未读取到飞书计划表列。请先配置多维表格链接并执行试连接。</p>
                <FormActions inline>
                  <Button onClick={() => openPanel('tables')}>去配置多维表格</Button>
                  <Button disabled={busy} icon={<Unplug size={15} />} onClick={() => void probe()}>试连接</Button>
                </FormActions>
              </>
            ) : (
              <>
                <div style={{ marginBottom: '0.5rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>字段映射</span>
                </div>
                <FormGrid>
                  {PLAN_MAPPING_FIELDS.map((field) => (
                    <HelpSelect
                      key={`plan-${field.key}`}
                      label={field.title}
                      value={mappingSelectValue(planMapping[field.key], planFieldNames)}
                      onChange={(value) => {
                        setPlanMapping((current) => ({ ...current, [field.key]: value }))
                        if (field.key === 'customer') setPlanCustomerMapping({})
                        if (field.key === 'product') setPlanProductMapping({})
                        if (field.key === 'warehouse') setPlanWarehouseMapping({})
                      }}
                      options={fieldSelectOptions(planFieldNames)}
                      emptyLabel="请选择飞书列"
                      required={field.required}
                    />
                  ))}
                </FormGrid>
                <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>客户映射</span>
                      <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                        匹配飞书「{planMapping.customer || '客户'}」选项至系统客户
                      </span>
                    </div>
                  </div>
                  {discoveredPlanCustomerOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredPlanCustomerOptions.map((optName) => (
                        <HelpSelect
                          key={`plan-cust-opt-${optName}`}
                          label={optName}
                          value={planCustomerMapping[optName] ?? ''}
                          onChange={(val) => setPlanCustomerMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaCustomerSelectOptions}
                          emptyLabel="请选择 Stoka 客户"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到客户选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书客户列。
                    </p>
                  )}
                </div>
                <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>产品映射</span>
                      <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                        匹配飞书「{planMapping.product || '产品'}」选项至系统产品
                      </span>
                    </div>
                  </div>
                  {mappingDetectionError ? <p className="muted">待匹配产品检测失败：{mappingDetectionError}</p> : null}
                  {mappingDetection?.tables.plans.error ? <p className="muted">计划表产品检测：{mappingDetection.tables.plans.error}</p> : null}
                  {pendingPlanProductMappings.length ? <p className="muted">检测到 {pendingPlanProductMappings.length} 个待处理产品：{pendingPlanProductMappings.map((item) => `${item.sourceValue}${item.reason === 'target_unavailable' ? '（原 SKU 已停用或不存在）' : ''}`).join('、')}。请在下方逐项选择 Stoka SKU。</p> : null}
                  {discoveredProductOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredProductOptions.map((optName) => (
                        <HelpSelect
                          key={`prod-opt-${optName}`}
                          label={optName}
                          value={planProductMapping[optName] ?? ''}
                          onChange={(val) => setPlanProductMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaProductSelectOptions}
                          emptyLabel="请选择 Stoka 产品"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到产品选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书产品列。
                    </p>
                  )}
                </div>
                    <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>港口大仓映射</span>
                      {discoveredPlanWarehouseOptions.length ? <FormGrid>{discoveredPlanWarehouseOptions.map((name) => <HelpSelect key={`plan-wh-${name}`} label={name} value={planWarehouseMapping[name] ?? ''} onChange={(value) => setPlanWarehouseMapping((current) => ({ ...current, [name]: value }))} options={stokaWarehouseSelectOptions} emptyLabel="请选择 Stoka 港口大仓" required />)}</FormGrid> : <p className="muted">未读取到仓库选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书仓库列。</p>}
                    </div>
                <div className="toolbar"><span>数量单位：箱</span><HelpTip label="飞书数量换算说明" content="按产品管理中的每箱净重换算为吨数；每个来源产品和仓库须匹配至系统记录。" /></div>
              </>
            )}
          </>
        ) : null}
        {panel === 'order-mapping' ? (
          <>
            <div style={{ marginBottom: '1rem', padding: '0.75rem 1rem', background: 'var(--color-surface-subtle, #f8fafc)', borderRadius: '6px', border: '1px solid var(--color-border-subtle, #e2e8f0)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span style={{ fontWeight: 600 }}>当前表格：</span>
                <span>{status.tables.orders.tableName || '客户订单表'}</span>
              </div>
              <Button icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void probe()}>
                刷新飞书字段与选项
              </Button>
            </div>
            {orderOptions.length > 1 ? (
              <div style={{ marginBottom: '1rem' }}>
                <HelpSelect
                  label="切换订单表"
                  value={orderTableId}
                  onChange={selectOrderTable}
                  options={orderOptions}
                  emptyLabel="请选择订单表"
                />
              </div>
            ) : null}
            {orderFieldNames.length === 0 ? (
              <>
                <p>未读取到飞书订单表列。请先配置多维表格链接并执行试连接。</p>
                <FormActions inline>
                  <Button onClick={() => openPanel('tables')}>去配置多维表格</Button>
                  <Button disabled={busy} icon={<Unplug size={15} />} onClick={() => void probe()}>试连接</Button>
                </FormActions>
              </>
            ) : (
              <>
                <div style={{ marginBottom: '0.5rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>字段映射</span>
                </div>
                <FormGrid>
                  {ORDER_MAPPING_FIELDS.map((field) => (
                    <HelpSelect
                      key={`order-${field.key}`}
                      label={field.title}
                      value={mappingSelectValue(orderMapping[field.key], orderFieldNames)}
                      onChange={(value) => {
                        setOrderMapping((current) => ({ ...current, [field.key]: value }))
                        if (field.key === 'customer') setOrderCustomerMapping({})
                        if (field.key === 'product') setOrderProductMapping({})
                        if (field.key === 'warehouse') setOrderWarehouseMapping({})
                      }}
                      options={fieldSelectOptions(orderFieldNames)}
                      emptyLabel="请选择飞书列"
                      required={field.required}
                    />
                  ))}
                </FormGrid>
                <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>客户映射</span>
                      <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                        匹配飞书「{orderMapping.customer || '客户'}」选项至系统客户
                      </span>
                    </div>
                    {Object.keys(planCustomerMapping).length > 0 ? (
                      <Button
                        onClick={() => {
                          setOrderCustomerMapping((current) => ({ ...planCustomerMapping, ...current }))
                        }}
                      >
                        从计划表继承匹配
                      </Button>
                    ) : null}
                  </div>
                  {discoveredOrderCustomerOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredOrderCustomerOptions.map((optName) => (
                        <HelpSelect
                          key={`order-cust-opt-${optName}`}
                          label={optName}
                          value={orderCustomerMapping[optName] ?? ''}
                          onChange={(val) => setOrderCustomerMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaCustomerSelectOptions}
                          emptyLabel="请选择 Stoka 客户"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到客户选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书客户列。
                    </p>
                  )}
                </div>
                <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <div>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>产品映射</span>
                      <span className="muted" style={{ fontSize: '0.8125rem', marginLeft: '0.5rem' }}>
                        匹配飞书「{orderMapping.product || '产品'}」选项至系统产品
                      </span>
                    </div>
                    {Object.keys(planProductMapping).length > 0 ? (
                      <Button
                        onClick={() => {
                          setOrderProductMapping((current) => ({ ...planProductMapping, ...current }))
                        }}
                      >
                        从计划表继承匹配
                      </Button>
                    ) : null}
                  </div>
                  {mappingDetectionError ? <p className="muted">待匹配产品检测失败：{mappingDetectionError}</p> : null}
                  {mappingDetection?.tables.orders.error ? <p className="muted">订单表产品检测：{mappingDetection.tables.orders.error}</p> : null}
                  {pendingOrderProductMappings.length ? <p className="muted">检测到 {pendingOrderProductMappings.length} 个待处理产品：{pendingOrderProductMappings.map((item) => `${item.sourceValue}${item.reason === 'target_unavailable' ? '（原 SKU 已停用或不存在）' : ''}`).join('、')}。请在下方逐项选择 Stoka SKU。</p> : null}
                  {discoveredOrderProductOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredOrderProductOptions.map((optName) => (
                        <HelpSelect
                          key={`order-prod-opt-${optName}`}
                          label={optName}
                          value={orderProductMapping[optName] ?? ''}
                          onChange={(val) => setOrderProductMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaProductSelectOptions}
                          emptyLabel="请选择 Stoka 产品"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到产品选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书产品列。
                    </p>
                  )}
                </div>
                    <div style={{ marginTop: '1.25rem', borderTop: '1px solid var(--border-subtle, #e2e8f0)', paddingTop: '1rem' }}>
                      <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>港口大仓映射</span>
                      {discoveredOrderWarehouseOptions.length ? <FormGrid>{discoveredOrderWarehouseOptions.map((name) => <HelpSelect key={`order-wh-${name}`} label={name} value={orderWarehouseMapping[name] ?? ''} onChange={(value) => setOrderWarehouseMapping((current) => ({ ...current, [name]: value }))} options={stokaWarehouseSelectOptions} emptyLabel="请选择 Stoka 港口大仓" required />)}</FormGrid> : <p className="muted">未读取到仓库选项。请点击上方「刷新飞书字段与选项」，并检查所选飞书仓库列。</p>}
                    </div>
                <div className="toolbar"><span>数量单位：箱</span><HelpTip label="飞书数量换算说明" content="按产品管理中的每箱净重换算为吨数；每个来源产品和仓库须匹配至系统记录。" /></div>
              </>
            )}
          </>
        ) : null}
        <p className="muted" style={{ fontSize: '0.8125rem' }}>
          {panelHasFeishuDraft(panel, draftSections)
            ? `草稿已自动保存${draftSavedAt ? ` (${draftSavedAt.slice(11, 19)})` : ''}`
            : null}
        </p>
        {busy ? <LoadingState message="正在处理飞书配置，请稍候。" /> : editorSaveIssues.length ? (
          <ErrorState title="映射尚未完成，暂时无法保存" message={editorSaveIssues.join(' ')} />
        ) : null}
        <ModalActions>
          {panelHasFeishuDraft(panel, draftSections) ? (
            <Button onClick={() => discardPanelDraft(panel)}>放弃草稿</Button>
          ) : null}
          <Button
            icon={<Save size={15} />}
            disabled={
              busy
              || editorSaveIssues.length > 0
            }
            variant="primary"
            onClick={() => void savePanel(panel)}
          >
            {busy ? '正在处理，请稍候' : panel === 'credentials'
              ? '保存应用凭证'
              : panel === 'tables'
                ? '保存表格'
                : panel === 'plan-mapping'
                  ? '保存计划列映射'
                  : '保存订单列映射'}
          </Button>
          {panel === 'tables' ? (
            <Button disabled={busy} icon={<Unplug size={15} />} onClick={() => void saveTablesAndProbe()}>保存并试连接</Button>
          ) : null}
        </ModalActions>
      </Stack>
    </Modal>
  ) : null

  const previewModal = preview || previewError ? (
    <Modal open title={`${preview?.table === 'orders' ? '订单' : '计划'}换算预览（只读）`} onClose={() => { setPreview(null); setPreviewError('') }}>
      <Stack compact>
        <p>此操作只读取并校验飞书记录，不会写入计划、订单或库存。预览通过也不代表实际同步一定成功。</p>
        {previewError ? <ErrorState title="无法生成预览" message={previewError} /> : null}
        {preview ? (
          <>
            <p>读取 {preview.recordsRead} 条，成功换算 {preview.validCount} 条{preview.truncated ? '；结果已截断显示' : ''}。</p>
            {preview.issues.length ? <ul>{preview.issues.map((issue, index) => <li key={`${issue.recordId ?? 'table'}-${index}`}>{issue.recordId ? `[${issue.recordId}] ` : ''}{issue.message}</li>)}</ul> : <p>未发现映射或换算问题。</p>}
            {preview.rows.length ? (
              <DataTable
                compact
                ariaLabel="飞书换算预览明细"
                rows={preview.rows.map((row) => ({ ...row, id: row.recordId }))}
                columns={[
                  { key: 'recordId', title: '飞书记录', width: 'identity', render: (row) => String(row.recordId) },
                  { key: 'date', title: '日期 / 月份', width: 'date', render: (row) => String(row.outboundDate ?? (row.planStartDate && row.planEndDate ? `${row.planStartDate} → ${row.planEndDate}` : row.planStartDate ?? '')) },
                  { key: 'sourceBoxQty', title: '数量（箱）', width: 'quantity', render: (row) => String(row.sourceBoxQty) },
                  { key: 'customerId', title: '客户', width: 'identity', render: (row) => customerNameById.get(String(row.customerId)) ?? String(row.customerId) },
                  { key: 'productId', title: '产品', width: 'identity', render: (row) => productNameById.get(String(row.productId)) ?? String(row.productId) },
                  { key: 'warehouseId', title: '大仓', width: 'identity', render: (row) => warehouseNameById.get(String(row.warehouseId)) ?? String(row.warehouseId) },
                  { key: 'packageWeightKg', title: '换算规格', width: 'quantity', render: (row) => `${String(row.packageWeightKg ?? '-')} kg/${String(row.packageUnit ?? '箱')}` },
                  { key: 'qtyTon', title: '换算吨数', width: 'quantity', render: (row) => String(row.qtyTon) },
                  { key: 'boxQty', title: '箱数', width: 'quantity', render: (row) => `${String(row.boxQty)} ${String(row.packageUnit ?? '箱')}` },
                ]}
              />
            ) : null}
          </>
        ) : null}
      </Stack>
    </Modal>
  ) : null

  if (variant === 'workspace') {
    return (
      <>
        {loading ? <LoadingState message="正在读取飞书接入状态" /> : null}
        {!loading && error ? (
          <MotionSurface as="section" aria-label="飞书计划与订单" className="feishu-workspace feishu-workspace--state" variant="notice">
            <ErrorState
              title="无法确认飞书接入状态"
              message={error}
              action={<Button icon={<RefreshCw size={15} />} onClick={() => void loadStatus()}>重新读取</Button>}
            />
          </MotionSurface>
        ) : null}
        {!loading && !error && !status ? (
          <MotionSurface as="section" aria-label="飞书计划与订单" className="feishu-workspace feishu-workspace--state" variant="notice">
            <EmptyState title="尚未读取到接入状态" message="保存配置或重新读取后才能判断是否已接入。" />
          </MotionSurface>
        ) : null}
        {!loading && !error && status ? (
          <WorkspaceFeishuStrip
            busy={busy}
            canPreviewOrders={canPreviewOrders}
            canPreviewPlans={canPreviewPlans}
            onOpenSettings={jumpToSettings}
            onPreview={(table) => void previewConversion(table)}
            onRefresh={() => void loadStatus()}
            previewingTable={previewingTable}
            status={status}
          />
        ) : null}
        {previewModal}
      </>
    )
  }

  return (
    <Panel title={title} titleHint={titleHint}>
      {loading ? <LoadingState message="正在读取飞书接入状态" /> : null}
      {!loading && error ? (
        <ErrorState
          title="无法确认飞书接入状态"
          message={error}
          action={<Button icon={<RefreshCw size={15} />} onClick={() => void loadStatus()}>重新读取</Button>}
        />
      ) : null}
      {!loading && !error && !status ? (
        <EmptyState title="尚未读取到接入状态" message="保存配置或重新读取后才能判断是否已接入。" />
      ) : null}
      {!loading && !error && status ? (
        <Stack compact>
          <StatusSummary
            status={status}
          />
          {variant === 'settings' ? (
            <>
              <PermissionGate
                allowed={canManage}
                fallback={<p>只有管理员且具备业务参数维护权限才能保存飞书连接。当前可查看接入状态。</p>}
              >
                <div className="settings-grid settings-grid--single">
                  <SettingsEditorRow
                    title="应用凭证"
                    summary={credentialsSummary}
                    hasDraft={draftSections.credentials}
                    actionLabel="配置应用凭证"
                    onOpen={() => openPanel('credentials')}
                  />
                  <SettingsEditorRow
                    title="多维表格"
                    summary={tablesSummary}
                    hasDraft={draftSections.tables}
                    actionLabel="配置多维表格"
                    onOpen={() => openPanel('tables')}
                  />
                  <SettingsEditorRow
                    title="计划列映射"
                    summary={planMappingSummary}
                    hasDraft={draftSections.planMapping}
                    actionLabel={pendingPlanProductMappings.length ? `匹配 ${pendingPlanProductMappings.length} 个产品` : '配置计划列映射'}
                    onOpen={() => openPanel('plan-mapping')}
                  />
                  <SettingsEditorRow
                    title="订单列映射"
                    summary={orderMappingSummary}
                    hasDraft={draftSections.orderMapping}
                    actionLabel={pendingOrderProductMappings.length ? `匹配 ${pendingOrderProductMappings.length} 个产品` : '配置订单列映射'}
                    onOpen={() => openPanel('order-mapping')}
                  />
                </div>
                {mappingDetectionError || mappingDetection ? (
                  <div className="muted" role={mappingDetectionError ? 'alert' : 'status'}>
                    <p>{mappingDetectionError ? `待匹配产品检测存在问题：${mappingDetectionError}` : '待匹配产品检测结果'}</p>
                    {mappingDetection ? (
                      <>
                        <p>{mappingDetectionTableSummary('计划表', mappingDetection.tables.plans, pendingPlanProductMappings, planDetectionMatchesCurrentConfig)}</p>
                        <p>{mappingDetectionTableSummary('订单表', mappingDetection.tables.orders, pendingOrderProductMappings, orderDetectionMatchesCurrentConfig)}</p>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </PermissionGate>
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void loadStatus()}>刷新状态</Button>
                {canManage ? <Button icon={<Unplug size={15} />} disabled={busy} onClick={() => void probe()}>试连接</Button> : null}
                {canManage ? <Button icon={<RefreshCw size={15} />} disabled={detectingMappings} onClick={() => void detectPendingMappings(true)}>{detectingMappings ? '正在检测…' : '刷新待匹配项'}</Button> : null}
                {canPreviewPlans ? <Button disabled={previewingTable !== null} onClick={() => void previewConversion('plans')}>{previewingTable === 'plans' ? '正在预览…' : '预览计划换算'}</Button> : null}
                {canPreviewOrders ? <Button disabled={previewingTable !== null} onClick={() => void previewConversion('orders')}>{previewingTable === 'orders' ? '正在预览…' : '预览订单换算'}</Button> : null}
                {canSync && status.tables.plans.fieldMappingComplete ? <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void sync('plans')}>仅同步计划</Button> : null}
                {canSync && status.tables.orders.fieldMappingComplete ? <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void sync('orders')}>仅同步订单</Button> : null}
                {canSync ? <Button icon={<RefreshCw size={15} />} variant="primary" disabled={busy} onClick={() => void sync()}>同步计划和订单</Button> : null}
              </FormActions>
            </>
          ) : null}
        </Stack>
      ) : null}
      {editorModal}
      {previewModal}
    </Panel>
  )
}
