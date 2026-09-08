// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData, type User } from '../../types'
import { downloadXlsx, requestJson } from '../../api/client'
import type { PlanModel } from '../../planModel'
import { DemandOrderPage } from './DemandOrderPage'
import { bulkOrderProductOptions, demandOrderWorkspaceGrants } from '../../demandOrderWorkspace'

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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

const secondPickupRow: ActualPickupRow = {
  ...pickupRow,
  id: 'PICKUP-002',
  outboundDate: '2026-05-06',
  qtyTon: '8.000',
  boxQty: 80,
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

const salesAssistantWithoutHistory: User = {
  id: 'USER-SALES-NO-HISTORY',
  username: 'sales-no-history',
  displayName: '销售助理（不可看历史）',
  role: 'sales_assistant',
  modulePermissions: {
    effectivePermissionKeys: ['entry.outbound_registration.read', 'entry.outbound_registration.write'],
  },
}

async function settlePlanOrderComparison() {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('DemandOrderPage order workflow UI', () => {
  it('offers the selected customer products for a single-customer bulk SKU edit and disables mixed customers without a shared SKU', async () => {
    const user = userEvent.setup()
    const multiCustomerData: AppData = {
      ...data,
      customers: [
        ...data.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      products: [
        ...data.products,
        { ...data.products[0], id: 'SKU-002', product_code: 'SKU-002', product_name: '起酥油二号' },
        { ...data.products[0], id: 'SKU-003', product_code: 'SKU-003', product_name: '起酥油三号' },
      ],
      bindings: [
        ...data.bindings,
        { id: 'PCB-002', customer_id: 'CUST-001', product_id: 'SKU-002' },
        { id: 'PCB-003', customer_id: 'CUST-002', product_id: 'SKU-001' },
      ],
    }
    const secondCustomerOrder = { ...pickupRow, id: 'PICKUP-003', customerId: 'CUST-002' }

    expect(bulkOrderProductOptions(multiCustomerData, [pickupRow]).products.map((product) => product.id)).toEqual(['SKU-001', 'SKU-002'])
    expect(bulkOrderProductOptions(multiCustomerData, [pickupRow, secondCustomerOrder]).products.map((product) => product.id)).toEqual(['SKU-001'])

    const noCommonData: AppData = {
      ...multiCustomerData,
      bindings: multiCustomerData.bindings.filter((binding) => binding.id !== 'PCB-003').concat({ id: 'PCB-004', customer_id: 'CUST-002', product_id: 'SKU-003' }),
      actualPickups: [pickupRow, secondCustomerOrder],
    }
    expect(bulkOrderProductOptions(noCommonData, [pickupRow, secondCustomerOrder]).products).toEqual([])

    render(<OrderWorkspace data={noCommonData} reload={async () => undefined} />)
    await user.click(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '全部客户' }))
    const recordsPanel = screen.getByRole('heading', { name: '客户订单记录' }).closest('section') as HTMLElement
    await user.click(within(recordsPanel).getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-003' }))
    await user.click(screen.getByRole('button', { name: '修改所选订单' }))

    const dialog = await screen.findByRole('dialog', { name: '修改所选订单' })
    expect(within(dialog).getByRole('combobox', { name: '批量修改 SKU' })).toBeDisabled()
    expect(within(dialog).getByText('所选客户没有共同可用 SKU，不能批量修改 SKU。')).toBeInTheDocument()
  })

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

  it('edits customer orders inline from the records table', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/customer-orders/PICKUP-001') && init?.method === 'PATCH') {
        return jsonResponse({ row: pickupRow }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<OrderWorkspace data={data} reload={reload} />)

    expect(screen.queryByRole('heading', { name: '客户订单录入' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('订单吨数')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '编辑订单' }))
    expect(screen.getByLabelText('编辑港口大仓')).toHaveTextContent('上海仓')
    expect(screen.getByLabelText('编辑 SKU')).toHaveTextContent('土维艺起酥油 / 10kg/箱')
    await user.clear(screen.getByLabelText('编辑出货日期'))
    await user.type(screen.getByLabelText('编辑出货日期'), '2026-05-12')
    await user.clear(screen.getByLabelText('编辑订单吨数'))
    await user.type(screen.getByLabelText('编辑订单吨数'), '16')
    await user.type(screen.getByLabelText('编辑备注'), '临时调整')
    await user.click(screen.getByRole('button', { name: '保存订单' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-orders/PICKUP-001'),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            customerId: 'CUST-001',
            warehouseId: 'WH-001',
            productId: 'SKU-001',
            outboundDate: '2026-05-12',
            qtyTon: '16.000',
            remark: '临时调整',
          }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows saved customer order rows with expired orders muted', async () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} />)
    await settlePlanOrderComparison()

    expect(screen.getByText('2026/05/05')).toBeInTheDocument()
    expect(screen.getAllByText('上海仓').length).toBeGreaterThan(0)
    expect(screen.getAllByText('120').length).toBeGreaterThan(0)
    expect(screen.getByText('已过期')).toBeInTheDocument()
  })

  it('opens object-scoped operation history from a customer order row', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href === '/api/operation-logs?objectType=customer_order&objectId=PICKUP-001') {
        return jsonResponse({
          rows: [{
            id: 'LOG-ORDER-001',
            username: 'planner',
            display_name: '计划员',
            action_type: 'update_customer_order',
            object_type: 'customer_order',
            object_id: 'PICKUP-001',
            reason: '调整订单吨数',
            created_at: '2026-06-18T08:00:00.000Z',
          }],
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<OrderWorkspace data={data} reload={async () => undefined} user={keyAccountWithHistory} />)
    await settlePlanOrderComparison()
    await user.click(screen.getByRole('button', { name: '查看订单历史' }))

    const dialog = await screen.findByRole('dialog', { name: '客户订单操作历史' })
    expect(within(dialog).getByText('调整订单吨数')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs?objectType=customer_order&objectId=PICKUP-001',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('hides customer order history when a sales-assistant user lacks operation-log permission', async () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} user={salesAssistantWithoutHistory} />)
    await settlePlanOrderComparison()

    expect(screen.queryByRole('button', { name: '查看订单历史' })).not.toBeInTheDocument()
  })

  it('shows order coverage risk for valid orders and skips expired ones', async () => {
    const coverageData: AppData = {
      ...data,
      actualPickups: [
        {
          ...pickupRow,
          id: 'PICKUP-RISK',
          outboundDate: '2099-01-05',
          isExpired: false,
          coverageKnown: true,
          coverageShortageQtyTon: '30.000',
          hasCoverageRisk: true,
        },
        {
          ...pickupRow,
          id: 'PICKUP-OK',
          outboundDate: '2099-01-06',
          isExpired: false,
          coverageKnown: true,
          coverageShortageQtyTon: null,
          hasCoverageRisk: false,
        },
        pickupRow,
      ],
    }

    render(<OrderWorkspace data={coverageData} reload={async () => undefined} />)
    await settlePlanOrderComparison()

    const riskChip = screen.getAllByText(/缺 30 吨/).find((node) => node.classList.contains('order-coverage-chip'))
    expect(riskChip).toBeInTheDocument()
    expect(screen.getByText('覆盖正常')).toBeInTheDocument()
    expect(riskChip?.closest('tr')).toHaveClass('table-row--danger')
    // 过期订单不参与订单覆盖，显示占位
    const expiredRow = screen.getByText('2026/05/05').closest('tr') as HTMLElement
    expect(within(expiredRow).queryByText(/缺 /)).not.toBeInTheDocument()
  })

  it('keeps the design-system order overview and customer switching without retired actions', async () => {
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

    const headerActions = container.querySelector('.workspace-header .page-actions')
    expect(headerActions).not.toBeNull()
    expect(screen.getByRole('group', { name: '计划与订单概览' })).toHaveClass('trada-dynamic-summary')
    expect(screen.getByRole('button', { name: /^待出货订单/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /两周已知缺口/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /本周待出货/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /已选/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '操作客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载订单模板' })).not.toBeInTheDocument()

    const customerContextBar = container.querySelector('.customer-context-bar')
    expect(customerContextBar).not.toBeNull()
    expect(within(customerContextBar as HTMLElement).queryByText('当前客户')).not.toBeInTheDocument()
    expect(customerContextBar?.querySelector('.customer-context-bar__title')).not.toBeInTheDocument()
    expect(within(customerContextBar as HTMLElement).getByText('订单记录')).toBeInTheDocument()
    const customerGroup = within(customerContextBar as HTMLElement).getByRole('group', { name: '客户' })
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()

    expect(screen.queryByRole('heading', { name: '客户订单录入' })).not.toBeInTheDocument()
    const recordsPanel = screen.getByRole('heading', { name: '客户订单记录' }).closest('section')
    expect(recordsPanel).not.toBeNull()
    expect(within(recordsPanel as HTMLElement).queryByRole('button', { name: '下载订单模板' })).not.toBeInTheDocument()
    expect(within(recordsPanel as HTMLElement).queryByRole('button', { name: '订单 Excel 兼容导入' })).not.toBeInTheDocument()
  })

  it('only exposes order selection after explicit bulk mode and never exposes local delete actions', async () => {
    const user = userEvent.setup()
    const bulkData: AppData = {
      ...data,
      actualPickups: [pickupRow, secondPickupRow],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      void url
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<OrderWorkspace data={bulkData} reload={reload} />)

    expect(screen.queryByRole('checkbox', { name: '选择订单 PICKUP-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除订单' })).not.toBeInTheDocument()

    const recordsPanel = screen.getByRole('heading', { name: '客户订单记录' }).closest('section') as HTMLElement
    await user.click(within(recordsPanel).getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' }))
    expect(screen.getByRole('button', { name: '修改所选订单' })).toBeInTheDocument()
    await user.click(within(recordsPanel).getByRole('button', { name: '退出批量操作' }))
    expect(screen.queryByRole('checkbox', { name: '选择订单 PICKUP-001' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/customer-orders/bulk-delete'))).toBe(false)
  })

  it('keeps present order selections across a refreshed array and closes a bulk edit if its source order disappears', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<OrderWorkspace data={data} reload={async () => undefined} />)
    const recordsPanel = screen.getByRole('heading', { name: '客户订单记录' }).closest('section') as HTMLElement
    await user.click(within(recordsPanel).getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' }))

    rerender(<OrderWorkspace data={{ ...data, actualPickups: data.actualPickups.map((order) => ({ ...order })) }} reload={async () => undefined} />)
    expect(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('button', { name: '修改所选订单' }))
    expect(screen.getByRole('dialog', { name: '修改所选订单' })).toBeInTheDocument()
    rerender(<OrderWorkspace data={{ ...data, actualPickups: [] }} reload={async () => undefined} />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改所选订单' })).not.toBeInTheDocument())
  })

  it('bulk edits selected customer orders with one shared patch', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/api/customer-orders/bulk-update') && init?.method === 'POST') {
        return jsonResponse({ updatedCount: 1 })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<OrderWorkspace data={data} reload={reload} />)

    const recordsPanel = screen.getByRole('heading', { name: '客户订单记录' }).closest('section') as HTMLElement
    await user.click(within(recordsPanel).getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' }))
    await user.click(screen.getByRole('button', { name: '修改所选订单' }))
    const dialog = await screen.findByRole('dialog', { name: '修改所选订单' })
    expect(within(dialog).getByText('港口大仓')).toBeInTheDocument()
    expect(within(dialog).getByText('SKU')).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: '修改备注' })).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('批量修改订单吨数'), '15')
    await user.click(within(dialog).getByRole('button', { name: '修改所选订单' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/customer-orders/bulk-update'),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['PICKUP-001'], patch: { qtyTon: '15.000' } }) }),
    ))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps the order records read-only without bulk controls', () => {
    render(<OrderWorkspace data={data} reload={async () => undefined} canEdit={false} />)

    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '选择订单 PICKUP-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '修改所选订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增订单' })).not.toBeInTheDocument()
  })
})
