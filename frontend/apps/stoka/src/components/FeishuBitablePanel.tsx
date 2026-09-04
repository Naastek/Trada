import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { RefreshCw, Save, Settings2, Unplug } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { postJson, putJson, requestErrorMessage, requestJson, rows } from '../api/client'
import { dispatchToast } from './toastEvents'
import { Button, FieldFrame, FormActions, FormGrid, Modal, ModalActions, Panel, Stack } from './Primitives'
import {
  constrainMappingToFieldNames,
  displayFeishuCapability,
  fallbackUnconfiguredStatus,
  FEISHU_CAPABILITY_LABELS,
  fieldNamesForTable,
  fieldOptionsForTable,
  isFeishuBitablePublicStatus,
  mappingHasSelection,
  mappingSelectionComplete,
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
import type { Customer, Product } from '../types'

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

function StatusSummary({
  status,
  extraActions,
}: {
  status: FeishuBitablePublicStatus
  extraActions?: ReactNode
}) {
  const capability = displayFeishuCapability(status)
  return (
    <Stack compact>
      <p>
        接入状态：<strong>{FEISHU_CAPABILITY_LABELS[capability]}</strong>
        {status.mode === 'mock' ? ' · 本地 Mock' : ''}
        {status.appId ? ` · App ID ${status.appIdMasked}` : ' · 未配置 App ID'}
        {status.appSecretConfigured ? ' · App Secret 已保存' : ' · 未保存 App Secret'}
        {status.bitableAppTokenMasked ? ` · 表格 ${status.bitableAppTokenMasked}` : ' · 未填表格 Token'}
      </p>
      <p>
        计划表：{status.tables.plans.tableName || status.tables.plans.tableId || '未配置'}
        {(status.tables.plans.missingFieldLabels ?? []).length ? `，缺列 ${status.tables.plans.missingFieldLabels.join('、')}` : ''}
        {' · '}
        订单表：{status.tables.orders.tableName || status.tables.orders.tableId || '未配置'}
        {(status.tables.orders.missingFieldLabels ?? []).length ? `，缺列 ${status.tables.orders.missingFieldLabels.join('、')}` : ''}
      </p>
      <p>
        上次探测：{status.lastProbeAt || '尚未探测'}
        {status.lastProbeError ? ` · ${status.lastProbeError}` : ''}
        {' · '}
        上次同步：{status.lastSyncAt || '尚未同步'}
        {status.lastSyncStatus ? ` · ${status.lastSyncStatus}` : ''}
        {status.lastSyncError ? ` · ${status.lastSyncError}` : ''}
      </p>
      {status.notes.map((note) => <p key={note}>{note}</p>)}
      {(status.lastSyncSummary?.mappingIssues.length ?? 0) > 0 ? (
        <ul style={{ margin: '0.5rem 0', paddingLeft: '1.25rem', fontSize: '0.875rem' }}>
          {status.lastSyncSummary?.mappingIssues.slice(0, 10).map((issue, idx) => {
            const tableName = issue.table === 'plans' ? '计划表' : issue.table === 'orders' ? '订单表' : issue.table
            return (
              <li key={`${issue.table}-${issue.recordId ?? ''}-${idx}`}>
                <strong>{tableName}</strong> {issue.recordId ? `[${issue.recordId}]` : ''}：{issue.message}
              </li>
            )
          })}
        </ul>
      ) : null}
      {extraActions}
    </Stack>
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
}: {
  variant: 'workspace' | 'settings'
  canManage?: boolean
  canSync?: boolean
  draftOwnerId?: string
  onSynced?: () => Promise<void>
  onOpenSettings?: () => void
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
  const [orderMapping, setOrderMapping] = useState<Record<string, string>>({})
  const [orderProductMapping, setOrderProductMapping] = useState<Record<string, string>>({})
  const [orderCustomerMapping, setOrderCustomerMapping] = useState<Record<string, string>>({})
  const [products, setProducts] = useState<Product[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [panel, setPanel] = useState<FeishuSettingsPanel | null>(() => (
    variant === 'settings' && canManage ? readFeishuSettingsPanel() : null
  ))
  const [customPlanCustomers, setCustomPlanCustomers] = useState<string[]>([])
  const [customPlanProducts, setCustomPlanProducts] = useState<string[]>([])
  const [customOrderCustomers, setCustomOrderCustomers] = useState<string[]>([])
  const [customOrderProducts, setCustomOrderProducts] = useState<string[]>([])
  const [newPlanCustomer, setNewPlanCustomer] = useState('')
  const [newPlanProduct, setNewPlanProduct] = useState('')
  const [newOrderCustomer, setNewOrderCustomer] = useState('')
  const [newOrderProduct, setNewOrderProduct] = useState('')
  const [draftSavedAt, setDraftSavedAt] = useState('')
  const persistReadyRef = useRef(false)
  const formRef = useRef({
    appId,
    bitableAppToken,
    planTableId,
    orderTableId,
    planMapping,
    planProductMapping,
    planCustomerMapping,
    orderMapping,
    orderProductMapping,
    orderCustomerMapping,
  })
  const persistDraftNowRef = useRef<() => void>(() => undefined)

  formRef.current = {
    appId,
    bitableAppToken,
    planTableId,
    orderTableId,
    planMapping,
    planProductMapping,
    planCustomerMapping,
    orderMapping,
    orderProductMapping,
    orderCustomerMapping,
  }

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
    const nextOrderMapping = draft?.orderMapping ?? next.mapping.orders
    const nextOrderProductMapping = draft?.orderProductMapping ?? next.mapping.orders.productMapping ?? {}
    const nextOrderCustomerMapping = draft?.orderCustomerMapping ?? next.mapping.orders.customerMapping ?? {}
    setStatus(next)
    setAppId(draft?.appId ?? next.appId ?? '')
    setPlanTableId(nextPlanTableId)
    setOrderTableId(nextOrderTableId)
    setPlanMapping(planFields.length ? constrainMappingToFieldNames(nextPlanMapping, planFields, PLAN_MAPPING_FIELDS) : { ...nextPlanMapping })
    setPlanProductMapping({ ...nextPlanProductMapping })
    setPlanCustomerMapping({ ...nextPlanCustomerMapping })
    setOrderMapping(orderFields.length ? constrainMappingToFieldNames(nextOrderMapping, orderFields, ORDER_MAPPING_FIELDS) : { ...nextOrderMapping })
    setOrderProductMapping({ ...nextOrderProductMapping })
    setOrderCustomerMapping({ ...nextOrderCustomerMapping })
    setBitableAppToken(draft?.bitableAppToken ?? '')
    setAppSecret('')
    setDraftSavedAt(draft?.updatedAt ?? '')
  }, [draftOwnerId, variant])

  const loadStatus = useCallback(async () => {
    persistReadyRef.current = false
    setLoading(true)
    setError('')
    try {
      const payload = await requestJson<unknown>('/api/feishu-bitable/status')
      if (!isFeishuBitablePublicStatus(payload)) {
        applyStatus(fallbackUnconfiguredStatus())
        return
      }
      applyStatus(payload)
    } catch (loadError) {
      setStatus(null)
      setError(requestErrorMessage(loadError, '无法读取飞书多维表格接入状态'))
    } finally {
      persistReadyRef.current = true
      setLoading(false)
    }
  }, [applyStatus])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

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
      orderMapping,
      orderProductMapping,
      orderCustomerMapping,
    })
  }, [appId, bitableAppToken, orderCustomerMapping, orderMapping, orderProductMapping, orderTableId, planCustomerMapping, planMapping, planProductMapping, planTableId, status])

  const discoveredProductOptions = useMemo(() => {
    const selectedField = planMapping.product?.trim()
    const options = selectedField ? fieldOptionsForTable(status, planTableId, selectedField) : []
    const fromMapping = Object.keys(planProductMapping)
    return Array.from(new Set([...options, ...fromMapping, ...customPlanProducts])).filter(Boolean)
  }, [planMapping.product, status, planTableId, planProductMapping, customPlanProducts])

  const discoveredPlanCustomerOptions = useMemo(() => {
    const selectedField = planMapping.customer?.trim()
    const options = selectedField ? fieldOptionsForTable(status, planTableId, selectedField) : []
    const fromMapping = Object.keys(planCustomerMapping)
    const fromIssues = (status?.lastSyncSummary?.mappingIssues ?? [])
      .filter((issue) => issue.table === 'plans')
      .map((issue) => {
        const match = issue.message.match(/客户“([^”]+)”无法匹配/)
        return match ? match[1] : null
      })
      .filter(Boolean) as string[]
    return Array.from(new Set([...options, ...fromMapping, ...fromIssues, ...customPlanCustomers])).filter(Boolean)
  }, [planMapping.customer, status, planTableId, planCustomerMapping, customPlanCustomers])

  const discoveredOrderCustomerOptions = useMemo(() => {
    const selectedField = orderMapping.customer?.trim()
    const options = selectedField ? fieldOptionsForTable(status, orderTableId, selectedField) : []
    const fromMapping = Object.keys(orderCustomerMapping)
    const fromPlan = Object.keys(planCustomerMapping)
    const fromIssues = (status?.lastSyncSummary?.mappingIssues ?? [])
      .filter((issue) => issue.table === 'orders')
      .map((issue) => {
        const match = issue.message.match(/客户“([^”]+)”无法匹配/)
        return match ? match[1] : null
      })
      .filter(Boolean) as string[]
    return Array.from(new Set([...options, ...fromMapping, ...fromPlan, ...fromIssues, ...customOrderCustomers])).filter(Boolean)
  }, [orderMapping.customer, status, orderTableId, orderCustomerMapping, planCustomerMapping, customOrderCustomers])

  const discoveredOrderProductOptions = useMemo(() => {
    const selectedField = orderMapping.product?.trim()
    const options = selectedField ? fieldOptionsForTable(status, orderTableId, selectedField) : []
    const fromMapping = Object.keys(orderProductMapping)
    const fromPlan = Object.keys(planProductMapping)
    return Array.from(new Set([...options, ...fromMapping, ...fromPlan, ...customOrderProducts])).filter(Boolean)
  }, [orderMapping.product, status, orderTableId, orderProductMapping, planProductMapping, customOrderProducts])

  const autoMatchedProductId = useCallback((optionName: string): string => {
    const direct = planProductMapping[optionName] || orderProductMapping[optionName]
    if (direct) return direct
    const normalized = optionName.normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
    const list = Array.isArray(products) ? products : []
    const found = list.find((p) => {
      const pName = (p.product_name || '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
      const pCode = (p.product_code || '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
      return pName === normalized || pCode === normalized || pName.includes(normalized) || normalized.includes(pName)
    })
    return found?.id ?? ''
  }, [orderProductMapping, planProductMapping, products])

  const autoMatchedCustomerId = useCallback((optionName: string): string => {
    const direct = planCustomerMapping[optionName] || orderCustomerMapping[optionName]
    if (direct) return direct
    const normalized = optionName.normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
    const list = Array.isArray(customers) ? customers : []
    const found = list.find((c) => {
      const cName = (c.customer_name || '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
      const cCode = (c.customer_code || '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
      return cName === normalized || cCode === normalized || cName.includes(normalized) || normalized.includes(cName)
    })
    return found?.id ?? ''
  }, [customers, orderCustomerMapping, planCustomerMapping])

  function handleAddPlanCustomer() {
    const trimmed = newPlanCustomer.trim()
    if (!trimmed) return
    if (!customPlanCustomers.includes(trimmed)) {
      setCustomPlanCustomers((prev) => [...prev, trimmed])
    }
    const autoId = autoMatchedCustomerId(trimmed)
    if (autoId && !planCustomerMapping[trimmed]) {
      setPlanCustomerMapping((prev) => ({ ...prev, [trimmed]: autoId }))
    }
    setNewPlanCustomer('')
  }

  function handleAddPlanProduct() {
    const trimmed = newPlanProduct.trim()
    if (!trimmed) return
    if (!customPlanProducts.includes(trimmed)) {
      setCustomPlanProducts((prev) => [...prev, trimmed])
    }
    const autoId = autoMatchedProductId(trimmed)
    if (autoId && !planProductMapping[trimmed]) {
      setPlanProductMapping((prev) => ({ ...prev, [trimmed]: autoId }))
    }
    setNewPlanProduct('')
  }

  function handleAddOrderCustomer() {
    const trimmed = newOrderCustomer.trim()
    if (!trimmed) return
    if (!customOrderCustomers.includes(trimmed)) {
      setCustomOrderCustomers((prev) => [...prev, trimmed])
    }
    const autoId = planCustomerMapping[trimmed] || autoMatchedCustomerId(trimmed)
    if (autoId && !orderCustomerMapping[trimmed]) {
      setOrderCustomerMapping((prev) => ({ ...prev, [trimmed]: autoId }))
    }
    setNewOrderCustomer('')
  }

  function handleAddOrderProduct() {
    const trimmed = newOrderProduct.trim()
    if (!trimmed) return
    if (!customOrderProducts.includes(trimmed)) {
      setCustomOrderProducts((prev) => [...prev, trimmed])
    }
    const autoId = planProductMapping[trimmed] || autoMatchedProductId(trimmed)
    if (autoId && !orderProductMapping[trimmed]) {
      setOrderProductMapping((prev) => ({ ...prev, [trimmed]: autoId }))
    }
    setNewOrderProduct('')
  }

  const stokaProductSelectOptions = useMemo(() => {
    const list = Array.isArray(products) ? products : []
    return list
      .filter((p) => p && p.status === 'active')
      .map((p) => ({
        value: p.id,
        label: `${p.product_name}（${p.product_code}）`,
      }))
  }, [products])

  const stokaCustomerSelectOptions = useMemo(() => {
    const list = Array.isArray(customers) ? customers : []
    return list.map((c) => ({
      value: c.id,
      label: `${c.customer_name}（${c.customer_code}）`,
    }))
  }, [customers])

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
  persistDraftNowRef.current = persistDraftNow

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
    if (kind === 'plan') setPlanTableId(tableId)
    else setOrderTableId(tableId)
    if ((locator.kind === 'wiki' || locator.kind === 'base') && !bitableAppToken.trim()) {
      setBitableAppToken(raw)
    }
  }

  function selectPlanTable(tableId: string) {
    setPlanTableId(tableId)
    const fieldNames = fieldNamesForTable(status, tableId)
    setPlanMapping((current) => constrainMappingToFieldNames(current, fieldNames, PLAN_MAPPING_FIELDS))
  }

  function selectOrderTable(tableId: string) {
    setOrderTableId(tableId)
    const fieldNames = fieldNamesForTable(status, tableId)
    setOrderMapping((current) => constrainMappingToFieldNames(current, fieldNames, ORDER_MAPPING_FIELDS))
  }

  function jumpToSettings() {
    openFeishuBitableSettings()
    onOpenSettings?.()
  }

  function openPanel(next: FeishuSettingsPanel) {
    openFeishuSettingsPanel(next)
    setPanel(next)
  }

  function handleClosePanel() {
    persistDraftNow()
    closeFeishuSettingsPanel()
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
      return
    }
    const resetOrders = status.mapping.orders
    const orderFields = fieldNamesForTable(status, orderTableId)
    setOrderMapping(orderFields.length ? constrainMappingToFieldNames(resetOrders, orderFields, ORDER_MAPPING_FIELDS) : { ...resetOrders })
    setOrderProductMapping({ ...(resetOrders.productMapping ?? {}) })
    setOrderCustomerMapping({ ...(resetOrders.customerMapping ?? {}) })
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
        const finalCustomerMapping = { ...planCustomerMapping }
        for (const opt of discoveredPlanCustomerOptions) {
          if (!finalCustomerMapping[opt]) {
            const autoId = autoMatchedCustomerId(opt)
            if (autoId) finalCustomerMapping[opt] = autoId
          }
        }
        const finalProductMapping = { ...planProductMapping }
        for (const opt of discoveredProductOptions) {
          if (!finalProductMapping[opt]) {
            const autoId = autoMatchedProductId(opt)
            if (autoId) finalProductMapping[opt] = autoId
          }
        }
        payload = {
          mapping: {
            plans: {
              ...planMapping,
              productMapping: finalProductMapping,
              customerMapping: finalCustomerMapping,
            },
            orders: status?.mapping.orders ?? {},
          },
        }
      } else {
        const finalOrderCustomerMapping = { ...orderCustomerMapping }
        for (const opt of discoveredOrderCustomerOptions) {
          if (!finalOrderCustomerMapping[opt]) {
            const autoId = planCustomerMapping[opt] || autoMatchedCustomerId(opt)
            if (autoId) finalOrderCustomerMapping[opt] = autoId
          }
        }
        const finalOrderProductMapping = { ...orderProductMapping }
        for (const opt of discoveredOrderProductOptions) {
          if (!finalOrderProductMapping[opt]) {
            const autoId = planProductMapping[opt] || autoMatchedProductId(opt)
            if (autoId) finalOrderProductMapping[opt] = autoId
          }
        }
        payload = {
          mapping: {
            plans: status?.mapping.plans ?? {},
            orders: {
              ...orderMapping,
              productMapping: finalOrderProductMapping,
              customerMapping: finalOrderCustomerMapping,
            },
          },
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
            orderMapping,
            orderProductMapping,
            orderCustomerMapping,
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
              orderMapping,
              orderProductMapping,
              orderCustomerMapping,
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
                orderMapping,
                orderProductMapping,
                orderCustomerMapping,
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
                orderMapping: { ...publicSaved.mapping.orders },
                orderProductMapping: { ...(publicSaved.mapping.orders.productMapping ?? {}) },
                orderCustomerMapping: { ...(publicSaved.mapping.orders.customerMapping ?? {}) },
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

  async function probe() {
    setBusy(true)
    try {
      const payload = await postJson<unknown>('/api/feishu-bitable/probe', {})
      if (!isFeishuBitablePublicStatus(payload)) throw new Error('探测后未返回真实接入状态')
      persistReadyRef.current = false
      const remaining = readFeishuSettingsDraft(draftOwnerId)
      applyStatus(payload, remaining)
      persistReadyRef.current = true
      dispatchToast(payload.mode === 'mock' ? '已读取本地 Mock 表结构，仍不是真实飞书接入。' : '试连接成功，已读取飞书表头。', payload.mode === 'mock' ? 'info' : 'success')
    } catch (probeError) {
      dispatchToast(requestErrorMessage(probeError, '探测飞书多维表格失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  const autoProbedRef = useRef(false)
  useEffect(() => {
    if (autoProbedRef.current || busy || loading) return
    if (!status?.credentialsConfigured || !status?.bitableAppTokenConfigured) return
    if (panel !== 'plan-mapping' && panel !== 'order-mapping') return
    const currentTableId = panel === 'plan-mapping' ? planTableId : orderTableId
    if (!currentTableId) return
    const currentTable = status.discoveredTables?.find((t) => t.tableId === currentTableId)
    const hasOptions = currentTable?.fields?.some((f) => (f.options?.length ?? 0) > 0)
    if (!hasOptions) {
      autoProbedRef.current = true
      void probe()
    }
  }, [busy, loading, panel, planTableId, orderTableId, status])

  async function sync() {
    setBusy(true)
    try {
      const payload = await postJson<{ status?: unknown; summary?: FeishuBitablePublicStatus['lastSyncSummary'] }>('/api/feishu-bitable/sync', {})
      if (!isFeishuBitablePublicStatus(payload.status)) throw new Error('同步后未返回真实接入状态')
      persistReadyRef.current = false
      applyStatus(payload.status, readFeishuSettingsDraft(draftOwnerId))
      persistReadyRef.current = true
      const issues = payload.summary?.mappingIssues ?? payload.status.lastSyncSummary?.mappingIssues ?? []
      if (issues.length) {
        dispatchToast(`同步完成，但有 ${issues.length} 条记录未能写入。`, 'error')
      } else {
        dispatchToast(payload.status.mode === 'mock' ? '已从本地 Mock 同步计划和订单，不是真实飞书数据。' : '已从飞书多维表格同步计划和订单。', payload.status.mode === 'mock' ? 'info' : 'success')
      }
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
    : '计划和订单从飞书多维表格同步。连接配置在系统设置中维护；预留库存百分比在计划列表中调节。'
  const credentialsSummary = status?.appId
    ? `App ID ${status.appIdMasked}${status.appSecretConfigured ? ' · Secret 已保存' : ' · 尚未保存 Secret'}`
    : '尚未填写 Stoka 专用 App ID / App Secret'
  const tablesSummary = [
    status?.bitableAppTokenMasked ? `表格 ${status.bitableAppTokenMasked}` : '未贴表格链接',
    `计划表 ${status?.tables.plans.tableName || status?.tables.plans.tableId || '未配置'}`,
    `订单表 ${status?.tables.orders.tableName || status?.tables.orders.tableId || '未配置'}`,
  ].join(' · ')
  const planMappingSummary = planFieldNames.length
    ? mappingHasSelection(planMapping, PLAN_MAPPING_FIELDS)
      ? `从飞书列选择：${mappingSummary(planMapping, PLAN_MAPPING_FIELDS)}`
      : '已读取飞书列，请从下拉选择匹配'
    : '请先试连接，再从下拉选择飞书列'
  const orderMappingSummary = orderFieldNames.length
    ? mappingHasSelection(orderMapping, ORDER_MAPPING_FIELDS)
      ? `从飞书列选择：${mappingSummary(orderMapping, ORDER_MAPPING_FIELDS)}`
      : '已读取飞书列，请从下拉选择匹配'
    : '请先试连接，再从下拉选择飞书列'
  const canSavePlanMapping = mappingSelectionComplete(planMapping, PLAN_MAPPING_FIELDS, planFieldNames)
  const canSaveOrderMapping = mappingSelectionComplete(orderMapping, ORDER_MAPPING_FIELDS, orderFieldNames)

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
            <p>打开飞书开放平台 → 企业自建应用 → 凭证与基础信息。必须是 Stoka 专用应用。</p>
            <FormGrid>
              <HelpInput
                label="App ID"
                description="从「凭证与基础信息」复制，形如 cli_。不要填写 Seal 或 Expenses 的 App ID。"
                value={appId}
                placeholder="cli_..."
                autoComplete="off"
                onChange={setAppId}
              />
              <HelpInput
                label="App Secret"
                description="同一页复制。保存后不再回显明文；留空表示保持已保存的密钥。App Secret 不会写入自动保存的草稿。"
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
            <p>打开飞书表格，复制浏览器地址栏整段链接粘贴即可。知识库 /wiki/ 和独立表格 /base/ 都可以，不用自己从地址里抠 token。</p>
            <FormGrid>
              <HelpInput
                label="飞书表格链接"
                description="整段粘贴即可，例如 https://xxx.feishu.cn/wiki/... 或 /base/... 。把 Stoka 应用加为该表格的文档应用后再试连接。"
                value={bitableAppToken}
                placeholder={status.bitableAppTokenMasked ? `已保存 ${status.bitableAppTokenMasked}` : '粘贴飞书表格完整链接'}
                autoComplete="off"
                onChange={applyBitableLink}
              />
              <HelpInput
                label="计划表 ID"
                description="链接里带 table= 时会自动填入。试连接成功后也可以从下拉选择。"
                value={planTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'plan')}
              />
              <HelpInput
                label="订单表 ID"
                description="计划和订单如果是同一文档里的两张表，试连接后从下拉选另一张。只同步计划时可留空。"
                value={orderTableId}
                placeholder="tbl..."
                autoComplete="off"
                onChange={(value) => applyTableId(value, 'order')}
              />
              {planOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择计划表"
                  description="试连接成功后，用这里选择计划表。仍以文本框中的 ID 为准。"
                  value={planTableId}
                  onChange={selectPlanTable}
                  options={planOptions}
                  emptyLabel="未选择"
                />
              ) : null}
              {orderOptions.length > 0 ? (
                <HelpSelect
                  label="从试连接结果选择订单表"
                  description="试连接成功后，用这里选择订单表。"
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
                      onChange={(value) => setPlanMapping((current) => ({ ...current, [field.key]: value }))}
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
                          value={planCustomerMapping[optName] ?? autoMatchedCustomerId(optName)}
                          onChange={(val) => setPlanCustomerMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaCustomerSelectOptions}
                          emptyLabel="请选择 Stoka 客户"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到预设客户选项。如飞书表中包含新选项，请点击上方「刷新飞书字段与选项」，或在下方补充添加。
                    </p>
                  )}
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', maxWidth: '420px', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>+ 补充映射：</span>
                    <input
                      style={{ flex: 1, padding: '0.375rem 0.625rem', fontSize: '0.875rem', borderRadius: '4px', border: '1px solid var(--border-subtle, #cbd5e1)' }}
                      placeholder="输入未在上方列出的飞书名称"
                      value={newPlanCustomer}
                      onChange={(e) => setNewPlanCustomer(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddPlanCustomer(); } }}
                    />
                    <Button onClick={handleAddPlanCustomer}>添加</Button>
                  </div>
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
                  {discoveredProductOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredProductOptions.map((optName) => (
                        <HelpSelect
                          key={`prod-opt-${optName}`}
                          label={optName}
                          value={planProductMapping[optName] ?? autoMatchedProductId(optName)}
                          onChange={(val) => setPlanProductMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaProductSelectOptions}
                          emptyLabel="请选择 Stoka 产品"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到预设产品选项。如飞书表中包含新选项，请点击上方「刷新飞书字段与选项」，或在下方补充添加。
                    </p>
                  )}
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', maxWidth: '420px', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>+ 补充映射：</span>
                    <input
                      style={{ flex: 1, padding: '0.375rem 0.625rem', fontSize: '0.875rem', borderRadius: '4px', border: '1px solid var(--border-subtle, #cbd5e1)' }}
                      placeholder="输入未在上方列出的飞书名称"
                      value={newPlanProduct}
                      onChange={(e) => setNewPlanProduct(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddPlanProduct(); } }}
                    />
                    <Button onClick={handleAddPlanProduct}>添加</Button>
                  </div>
                </div>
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
                      onChange={(value) => setOrderMapping((current) => ({ ...current, [field.key]: value }))}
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
                          value={orderCustomerMapping[optName] ?? autoMatchedCustomerId(optName)}
                          onChange={(val) => setOrderCustomerMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaCustomerSelectOptions}
                          emptyLabel="请选择 Stoka 客户"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到预设客户选项。如飞书表中包含新选项，请点击上方「刷新飞书字段与选项」，或在下方补充添加。
                    </p>
                  )}
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', maxWidth: '420px', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>+ 补充映射：</span>
                    <input
                      style={{ flex: 1, padding: '0.375rem 0.625rem', fontSize: '0.875rem', borderRadius: '4px', border: '1px solid var(--border-subtle, #cbd5e1)' }}
                      placeholder="输入未在上方列出的飞书名称"
                      value={newOrderCustomer}
                      onChange={(e) => setNewOrderCustomer(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddOrderCustomer(); } }}
                    />
                    <Button onClick={handleAddOrderCustomer}>添加</Button>
                  </div>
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
                  {discoveredOrderProductOptions.length > 0 ? (
                    <FormGrid>
                      {discoveredOrderProductOptions.map((optName) => (
                        <HelpSelect
                          key={`order-prod-opt-${optName}`}
                          label={optName}
                          value={orderProductMapping[optName] ?? autoMatchedProductId(optName)}
                          onChange={(val) => setOrderProductMapping((current) => ({ ...current, [optName]: val }))}
                          options={stokaProductSelectOptions}
                          emptyLabel="请选择 Stoka 产品"
                          required
                        />
                      ))}
                    </FormGrid>
                  ) : (
                    <p className="muted" style={{ fontSize: '0.875rem' }}>
                      未读取到预设产品选项。如飞书表中包含新选项，请点击上方「刷新飞书字段与选项」，或在下方补充添加。
                    </p>
                  )}
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', maxWidth: '420px', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>+ 补充映射：</span>
                    <input
                      style={{ flex: 1, padding: '0.375rem 0.625rem', fontSize: '0.875rem', borderRadius: '4px', border: '1px solid var(--border-subtle, #cbd5e1)' }}
                      placeholder="输入未在上方列出的飞书名称"
                      value={newOrderProduct}
                      onChange={(e) => setNewOrderProduct(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddOrderProduct(); } }}
                    />
                    <Button onClick={handleAddOrderProduct}>添加</Button>
                  </div>
                </div>
              </>
            )}
          </>
        ) : null}
        <p className="muted" style={{ fontSize: '0.8125rem' }}>
          {panelHasFeishuDraft(panel, draftSections)
            ? `草稿已自动保存${draftSavedAt ? ` (${draftSavedAt.slice(11, 19)})` : ''}`
            : '内容将自动保存为草稿'}
        </p>
        <ModalActions>
          {panelHasFeishuDraft(panel, draftSections) ? (
            <Button onClick={() => discardPanelDraft(panel)}>放弃草稿</Button>
          ) : null}
          <Button
            icon={<Save size={15} />}
            disabled={
              busy
              || (panel === 'plan-mapping' && !canSavePlanMapping)
              || (panel === 'order-mapping' && !canSaveOrderMapping)
            }
            variant="primary"
            onClick={() => void savePanel(panel)}
          >
            {panel === 'credentials'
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
            extraActions={variant === 'workspace' ? (
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void loadStatus()}>刷新状态</Button>
                <Button icon={<Settings2 size={15} />} onClick={jumpToSettings}>连接飞书多维表格</Button>
                {canSync ? <Button icon={<RefreshCw size={15} />} variant="primary" disabled={busy} onClick={() => void sync()}>同步计划和订单</Button> : null}
              </FormActions>
            ) : null}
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
                    actionLabel="配置计划列映射"
                    onOpen={() => openPanel('plan-mapping')}
                  />
                  <SettingsEditorRow
                    title="订单列映射"
                    summary={orderMappingSummary}
                    hasDraft={draftSections.orderMapping}
                    actionLabel="配置订单列映射"
                    onOpen={() => openPanel('order-mapping')}
                  />
                </div>
              </PermissionGate>
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void loadStatus()}>刷新状态</Button>
                {canManage ? <Button icon={<Unplug size={15} />} disabled={busy} onClick={() => void probe()}>试连接</Button> : null}
                {canSync ? <Button icon={<RefreshCw size={15} />} variant="primary" disabled={busy} onClick={() => void sync()}>同步计划和订单</Button> : null}
              </FormActions>
            </>
          ) : null}
        </Stack>
      ) : null}
      {editorModal}
    </Panel>
  )
}
