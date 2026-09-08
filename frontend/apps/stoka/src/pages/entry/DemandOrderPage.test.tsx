// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { putJson, requestJson } from '../../api/client'
import { DemandOrderPage } from './DemandOrderPage'
import { readDemandOrderCustomerId } from '../../demandOrderQuery'
import { todayLocalDate } from '../../utils/format'
import { ToastProvider } from '@trada/ui/toast'
import { STOKA_TOAST_EVENT } from '../../components/toastEvents'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    putJson: vi.fn(),
    downloadXlsx: vi.fn(async () => undefined),
    requestJson: vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/plan-order-comparison')) return {
        customerId: 'CUST-001',
        from: '2026-05-01',
        to: '2026-05-31',
        grain: 'week',
        planModel: 'iso_week_linear',
        planModelLabel: '周线性',
        summary: { plannedQtyTon: '50.000', orderQtyTon: '12.000', varianceQtyTon: '-38.000', fillRatePct: 24, rowCount: 1 },
        periods: [],
        rows: [],
      }
      if (url.startsWith('/api/feishu-bitable')) {
        return {
          capabilityStatus: 'unconfigured',
          mode: 'mock',
          credentialsConfigured: true,
          appIdMasked: null,
          bitableAppTokenConfigured: false,
          bitableAppTokenMasked: null,
          mapping: { plans: {}, orders: {} },
          tables: {
            plans: { configured: false, tableId: null, tableName: null, fieldMappingComplete: false, missingFieldLabels: [], lastReadAt: null, lastReadRecordCount: null, lastError: null, capabilityStatus: 'unconfigured' },
            orders: { configured: false, tableId: null, tableName: null, fieldMappingComplete: false, missingFieldLabels: [], lastReadAt: null, lastReadRecordCount: null, lastError: null, capabilityStatus: 'unconfigured' },
          },
          discoveredTables: [],
          lastProbeAt: null,
          lastProbeStatus: null,
          lastProbeError: null,
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          lastSyncSummary: null,
          notes: ['当前为本地 Mock，不是真实飞书接入。'],
        }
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
  customerPlans: [{
    id: 'PLAN-001', customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-05-01', planEndDate: '2026-05-31',
    totalQtyTon: '50.000', totalBoxQty: 5000, planningBufferPct: '120', totalBufferedQtyTon: '60.000',
    totalBufferExtraQtyTon: '10.000', source: 'feishu_bitable', status: 'confirmed', createdBy: null,
    createdAt: '2026-05-01T08:00:00.000Z', updatedAt: '2026-05-01T08:00:00.000Z', splits: [],
  }, {
    id: 'PLAN-002', customerId: 'CUST-002', productId: 'SKU-001', planStartDate: '2026-06-01', planEndDate: '2026-06-30',
    totalQtyTon: '80.000', totalBoxQty: 8000, planningBufferPct: '120', totalBufferedQtyTon: '96.000',
    totalBufferExtraQtyTon: '16.000', source: 'feishu_bitable', status: 'confirmed', createdBy: null,
    createdAt: '2026-05-02T08:00:00.000Z', updatedAt: '2026-05-02T08:00:00.000Z', splits: [],
  }],
  actualPickups: [{
    id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-05-05',
    qtyTon: '12.000', boxQty: 120, status: 'posted', isExpired: true, source: 'feishu_bitable', createdBy: null,
    createdAt: '2026-05-05T08:00:00.000Z', cancelledBy: null, cancelledAt: null, remark: null,
  }, {
    id: 'ORDER-002', customerId: 'CUST-002', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-08',
    qtyTon: '8.000', boxQty: 80, status: 'posted', isExpired: true, source: 'feishu_bitable', createdBy: null,
    createdAt: '2026-06-08T08:00:00.000Z', cancelledBy: null, cancelledAt: null, remark: null,
  }],
}

