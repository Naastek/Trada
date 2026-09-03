// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { requestJson } from '../../api/client'
import { DemandOrderPage } from './DemandOrderPage'
import { DemandPage } from './DemandPage'
import { OutboundRegistrationPage } from './OutboundRegistrationPage'
import { readDemandOrderCustomerId } from '../../demandOrderQuery'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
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
  planSplitTemplates: [{
    id: 'TPL-001', customerId: 'CUST-001', templateName: '默认模板', seasonLabel: null, status: 'active',
    createdBy: null, createdAt: '2026-05-01T08:00:00.000Z', updatedAt: '2026-05-01T08:00:00.000Z', lines: [],
  }],
  customerPlans: [{
    id: 'PLAN-001', customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-05-01', planEndDate: '2026-05-31',
    totalQtyTon: '50.000', totalBoxQty: 5000, planningBufferPct: '120', totalBufferedQtyTon: '60.000',
    totalBufferExtraQtyTon: '10.000', source: 'manual', status: 'confirmed', createdBy: null,
    createdAt: '2026-05-01T08:00:00.000Z', updatedAt: '2026-05-01T08:00:00.000Z', splits: [],
  }, {
    id: 'PLAN-002', customerId: 'CUST-002', productId: 'SKU-001', planStartDate: '2026-06-01', planEndDate: '2026-06-30',
    totalQtyTon: '80.000', totalBoxQty: 8000, planningBufferPct: '120', totalBufferedQtyTon: '96.000',
    totalBufferExtraQtyTon: '16.000', source: 'manual', status: 'confirmed', createdBy: null,
    createdAt: '2026-05-02T08:00:00.000Z', updatedAt: '2026-05-02T08:00:00.000Z', splits: [],
  }],
  actualPickups: [{
    id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-05-05',
    qtyTon: '12.000', boxQty: 120, status: 'posted', isExpired: true, source: 'manual', createdBy: null,
    createdAt: '2026-05-05T08:00:00.000Z', cancelledBy: null, cancelledAt: null, remark: null,
  }, {
    id: 'ORDER-002', customerId: 'CUST-002', warehouseId: 'WH-001', productId: 'SKU-001', outboundDate: '2026-06-08',
    qtyTon: '8.000', boxQty: 80, status: 'posted', isExpired: true, source: 'manual', createdBy: null,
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
  afterEach(() => {
    vi.mocked(requestJson).mockClear()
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
    expect(screen.getByText('2026/05/01 至 2026/05/31')).toBeInTheDocument()
    expect(screen.getByText('2026/05/05')).toBeInTheDocument()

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
    expect(screen.getByText('2026/06/01 至 2026/06/30')).toBeInTheDocument()
    expect(screen.queryByText('2026/05/01 至 2026/05/31')).not.toBeInTheDocument()
    expect(screen.getByText('2026/06/08')).toBeInTheDocument()
    expect(screen.queryByText('2026/05/05')).not.toBeInTheDocument()
  })

  it('hides the order section without outbound permission and does not grant write actions', () => {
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
    expect(screen.getByRole('button', { name: '新增计划' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '客户订单记录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传订单数据（已退役）' })).not.toBeInTheDocument()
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
    expect(screen.getByRole('button', { name: '新增订单' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '已保存计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理分摊模板' })).not.toBeInTheDocument()
  })

  it('lets legacy plan and order pages share the same workspace title', () => {
    const { unmount } = render(<DemandPage data={data} reload={async () => undefined} />)
    expect(screen.getByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    unmount()
    render(<OutboundRegistrationPage data={data} reload={async () => undefined} />)
    expect(screen.getByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '订单录入' })).not.toBeInTheDocument()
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

  it('jumps from the plan/order workspace to Feishu connection settings through the URL', async () => {
    const user = userEvent.setup()
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const onOpenFeishuSettings = vi.fn()

    render(
      <DemandOrderPage
        data={data}
        reload={async () => undefined}
        onOpenFeishuSettings={onOpenFeishuSettings}
      />,
    )

    const buttons = await screen.findAllByRole('button', { name: '连接飞书多维表格' })
    expect(buttons.length).toBeGreaterThanOrEqual(1)
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: '连接飞书多维表格' }).length).toBeGreaterThanOrEqual(2)
    })
    await user.click(screen.getAllByRole('button', { name: '连接飞书多维表格' })[0])

    expect(onOpenFeishuSettings).toHaveBeenCalledTimes(1)
    expect(replaceState.mock.calls.some(([, , url]) => (
      String(url).includes('view=settings') && String(url).includes('section=feishu')
    ))).toBe(true)
  })
})
