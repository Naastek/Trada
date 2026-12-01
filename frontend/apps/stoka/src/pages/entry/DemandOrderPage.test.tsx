// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { putJson, requestJson } from '../../api/client'
import { DemandOrderPage } from './DemandOrderPage'
import { readDemandOrderCustomerId } from '../../demandOrderQuery'
import { ToastProvider } from '@trada/ui/toast'
import { STOKA_TOAST_EVENT } from '../../components/toastEvents'

function matrixPayloadFor(customerId: string) {
  const customerName = customerId === 'CUST-002' ? '正新鸡排' : customerId === 'CUST-003' ? '示例客户丙' : '塔斯汀'
  return {
    today: '2026-05-15',
    currentMonth: '2026-05',
    permissions: { canReadPlans: true, canWritePlans: true },
    customer: { id: customerId, customerCode: customerId, customerName },
    products: [
      {
        productId: 'SKU-001',
        productCode: 'SKU-001',
        productName: '土维艺起酥油',
        productFamily: '起酥油',
        specification: '10kg/箱',
        packageUnit: '箱',
        boxWeightKg: '10',
        matrixVersion: 'v1',
        nonMonthlyPlanCount: 0,
        lockedMonths: {},
        months: [
          { key: '2026-05', year: 2026, month: 5, startDate: '2026-05-01', endDate: '2026-05-31' },
          { key: '2026-06', year: 2026, month: 6, startDate: '2026-06-01', endDate: '2026-06-30' },
        ],
        rows: [
          {
            warehouseId: 'WH-001',
            warehouseCode: 'WH-001',
            warehouseName: '上海仓',
            portName: '上海',
            cellsByMonth: {
              '2026-05': { boxQty: customerId === 'CUST-002' ? 8000 : 5000, qtyTon: customerId === 'CUST-002' ? '80.000' : '50.000' },
            },
          },
        ],
      },
    ],
    availableWarehouses: [],
  }
}

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    putJson: vi.fn(),
    downloadXlsx: vi.fn(async () => undefined),
    requestJson: vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/customer-plan-matrix')) {
        const params = new URLSearchParams(url.split('?')[1] ?? '')
        return matrixPayloadFor(params.get('customerId') ?? 'CUST-001')
      }
      return actual.requestJson(url, init)
    }),
  }
})

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
  ],
  products: [{
    id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油',
    specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active',
  }],
  bindings: [
    { id: 'PCB-001', customer_id: 'CUST-001', product_id: 'SKU-001' },
    { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
  ],
  warehouses: [{
    id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东',
    warehouse_type: '星双耀港口大仓', status: 'active',
  }],
}

const orderOnlyUser: User = {
  id: 'USER-ORDER-ONLY',
  username: 'order-only',
  displayName: '只看订单',
  role: 'key_account',
  modulePermissions: {
    effectivePermissionKeys: ['entry.outbound_registration.read', 'entry.outbound_registration.write'],
  },
}