const planOnlyUser: User = {
  id: 'USER-PLAN-ONLY',
  username: 'plan-only',
  displayName: '只看计划',
  role: 'key_account',
  modulePermissions: {
    effectivePermissionKeys: ['entry.demands.read', 'entry.demands.write'],
  },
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
    vi.useRealTimers()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('shows one shared customer bar, summary, and comparison for both sections', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={async () => undefined} />)

    expect(screen.getByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    expect(screen.getAllByRole('group', { name: '客户' })).toHaveLength(1)
    expect(screen.getByRole('group', { name: '计划与订单概览' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '已保存计划' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
    expect(screen.getByText('5月份')).toBeInTheDocument()
    expect(screen.getByText('2026/05/05')).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: /^(新增计划|编辑计划|管理分摊模板|新增订单|编辑订单|批量操作)$/ })).toHaveLength(0)
    expect(screen.queryByText('分摊模板')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '计划 vs 订单' }))
    expect(await screen.findByRole('heading', { name: '计划 vs 订单' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { name: '计划 vs 订单' })).toHaveLength(1)
  })

  it('keeps the selected customer in the URL and applies it to both tables', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={async () => undefined} />)

    const customerGroup = screen.getByRole('group', { name: '客户' })
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))

    await act(async () => {
      await Promise.resolve()
    })
    expect(readDemandOrderCustomerId()).toBe('CUST-002')
    expect(screen.getByText('6月份')).toBeInTheDocument()
    expect(screen.queryByText('5月份')).not.toBeInTheDocument()
    expect(screen.getByText('2026/06/08')).toBeInTheDocument()
    expect(screen.queryByText('2026/05/05')).not.toBeInTheDocument()
  })

  it('shows one legible main metric per card and keeps historical orders out of pending shipments', () => {
    render(<DemandOrderPage data={data} reload={async () => undefined} />)
    const summary = screen.getByRole('group', { name: '计划与订单概览' })
    const cards = [...summary.querySelectorAll<HTMLButtonElement>('.trada-dynamic-summary__metric')]
    expect(cards).toHaveLength(5)
    expect(within(summary).getByRole('button', { name: /未过期计划.*1.*条/ })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: /待出货订单.*0.*吨/ })).toBeInTheDocument()
    expect(within(summary).getByRole('button', { name: /本周待出货.*0.*吨/ })).toBeInTheDocument()
    for (const card of cards) {
      expect(card.querySelectorAll('.trada-dynamic-summary__value')).toHaveLength(1)
    }
  })

  it.each([
    { mode: 'unknown', known: false, shortage: null, extraUnknown: false, expected: '待确认' },
    { mode: 'covered', known: true, shortage: '0.000', extraUnknown: false, expected: '0吨' },
    { mode: 'partial', known: true, shortage: '4.000', extraUnknown: true, expected: '≥ 4吨' },
  ])('distinguishes $mode order coverage without treating missing results as zero', ({ mode, known, shortage, extraUnknown, expected }) => {
    const order = { ...data.actualPickups[0], outboundDate: todayLocalDate(), isExpired: false, coverageKnown: known, coverageShortageQtyTon: shortage, hasCoverageRisk: Number(shortage) > 0 }
    const rows = extraUnknown ? [order, { ...order, id: 'ORDER-UNKNOWN', coverageKnown: false, coverageShortageQtyTon: null, hasCoverageRisk: false }] : [order]
    render(<DemandOrderPage data={{ ...data, actualPickups: rows }} reload={async () => undefined} />)
    const card = screen.getByRole('button', { name: mode === 'unknown' ? /订单覆盖待确认/ : /两周已知缺口/ })
    expect(card.querySelector('.trada-dynamic-summary__value')).toHaveTextContent(mode === 'partial' ? '4吨' : expected)
    expect(card).toHaveClass('trada-dynamic-summary__metric')
  })

  it('hides the order section without outbound permission while retaining read-only plans', () => {
    render(
      <DemandOrderPage
        data={data}
        reload={async () => undefined}
        user={planOnlyUser}
        canReadPlans
        canEditPlans
        canReadOrders={false}
        canEditOrders={false}
      />,
    )

    expect(screen.getByRole('heading', { name: '已保存计划' })).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: /^(新增计划|编辑计划|管理分摊模板|新增订单|编辑订单|批量操作)$/ })).toHaveLength(0)
    expect(screen.queryByRole('heading', { name: '客户订单记录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '订单 Excel 兼容导入' })).not.toBeInTheDocument()
  })

  it('hides the plan section without demand permission', () => {
    render(
      <DemandOrderPage
        data={data}
        reload={async () => undefined}
        user={orderOnlyUser}
        canReadPlans={false}
        canEditPlans={false}
        canReadOrders
        canEditOrders
      />,
    )

    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '已保存计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理分摊模板' })).not.toBeInTheDocument()
  })

  it('keeps plan and order entry in one workspace', () => {
    render(<DemandOrderPage data={data} reload={async () => undefined} initialFocus="orders" />)
    expect(screen.getByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
  })

  it('scrolls to the order section from the focus query', () => {
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    window.history.replaceState(null, '', '/trada/stoka/?view=demands&focus=orders')

    try {
      render(<DemandOrderPage data={data} reload={async () => undefined} initialFocus="plans" />)
      expect(document.getElementById('customer-order-table-panel')).not.toBeNull()
      expect(scrollIntoView).toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })

  it('opens Feishu connection settings in a modal without navigating away', async () => {
    const user = userEvent.setup()
    const onOpenFeishuSettings = vi.fn()

    render(
      <DemandOrderPage
        data={data}
        reload={async () => undefined}
        onOpenFeishuSettings={onOpenFeishuSettings}
      />,
    )

    await user.click(await screen.findByRole('button', { name: '连接飞书多维表格' }))

    expect(screen.getByRole('dialog', { name: '飞书计划与订单设置' })).toBeInTheDocument()
    expect(onOpenFeishuSettings).not.toHaveBeenCalled()
  })

  it('shows all authorized customers and allows explicitly saving that selection as default', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={async () => undefined} />)
    await user.click(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '全部客户' }))

    expect(readDemandOrderCustomerId()).toBe('__all_customers__')
    expect(screen.getAllByText('塔斯汀').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('正新鸡排').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('button', { name: '设为默认客户' })).toBeEnabled()
  })

  it('opens multiple personal defaults together and orders the customer selector by saved priority', async () => {
    const interaction = userEvent.setup()
    const withThirdCustomer: AppData = {
      ...data,
      customers: [...data.customers, { id: 'CUST-003', customer_code: 'CUST-003', customer_name: '示例客户丙' }],
      customerPlans: [...data.customerPlans, { ...data.customerPlans[0], id: 'PLAN-THIRD', customerId: 'CUST-003' }],
      actualPickups: [...data.actualPickups, { ...data.actualPickups[0], id: 'ORDER-THIRD', customerId: 'CUST-003' }],
    }
    render(<DemandOrderPage data={withThirdCustomer} reload={async () => undefined} user={{
      id: 'PREF-USER', username: 'preferences', displayName: '示例', role: 'planner',
      defaultCustomerId: 'CUST-002', defaultCustomerIds: ['CUST-002', 'CUST-001'],
      responsibleCustomerIds: ['CUST-003'],
    }} />)
    expect(readDemandOrderCustomerId()).toBe('__default_customers__')
    expect(screen.getByRole('button', { name: '我的默认客户 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()
    expect(within(screen.getByRole('group', { name: '客户' })).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '全部客户', '我的默认客户 · 默认', '正新鸡排', '塔斯汀', '示例客户丙',
    ])
    expect(screen.getAllByRole('row').some((row) => row.textContent?.includes('示例客户丙'))).toBe(false)
    await interaction.click(screen.getByRole('button', { name: '全部客户' }))
    expect(screen.getAllByRole('row').some((row) => row.textContent?.includes('示例客户丙'))).toBe(true)
    await interaction.click(screen.getByRole('button', { name: '我的默认客户 · 默认' }))
    expect(screen.getAllByRole('row').some((row) => row.textContent?.includes('示例客户丙'))).toBe(false)
  })

  it('saves all customers, marks the saved default, and opens it on a fresh visit', async () => {
    const interaction = userEvent.setup()
    const preferences = { defaultCustomerId: null, defaultAllCustomers: true }
    vi.mocked(putJson).mockResolvedValueOnce(preferences)
    const onUserPreferencesChange = vi.fn()
    const account: User = { id: 'TEST-DEFAULT', username: 'test-default', displayName: '示例', role: 'planner', defaultCustomerId: 'CUST-001' }
    const view = render(<DemandOrderPage data={data} reload={async () => undefined} user={account} onUserPreferencesChange={onUserPreferencesChange} />)
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()
    await interaction.click(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '全部客户' }))
    await interaction.click(screen.getByRole('button', { name: '设为默认客户' }))
    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/user-preferences/default-customer', { customerId: null }))
    expect(onUserPreferencesChange).toHaveBeenCalledWith(preferences)
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '全部客户 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '客户上下文' }).parentElement).toHaveClass('plan-customer-preference--default')

    view.unmount()
    window.history.replaceState(null, '', '/trada/stoka/?view=demands')
    render(<DemandOrderPage data={data} reload={async () => undefined} user={{ ...account, ...preferences }} />)
    expect(readDemandOrderCustomerId()).toBe('__all_customers__')
    expect(screen.getByRole('button', { name: '全部客户 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()

    vi.mocked(putJson).mockResolvedValueOnce({ defaultCustomerId: 'CUST-002', defaultAllCustomers: false })
    await interaction.click(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '正新鸡排' }))
    expect(screen.getByRole('region', { name: '客户上下文' }).parentElement).not.toHaveClass('plan-customer-preference--default')
    await interaction.click(screen.getByRole('button', { name: '设为默认客户' }))
    expect(putJson).toHaveBeenLastCalledWith('/api/user-preferences/default-customer', { customerId: 'CUST-002' })
    expect(screen.getByRole('button', { name: '正新鸡排 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()
  })

  it('disables repeated saves while pending and preserves the old default on failure', async () => {
    const interaction = userEvent.setup()
    let rejectSave!: (error: Error) => void
    vi.mocked(putJson).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    const onUserPreferencesChange = vi.fn()
    render(<ToastProvider eventName={STOKA_TOAST_EVENT}><DemandOrderPage data={data} reload={async () => undefined} onUserPreferencesChange={onUserPreferencesChange} /></ToastProvider>)
    await interaction.click(screen.getByRole('button', { name: '全部客户' }))
    await interaction.click(screen.getByRole('button', { name: '设为默认客户' }))
    expect(screen.getByRole('button', { name: '正在保存' })).toBeDisabled()
    await act(async () => rejectSave(new Error('示例保存失败')))
    expect(screen.getByText('示例保存失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '设为默认客户' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '全部客户 · 默认' })).not.toBeInTheDocument()
    expect(onUserPreferencesChange).not.toHaveBeenCalled()
  })
})
