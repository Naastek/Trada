// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData, type User } from '../../types'
import { downloadXlsx, requestJson } from '../../api/client'
import type { PlanModel } from '../../planModel'
import { DemandOrderPage } from './DemandOrderPage'
import { demandOrderWorkspaceGrants } from '../../demandOrderWorkspace'

function OrderWorkspace({
  data,
  reload,
  user,
  planModel,
  canEdit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  planModel?: PlanModel
  canEdit?: boolean
}) {
  return (
    <DemandOrderPage
      data={data}
      reload={reload}
      user={user}
      planModel={planModel}
      initialFocus="orders"
      {...demandOrderWorkspaceGrants(user, { canEditOrders: canEdit })}
    />
  )
}

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    downloadXlsx: vi.fn(async () => undefined),
    requestJson: vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/plan-order-comparison')) return planOrderComparisonResponse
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

const planOrderComparisonResponse = {
  customerId: 'CUST-001',
  from: '2026-05-01',
  to: '2026-05-31',
  grain: 'week',
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  summary: {
    plannedQtyTon: '20.000',
    orderQtyTon: '12.000',
    varianceQtyTon: '-8.000',
    fillRatePct: 60,
    rowCount: 1,
  },
  periods: [{ key: '2026-05-04', label: 'W19 05-04~05-10', start: '2026-05-04', end: '2026-05-10' }],
  rows: [
    {
      productId: 'SKU-001',
      productName: '土维艺起酥油',
      warehouseId: 'WH-001',
      warehouseName: '上海仓',
      cells: {
        '2026-05-04': {
          plannedQtyTon: '20.000',
          orderQtyTon: '12.000',
          varianceQtyTon: '-8.000',
          fillRatePct: 60,
          uncoveredPlannedQtyTon: '8.000',
          status: 'under_ordered',
          orderCount: 1,
          planCount: 1,
          orders: [
            {
              id: 'ORDER-001',
              customerId: 'CUST-001',
              customerName: '塔斯汀',
              outboundDate: '2026-05-05',
              qtyTon: '12.000',
            },
          ],
        },
      },
    },
  ],
}

const pickupRow: ActualPickupRow = {
  id: 'PICKUP-001',
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  outboundDate: '2026-05-05',
  qtyTon: '12.000',
  boxQty: 120,
  status: 'posted',
  isExpired: true,
  source: 'manual',
  createdBy: 'USER-PLANNER',
  createdAt: new Date().toISOString(),
  cancelledBy: null,
  cancelledAt: null,
  remark: null,
}

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  bindings: [{ id: 'PCB-001', customer_id: 'CUST-001', product_id: 'SKU-001' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' }],
  actualPickups: [pickupRow],
}

const keyAccountWithHistory: User = {
  id: 'USER-KA-HISTORY',
  username: 'ka-history',
  displayName: 'KA（可看历史）',
  role: 'key_account',
  modulePermissions: {
    effectivePermissionKeys: ['entry.outbound_registration.read', 'entry.outbound_registration.write', 'system.operation_logs.read'],
  },
}

async function settlePlanOrderComparison() {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('DemandOrderPage order workflow UI', () => {
  it('has no manual-new-order or retired spreadsheet entry even for order writers', async () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} />)
    await settlePlanOrderComparison()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载订单模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '订单 Excel 兼容导入' })).not.toBeInTheDocument()
    expect(screen.queryByText(/多行会合并为一条/)).not.toBeInTheDocument()
  })
  afterEach(() => {
    vi.mocked(downloadXlsx).mockClear()
    vi.mocked(requestJson).mockClear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('uses the personal default customer before default filter customers', async () => {
    const twoCustomerData = {
      ...data,
      customers: [
        ...data.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      bindings: [
        ...data.bindings,
        { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
      ],
    }
    const { container } = render(
      <OrderWorkspace
        data={twoCustomerData}
        reload={async () => undefined}
        user={{
          id: 'USER-PLANNER',
          username: 'planner',
          displayName: '计划员',
          role: 'planner',
          defaultCustomerId: 'CUST-002',
          defaultManagedCustomerIds: ['CUST-001'],
        }}
      />,
    )
    await settlePlanOrderComparison()

    const customerContextBar = container.querySelector('.customer-context-bar')
    expect(customerContextBar).not.toBeNull()
    const customerGroup = within(customerContextBar as HTMLElement).getByRole('group', { name: '客户' })
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('shows plan-order comparison beside customer orders with the selected plan model', async () => {
    const user = userEvent.setup()
    render(<OrderWorkspace data={data} reload={async () => undefined} planModel="daily_linear" />)

    await user.click(screen.getByRole('button', { name: '计划 vs 订单' }))
    expect(await screen.findByRole('heading', { name: '计划 vs 订单' })).toBeInTheDocument()
    expect(screen.getByText('计划 20 吨')).toBeInTheDocument()
    expect(screen.getByText('订单 12 吨')).toBeInTheDocument()
    expect(screen.getByText('叫货率 60%')).toBeInTheDocument()
    expect(screen.getByText('差异 -8 吨')).toBeInTheDocument()
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith(
      expect.stringContaining('/api/plan-order-comparison?'),
    )
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith(
      expect.stringContaining('customerId=CUST-001'),
    )
    expect(vi.mocked(requestJson)).toHaveBeenCalledWith(
      expect.stringContaining('planModel=daily_linear'),
    )
  })

  it('renders the current Feishu order records as a read-only table', async () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} />)
    await settlePlanOrderComparison()

    expect(screen.getByText('2026/05/05')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('上海仓')
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('土维艺起酥油')
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('12')
    expect(screen.queryByText('已过期')).not.toBeInTheDocument()
  })

  it('does not expose local order history even to a user who can read operation logs', async () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} user={keyAccountWithHistory} />)
    await settlePlanOrderComparison()

    expect(screen.queryByRole('button', { name: '查看订单历史' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '客户订单操作历史' })).not.toBeInTheDocument()
  })

  it('switches the customer scope while retaining the read-only orders workspace', async () => {
    const user = userEvent.setup()
    const twoCustomerData: AppData = {
      ...data,
      customers: [
        ...data.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      bindings: [
        ...data.bindings,
        { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
      ],
    }
    const { container } = render(<OrderWorkspace data={twoCustomerData} reload={async () => undefined} />)

    const customerContextBar = container.querySelector('.customer-context-bar')
    expect(customerContextBar).not.toBeNull()
    expect(within(customerContextBar as HTMLElement).getByText('订单记录')).toBeInTheDocument()
    const customerGroup = within(customerContextBar as HTMLElement).getByRole('group', { name: '客户' })
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('当前筛选下没有飞书订单。')
  })

  it('keeps order records read-only for both writers and readers', () => {
    const { rerender } = render(<OrderWorkspace data={data} reload={async () => undefined} />)

    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '选择订单 PICKUP-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '批量操作' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '修改所选订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()

    rerender(<OrderWorkspace data={data} reload={async () => undefined} canEdit={false} />)
    expect(screen.queryByRole('button', { name: '批量操作' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑订单' })).not.toBeInTheDocument()
  })
})
