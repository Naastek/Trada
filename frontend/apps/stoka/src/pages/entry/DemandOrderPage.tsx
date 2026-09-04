import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CalendarCheck, ClipboardList, ReceiptText, Save } from 'lucide-react'
import type { AppData, User } from '../../types'
import { putJson } from '../../api/client'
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
  SummaryStrip,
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
  ORDER_TABLE_PANEL_ID,
  PLAN_TABLE_PANEL_ID,
  resolveWorkspaceCustomerId,
  scrollToSection,
} from '../../demandOrderWorkspace'
import { PlanEntrySection } from './PlanEntrySection'
import { OrderEntrySection } from './OrderEntrySection'
import { FeishuBitablePanel } from '../../components/FeishuBitablePanel'
import { hasStokaPermission } from '../../navigation'
import { ALL_CUSTOMERS_VALUE } from '../../demandOrderQuery'
import { isAllCustomersScope } from '../../demandOrderWorkspace'
import './planWorkspace.css'

function focusSection(focus: DemandOrderFocus) {
  scrollToSection(focus === 'orders' ? ORDER_TABLE_PANEL_ID : PLAN_TABLE_PANEL_ID)
}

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
  planScenario,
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
  planScenario?: Record<string, string>
}) {
  const customerOptions = useMemo(() => activeCustomers(data), [data])
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(() => (
    resolveWorkspaceCustomerId(customerOptions, user, readDemandOrderCustomerId())
  ))
  const [planActions, setPlanActions] = useState<ReactNode>(null)
  const [message, setMessage] = useState('')
  const [showFeishuSettings, setShowFeishuSettings] = useState(false)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const summary = useMemo(
    () => buildDemandOrderSummary(data, customerId, todayLocalDate()),
    [customerId, data],
  )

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
    if (!customerId) return
    setMessage('')
    try {
      await putJson('/api/user-preferences/default-customer', { customerId })
      setMessage('默认客户已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '默认客户保存失败')
    }
  }

  const customerFacts = [
    ...(canReadPlans ? [{ label: '分摊模板', value: `${summary.templateCount} 个` }] : []),
    ...(canReadOrders ? [{ label: '订单记录', value: `${summary.orderCount} 条` }] : []),
  ]
  const summaryItems = [
    ...(canReadPlans ? [{
      key: 'plans',
      label: '当前客户计划',
      value: `${summary.currentPlanCount} 条`,
      note: `${isAllCustomersScope(customerId) ? '全部客户' : selectedCustomer?.customer_name ?? '未选择客户'} · 计划放大以右上角全局浮动条为准`,
      icon: <ClipboardList size={14} aria-hidden="true" />,
      onClick: () => jumpTo('plans'),
    }] : []),
    ...(canReadOrders ? [{
      key: 'orders',
      label: '当前客户订单',
      value: `${summary.orderCount} 条 · ${ton(summary.orderQtyTon)} 吨`,
      note: `${isAllCustomersScope(customerId) ? '全部客户' : selectedCustomer?.customer_name ?? '未选择客户'} · 全部记录`,
      icon: <ReceiptText size={14} aria-hidden="true" />,
      onClick: () => jumpTo('orders'),
    }, {
      key: 'coverage',
      label: '近两周覆盖不足',
      value: `${summary.riskCount} 条订单`,
      tone: summary.riskCount > 0 ? 'danger' as const : 'ok' as const,
      note: summary.riskCount > 0 ? `缺 ${ton(summary.riskShortageQtyTon)} 吨，需确认调货或补船期` : '覆盖正常',
      icon: <AlertTriangle size={14} aria-hidden="true" />,
      onClick: () => jumpTo('orders'),
    }, {
      key: 'week',
      label: '本周出货',
      value: `${summary.weekCount} 条 · ${ton(summary.weekQtyTon)} 吨`,
      tone: summary.weekCount > 0 ? 'ok' as const : 'neutral' as const,
      note: `${displayDate(summary.currentWeekStart)} → ${displayDate(summary.currentWeekEnd)}`,
      icon: <CalendarCheck size={14} aria-hidden="true" />,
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
    <Page title="计划与订单" action={planActions}>
      <div className="plan-order-workspace">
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
        <CustomerContextBar
          currentCustomerName={selectedCustomer?.customer_name ?? ''}
          value={customerId}
          options={[{ value: ALL_CUSTOMERS_VALUE, label: '全部客户' }, ...customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))]}
          facts={customerFacts}
          onChange={selectCustomer}
          actions={(
            <Button disabled={!customerId || isAllCustomersScope(customerId)} icon={<Save size={15} />} onClick={() => void saveDefaultCustomer()}>
              设为默认客户
            </Button>
          )}
        />
        {summaryItems.length > 0 ? (
          <SummaryStrip label={summaryLabel} items={summaryItems} />
        ) : null}
        {customerId && !isAllCustomersScope(customerId) ? (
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
            data={data}
            reload={reload}
            user={user}
            customerId={customerId}
            canEdit={canEditPlans}
            onHeaderActions={setPlanActions}
            planScenario={planScenario}
          />
        ) : null}
        {canReadOrders ? (
          <OrderEntrySection
            data={data}
            reload={reload}
            user={user}
            customerId={customerId}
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
      </div>
    </Page>
  )
}