describe('DemandOrderPage workspace', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-02T12:00:00+08:00'))
  })

  afterEach(() => {
    vi.mocked(requestJson).mockClear()
    vi.mocked(putJson).mockClear()
    vi.useRealTimers()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('renders directly as a single-customer natural-month plan matrix without legacy summary, comparison, or flat plan list', async () => {
    render(<DemandOrderPage data={data} reload={async () => undefined} />)

    expect(screen.getByRole('heading', { level: 1, name: '客户计划' })).toBeInTheDocument()
    const customerGroup = screen.getByRole('group', { name: '客户' })
    expect(within(customerGroup).getAllByRole('button').map((btn) => btn.textContent)).toEqual(['塔斯汀', '正新鸡排'])
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')

    expect(await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: '计划录入单位切换' })).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: /全部客户|我的默认客户/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/订单记录/)).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '客户计划概览' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '计划 vs 订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '已保存计划' })).not.toBeInTheDocument()
    expect(screen.queryByText(/当前为多客户总览只读视图/)).not.toBeInTheDocument()
  })

  it('switches customer, updates URL, and reloads the natural-month matrix for that customer', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={async () => undefined} />)

    expect(await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()

    const customerGroup = screen.getByRole('group', { name: '客户' })
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))

    expect(readDemandOrderCustomerId()).toBe('CUST-002')
    expect(await screen.findByRole('table', { name: '正新鸡排 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
  })

  it('resolves directly to the first prioritized single customer when user prefers all customers or multiple defaults', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=demands&customerId=__default_customers__')
    const withThirdCustomer: AppData = {
      ...data,
      customers: [...data.customers, { id: 'CUST-003', customer_code: 'CUST-003', customer_name: '示例客户丙' }],
    }
    render(
      <DemandOrderPage
        data={withThirdCustomer}
        reload={async () => undefined}
        user={{
          id: 'PREF-USER',
          username: 'preferences',
          displayName: '示例',
          role: 'planner',
          defaultCustomerId: 'CUST-002',
          defaultCustomerIds: ['CUST-002', 'CUST-001'],
          defaultAllCustomers: true,
          responsibleCustomerIds: ['CUST-003'],
        }}
      />,
    )

    expect(readDemandOrderCustomerId()).toBe('CUST-002')
    expect(within(screen.getByRole('group', { name: '客户' })).getAllByRole('button').map((btn) => btn.textContent)).toEqual([
      '正新鸡排',
      '塔斯汀',
      '示例客户丙',
    ])
    expect(screen.getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('table', { name: '正新鸡排 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
  })

  it('shows empty state without demand read permission', () => {
    render(
      <DemandOrderPage
        data={data}
        reload={async () => undefined}
        user={orderOnlyUser}
        canReadPlans={false}
        canEditPlans={false}
      />,
    )

    expect(screen.getByText('暂无客户计划查看权限')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '客户' })).not.toBeInTheDocument()
  })

  it('shows empty state when there are no planning customers', () => {
    render(<DemandOrderPage data={{ ...data, customers: [] }} reload={async () => undefined} />)
    expect(screen.getByText('暂无可录入计划的客户')).toBeInTheDocument()
  })

  it('saves a single customer as default and marks it on a fresh visit', async () => {
    const interaction = userEvent.setup()
    const preferences = { defaultCustomerId: 'CUST-002', defaultAllCustomers: false, defaultCustomerIds: ['CUST-002'] }
    vi.mocked(putJson).mockResolvedValueOnce(preferences)
    const onUserPreferencesChange = vi.fn()
    const account: User = { id: 'TEST-DEFAULT', username: 'test-default', displayName: '示例', role: 'planner', defaultCustomerId: 'CUST-001' }
    const view = render(<DemandOrderPage data={data} reload={async () => undefined} user={account} onUserPreferencesChange={onUserPreferencesChange} />)

    expect(await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()

    await interaction.click(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '正新鸡排' }))
    expect(screen.getByRole('region', { name: '客户上下文' }).parentElement).not.toHaveClass('plan-customer-preference--default')
    await interaction.click(screen.getByRole('button', { name: '设为默认客户' }))
    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/user-preferences/default-customer', { customerId: 'CUST-002' }))
    expect(onUserPreferencesChange).toHaveBeenCalledWith(preferences)
    expect(screen.getByRole('button', { name: '正新鸡排（默认）' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()

    view.unmount()
    window.history.replaceState(null, '', '/trada/stoka/?view=demands')
    render(<DemandOrderPage data={data} reload={async () => undefined} user={{ ...account, ...preferences }} />)
    expect(readDemandOrderCustomerId()).toBe('CUST-002')
    expect(screen.getByRole('button', { name: '正新鸡排（默认）' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('table', { name: '正新鸡排 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
  })

  it('disables repeated default-customer saves while pending and preserves old state on failure', async () => {
    const interaction = userEvent.setup()
    let rejectSave!: (error: Error) => void
    vi.mocked(putJson).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    const onUserPreferencesChange = vi.fn()
    render(<ToastProvider eventName={STOKA_TOAST_EVENT}><DemandOrderPage data={data} reload={async () => undefined} onUserPreferencesChange={onUserPreferencesChange} /></ToastProvider>)

    expect(await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
    await interaction.click(screen.getByRole('button', { name: '正新鸡排' }))
    const save = screen.getByRole('button', { name: '设为默认客户' })
    await interaction.click(save)
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(save).toHaveAttribute('aria-busy', 'true')
    await act(async () => rejectSave(new Error('示例保存失败')))
    expect(screen.getByText('示例保存失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '设为默认客户' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '正新鸡排（默认）' })).not.toBeInTheDocument()
    expect(onUserPreferencesChange).not.toHaveBeenCalled()
  })
})
