import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CalendarCheck, Check, ClipboardList, ReceiptText, Save } from 'lucide-react'
import type { AppData, User } from '../../types'
import { requestErrorMessage, putJson } from '../../api/client'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { activeCustomers, activeProducts, activeWarehouses, displayDate, todayLocalDate, ton } from '../../utils/format'
import {
  Button,
  CollapsiblePanel,
  CustomerContextBar,
  Message,
  Modal,
  Page,
  Stack,
} from '../../components/Primitives'
import { PlanOrderComparisonPanel } from '../../components/PlanOrderComparisonPanel'
import {
  demandOrderStateUpdates,
  readDemandOrderCustomerId,
  readDemandOrderFocus,
  replaceDemandOrderSearchParams,
  type DemandOrderFocus,
} from '../../demandOrderQuery'
import {
  buildDemandOrderSummary,
  availableDefaultCustomerIds,
  dataForDefaultCustomers,
  orderedWorkspaceCustomers,
  ORDER_TABLE_PANEL_ID,
  PLAN_TABLE_PANEL_ID,
  resolveWorkspaceCustomerId,
  scrollToSection,
} from '../../demandOrderWorkspace'
import { PlanEntrySection } from './PlanEntrySection'
import { OrderEntrySection } from './OrderEntrySection'
import { FeishuBitablePanel } from '../../components/FeishuBitablePanel'
import { hasStokaPermission } from '../../navigation'
import { ALL_CUSTOMERS_VALUE, DEFAULT_CUSTOMERS_VALUE } from '../../demandOrderQuery'
import { isAllCustomersScope } from '../../demandOrderWorkspace'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import './planWorkspace.css'

function focusSection(focus: DemandOrderFocus) {
  scrollToSection(focus === 'orders' ? ORDER_TABLE_PANEL_ID : PLAN_TABLE_PANEL_ID)
}

type DefaultCustomerPreference = Pick<User, 'defaultCustomerId' | 'defaultAllCustomers' | 'defaultCustomerIds' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers'>

