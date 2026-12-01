import { useEffect, useMemo, useState } from 'react'
import { Check, Save } from 'lucide-react'
import { EmptyState } from '@trada/ui/states'
import type { AppData, User } from '../../types'
import { putJson, requestErrorMessage } from '../../api/client'
import type { PlanModel } from '../../planModel'
import { planningCustomers } from '../../utils/format'
import {
  Button,
  CustomerContextBar,
  Message,
  Page,
  Stack,
} from '../../components/Primitives'
import {
  demandOrderStateUpdates,
  readDemandOrderCustomerId,
  replaceDemandOrderSearchParams,
  type DemandOrderFocus,
} from '../../demandOrderQuery'
import {
  availableDefaultCustomerIds,
  orderedWorkspaceCustomers,
  resolveSingleCustomerId,
} from '../../demandOrderWorkspace'
import { CustomerPlanMatrixWorkspace } from './CustomerPlanMatrixWorkspace'
import './planWorkspace.css'

type DefaultCustomerPreference = Pick<
  User,
  'defaultCustomerId' | 'defaultAllCustomers' | 'defaultCustomerIds' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers'
>

export function DemandOrderPage({
  data,
  reload,
  user,
  canReadPlans = true,
  canEditPlans = true,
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
  const customerOptions = useMemo(() => orderedWorkspaceCustomers(planningCustomers(data), user), [data, user])
  const [customerId, setCustomerId] = useState(() => (
    resolveSingleCustomerId(customerOptions, user, readDemandOrderCustomerId())
  ))
  const [message, setMessage] = useState('')
  const [savingDefaultCustomer, setSavingDefaultCustomer] = useState(false)
  const [savedDefault, setSavedDefault] = useState<DefaultCustomerPreference>(() => ({
    defaultCustomerId: user?.defaultCustomerId,
    defaultAllCustomers: user?.defaultAllCustomers,
    defaultCustomerIds: user?.defaultCustomerIds,
  }))

  const savedDefaultIds = availableDefaultCustomerIds(customerOptions, savedDefault)
  const savedSingleDefaultCustomerId = !savedDefault.defaultAllCustomers && savedDefaultIds.length <= 1
    ? (savedDefaultIds[0] ?? savedDefault.defaultCustomerId ?? '')
    : ''
  const isDefaultCustomer = Boolean(customerId && customerId === savedSingleDefaultCustomerId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)

  useEffect(() => {
    setSavedDefault({
      defaultCustomerId: user?.defaultCustomerId,
      defaultAllCustomers: user?.defaultAllCustomers,
      defaultCustomerIds: user?.defaultCustomerIds,
    })
  }, [user?.id, user?.defaultCustomerId, user?.defaultAllCustomers, user?.defaultCustomerIds])

  useEffect(() => {
    const nextCustomerId = resolveSingleCustomerId(customerOptions, user, readDemandOrderCustomerId() ?? customerId)
    if (nextCustomerId !== customerId) setCustomerId(nextCustomerId)
  }, [customerId, customerOptions, user])

  useEffect(() => {
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: customerId || null }))
  }, [customerId])

  function selectCustomer(nextCustomerId: string) {
    setCustomerId(nextCustomerId)
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: nextCustomerId || null }))
  }

  async function saveDefaultCustomer() {
    if (!customerId || isDefaultCustomer || savingDefaultCustomer) return
    setMessage('')
    setSavingDefaultCustomer(true)
    try {
      const preferences = await putJson<DefaultCustomerPreference>('/api/user-preferences/default-customer', {
        customerId,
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

  if (!canReadPlans) {
    return (
      <Page title="客户计划">
        <EmptyState title="暂无客户计划查看权限" />
      </Page>
    )
  }

  if (customerOptions.length === 0 || !customerId) {
    return (
      <Page title="客户计划">
        <EmptyState
          title="暂无可录入计划的客户"
          message="请先在往来集团中维护参与计划的客户。"
        />
      </Page>
    )
  }

  return (
    <div className="plan-order-workspace">
      <div className="plan-workspace-customer-filter">
        <div className={isDefaultCustomer ? 'plan-customer-preference plan-customer-preference--default' : 'plan-customer-preference'}>
          <CustomerContextBar
            currentCustomerName={selectedCustomer?.customer_name ?? ''}
            value={customerId}
            options={customerOptions.map((row) => ({
              value: row.id,
              label: row.id === savedSingleDefaultCustomerId ? `${row.customer_name}（默认）` : row.customer_name,
            }))}
            onChange={selectCustomer}
            actions={(
              <Button
                disabled={!customerId || isDefaultCustomer || savingDefaultCustomer}
                icon={isDefaultCustomer ? <Check size={15} /> : <Save size={15} />}
                onClick={() => void saveDefaultCustomer()}
                loading={savingDefaultCustomer}
              >
                {isDefaultCustomer ? '已是默认客户' : '设为默认客户'}
              </Button>
            )}
          />
        </div>
      </div>
      <Page title="客户计划">
        <Stack>
          <Message value={message} />
          <CustomerPlanMatrixWorkspace
            customerId={customerId}
            canEdit={canEditPlans}
            onSaved={reload}
          />
        </Stack>
      </Page>
    </div>
  )
}