export function DemandOrderPage({
  data,
  reload,
  user,
  planModel = DEFAULT_PLAN_MODEL,
  canReadPlans = true,
  canEditPlans = true,
  canReadOrders = true,
  canEditOrders = true,
  initialFocus = 'plans',
  onOpenPlanAmplification,
  onUserPreferencesChange,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  planModel?: PlanModel
  canReadPlans?: boolean
  canEditPlans?: boolean
  canReadOrders?: boolean
  canEditOrders?: boolean
  initialFocus?: DemandOrderFocus
  onOpenFeishuSettings?: () => void
  onOpenPlanAmplification?: (target: { planId?: string; customerId?: string }) => void
  onUserPreferencesChange?: (preferences: DefaultCustomerPreference) => void
}) {
  const workspaceRef = useRef<HTMLDivElement>(null)
  const [customerFilterTop, setCustomerFilterTop] = useState(0)
  useEffect(() => {
    const toolbar = workspaceRef.current?.closest('.main-area')?.querySelector<HTMLElement>('.stoka-plan-toolbar')
    if (!toolbar) return
    const measure = () => setCustomerFilterTop((Number.parseFloat(getComputedStyle(toolbar).top) || 0) + toolbar.getBoundingClientRect().height + 8)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(toolbar)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  const customerOptions = useMemo(() => orderedWorkspaceCustomers(activeCustomers(data), user), [data, user])
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(() => (
    resolveWorkspaceCustomerId(customerOptions, user, readDemandOrderCustomerId())
  ))
  const [planActions, setPlanActions] = useState<ReactNode>(null)
  const [message, setMessage] = useState('')
  const [savingDefaultCustomer, setSavingDefaultCustomer] = useState(false)
  const [savedDefault, setSavedDefault] = useState<DefaultCustomerPreference>(() => ({
    defaultCustomerId: user?.defaultCustomerId,
    defaultAllCustomers: user?.defaultAllCustomers,
    defaultCustomerIds: user?.defaultCustomerIds,
  }))
  const savedDefaultIds = availableDefaultCustomerIds(customerOptions, savedDefault)
  const savedDefaultCustomerId = savedDefault.defaultAllCustomers
    ? ALL_CUSTOMERS_VALUE
    : savedDefaultIds.length > 1 ? DEFAULT_CUSTOMERS_VALUE : savedDefaultIds[0] ?? savedDefault.defaultCustomerId
  const isDefaultCustomer = Boolean(customerId && customerId === savedDefaultCustomerId)
  const [showFeishuSettings, setShowFeishuSettings] = useState(false)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const isDefaultGroup = customerId === DEFAULT_CUSTOMERS_VALUE
  const scopedData = useMemo(() => isDefaultGroup
    ? dataForDefaultCustomers(data, availableDefaultCustomerIds(customerOptions, savedDefault))
    : data, [isDefaultGroup, data, customerOptions, savedDefault])
  const scopedCustomerId = isDefaultGroup ? ALL_CUSTOMERS_VALUE : customerId
  const summary = useMemo(
    () => buildDemandOrderSummary(scopedData, scopedCustomerId, todayLocalDate()),
    [scopedCustomerId, scopedData],
  )

  useEffect(() => {
    setSavedDefault({
      defaultCustomerId: user?.defaultCustomerId,
      defaultAllCustomers: user?.defaultAllCustomers,
      defaultCustomerIds: user?.defaultCustomerIds,
    })
  }, [user?.id, user?.defaultCustomerId, user?.defaultAllCustomers, user?.defaultCustomerIds])

  useEffect(() => {
    const nextCustomerId = resolveWorkspaceCustomerId(customerOptions, user, readDemandOrderCustomerId() ?? customerId)
    if (nextCustomerId !== customerId) setCustomerId(nextCustomerId)
  }, [customerId, customerOptions, user])

  useEffect(() => {
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: customerId || null }))
  }, [customerId])

  useEffect(() => {
    const focus = readDemandOrderFocus() ?? initialFocus
    if (focus === 'orders' && canReadOrders) focusSection('orders')
    else if (readDemandOrderFocus() === 'plans' && canReadPlans) focusSection('plans')
  }, [canReadOrders, canReadPlans, initialFocus])

  function selectCustomer(nextCustomerId: string) {
    setCustomerId(nextCustomerId)
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: nextCustomerId || null }))
  }

  function jumpTo(focus: DemandOrderFocus) {
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ focus }))
    focusSection(focus)
  }

  async function saveDefaultCustomer() {
    if (!customerId || isDefaultCustomer || isDefaultGroup || savingDefaultCustomer) return
    setMessage('')
    setSavingDefaultCustomer(true)
    try {
      const preferences = await putJson<DefaultCustomerPreference>('/api/user-preferences/default-customer', {
        customerId: isAllCustomersScope(customerId) ? null : customerId,
      })
      setSavedDefault(preferences)
      onUserPreferencesChange?.(preferences)
      setMessage('默认客户已更新')
    } catch (error) {
      setMessage(requestErrorMessage(error, '默认客户保存失败'))
    } finally {
      setSavingDefaultCustomer(false)
    }
  }

  const customerFacts = [
    ...(canReadOrders ? [{ label: '订单记录', value: `${summary.orderCount} 条` }] : []),
  ]
  const summaryItems = [
    ...(canReadPlans ? [{
      id: 'current-plans',
      label: '未过期计划',
      value: <>{summary.currentPlanCount.toLocaleString('zh-CN')}<small className="plan-metric-unit">条</small></>,
      description: `${isDefaultGroup ? '我的默认客户' : isAllCustomersScope(customerId) ? '全部客户' : selectedCustomer?.customer_name ?? '未选择客户'}，不含历史计划`,
      icon: <ClipboardList size={14} aria-hidden="true" />,
      severity: 'info' as const,
      active: summary.currentPlanCount > 0,
      onClick: () => jumpTo('plans'),
    }] : []),
    ...(canReadOrders ? [{
      id: 'upcoming-orders',
      label: '待到货订单',
      value: <>{ton(summary.upcomingOrderQtyTon)}<small className="plan-metric-unit">吨</small></>,
      description: `${summary.upcomingOrderCount} 条已发布订单，今天及以后`,
      icon: <ReceiptText size={14} aria-hidden="true" />,
      severity: 'attention' as const,
      active: summary.upcomingOrderCount > 0,
      onClick: () => jumpTo('orders'),
    }, {
      id: 'two-week-known-shortage',
      label: '两周已知缺口',
      value: <>{ton(summary.riskShortageQtyTon)}<small className="plan-metric-unit">吨</small></>,
      description: summary.nearTermOrderCount === 0 ? '未来两周无待到货订单' : `${summary.riskCount} 条订单有已知缺口`,
      icon: <AlertTriangle size={14} aria-hidden="true" />,
      severity: summary.riskShortageQtyTon > 0 ? 'warning' as const : 'normal' as const,
      active: summary.riskShortageQtyTon > 0,
      onClick: () => jumpTo('orders'),
    }, {
      id: 'coverage-pending',
      label: '订单覆盖待确认',
      value: summary.coverageUnknownCount,
      description: summary.coverageUnknownCount > 0 ? `${summary.coverageUnknownCount} 条订单缺少覆盖结果，请更新计划预警` : '所有近期待到货订单已有覆盖结果',
      icon: <AlertTriangle size={14} aria-hidden="true" />,
      state: summary.coverageUnknownCount > 0 ? 'unknown' as const : 'ready' as const,
      statusLabel: '待确认',
      active: summary.coverageUnknownCount > 0,
      priority: 2,
      onClick: () => jumpTo('orders'),
    }, {
      id: 'this-week-orders',
      label: '本周待到货',
      value: <>{ton(summary.weekQtyTon)}<small className="plan-metric-unit">吨</small></>,
      description: `${summary.weekCount} 条订单，截至 ${displayDate(summary.currentWeekEnd)}`,
      icon: <CalendarCheck size={14} aria-hidden="true" />,
      severity: 'attention' as const,
      active: summary.weekCount > 0,
      onClick: () => jumpTo('orders'),
    }] : []),
  ]
  const summaryLabel = canReadPlans && canReadOrders
    ? '计划与订单概览'
    : canReadOrders
      ? '订单录入概览'
      : '计划录入概览'
  const canManageFeishu = user ? hasStokaPermission(user, 'system.parameters.manage') : canEditPlans || canEditOrders

  return (
    <div className="plan-order-workspace" ref={workspaceRef}>
        <div className="plan-workspace-customer-filter" style={{ top: customerFilterTop }}>
        <div className={isDefaultCustomer ? 'plan-customer-preference plan-customer-preference--default' : 'plan-customer-preference'}>
        <CustomerContextBar
          currentCustomerName={selectedCustomer?.customer_name ?? ''}
          value={customerId}
          options={[{ value: ALL_CUSTOMERS_VALUE, label: '全部客户' },
            ...(savedDefaultIds.length > 1 ? [{ value: DEFAULT_CUSTOMERS_VALUE, label: '我的默认客户' }] : []),
            ...customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))]
            .map((option) => ({ ...option, label: option.value === savedDefaultCustomerId ? `${option.label}（默认）` : option.label }))}
          facts={customerFacts}
          onChange={selectCustomer}
          actions={(
            <Button disabled={!customerId || isDefaultCustomer || savingDefaultCustomer} icon={isDefaultCustomer ? <Check size={15} /> : <Save size={15} />} onClick={() => void saveDefaultCustomer()} loading={savingDefaultCustomer}>
              {isDefaultCustomer ? '已是默认客户' : '设为默认客户'}
            </Button>
          )}
        />
        </div>
        </div>
      <Page title="计划与订单" action={planActions}>
      <Stack>
        <Message value={message} />
        <FeishuBitablePanel
          variant="workspace"
          draftOwnerId={user?.id ?? ''}
          canSync={canEditPlans || canEditOrders}
          onSynced={reload}
          canManage={canManageFeishu}
          onOpenSettings={() => setShowFeishuSettings(true)}
        />
        {summaryItems.length > 0 ? (
          <DynamicSummary preferenceKey="plan-orders" title={summaryLabel} items={summaryItems} defaultVisibleCount={5} />
        ) : null}
        {customerId && !isAllCustomersScope(customerId) && !isDefaultGroup ? (
          <CollapsiblePanel
            title="计划 vs 订单"
            titleHint="计划和订单仍是两条独立计算线；这里只对比叫货率，不把数量互相抵扣。"
            defaultOpen={false}
          >
            <PlanOrderComparisonPanel
              customerId={customerId}
              planModel={planModel}
              customers={customerOptions}
              products={activeProducts(data)}
              warehouses={warehouseOptions}
            />
          </CollapsiblePanel>
        ) : null}
        {canReadPlans ? (
          <PlanEntrySection
            data={scopedData}
            reload={reload}
            user={user}
            customerId={scopedCustomerId}
            canEdit={canEditPlans}
            canReadOrders={canReadOrders}
            onHeaderActions={setPlanActions}
            onOpenPlanAmplification={onOpenPlanAmplification}
          />
        ) : null}
        {canReadOrders ? (
          <OrderEntrySection
            data={scopedData}
            reload={reload}
            user={user}
            customerId={scopedCustomerId}
            canEdit={canEditOrders}
          />
        ) : null}
        <Modal title="飞书计划与订单设置" open={showFeishuSettings} onClose={() => setShowFeishuSettings(false)}>
          <FeishuBitablePanel
            variant="settings"
            inPlaceSettings
            draftOwnerId={user?.id ?? ''}
            canManage={canManageFeishu}
            canSync={canEditPlans || canEditOrders}
            onSynced={async () => {
              setShowFeishuSettings(false)
              await reload()
            }}
          />
        </Modal>
      </Stack>
      </Page>
    </div>
  )
}
