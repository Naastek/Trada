// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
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
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('disables order import actions until a valid customer is available', async () => {
    const user = userEvent.setup()
    render(<OrderWorkspace data={emptyData} reload={async () => undefined} />)

    const downloadButton = screen.getByRole('button', { name: '下载订单模板' })
    const uploadButton = screen.getByRole('button', { name: '订单 Excel 兼容导入' })
    const createButton = screen.getByRole('button', { name: '新增订单' })

    expect(downloadButton).toBeDisabled()
    expect(uploadButton).toBeDisabled()
    expect(createButton).toBeDisabled()

    await user.click(downloadButton)
    await user.click(uploadButton)

    expect(vi.mocked(downloadXlsx)).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '上传客户订单数据' })).not.toBeInTheDocument()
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

  it('adds one-off customer orders from a modal instead of inserting an editable records-table row', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/customer-orders') && init?.method === 'POST') {
        return jsonResponse({ row: { ...pickupRow, id: 'PICKUP-NEW' } }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<OrderWorkspace data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '新增订单' }))

    const dialog = screen.getByRole('dialog', { name: '新增客户订单' })
    expect(screen.queryByText('新增')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('订单港口大仓')).toHaveTextContent('上海仓')
    expect(within(dialog).getByLabelText('订单 SKU')).toHaveTextContent('土维艺起酥油 / 10kg/箱')
    await user.type(within(dialog).getByLabelText('订单出货日期'), '2026-05-18')
    await user.type(within(dialog).getByLabelText('订单吨数'), '8')
    await user.type(within(dialog).getByLabelText('订单备注'), '临时加单')
    await user.click(screen.getByRole('button', { name: '保存订单' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-orders'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            customerId: 'CUST-001',
            warehouseId: 'WH-001',
            productId: 'SKU-001',
            outboundDate: '2026-05-18',
            qtyTon: '8.000',
            remark: '临时加单',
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
    expect(screen.getByText('120')).toBeInTheDocument()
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
          coverageShortageQtyTon: '30.000',
          hasCoverageRisk: true,
        },
        {
          ...pickupRow,
          id: 'PICKUP-OK',
          outboundDate: '2099-01-06',
          isExpired: false,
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

  it('uses the design-system order overview and page-level template actions', async () => {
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
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '下载订单模板' })).toBeInTheDocument()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '订单 Excel 兼容导入' })).toBeInTheDocument()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '新增订单' })).toHaveClass('primary-button')
    expect(screen.getByRole('group', { name: '计划与订单概览' })).toHaveClass('summary-strip--metrics')
    expect(screen.getByRole('button', { name: /当前客户订单/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /近两周覆盖不足/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /本周出货/ })).toBeInTheDocument()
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
    await user.click(within(headerActions as HTMLElement).getByRole('button', { name: '下载订单模板' }))
    expect(vi.mocked(downloadXlsx)).toHaveBeenCalledWith(
      '/api/customer-orders/template?customerId=CUST-002',
      'stoka-customer-order-template-CUST-002.xlsx',
    )
  })

  it('uploads customer order data with the active customer id', async () => {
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
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/customer-orders/import/preview?customerId=CUST-002')) {
        return jsonResponse({
          summary: { totalRows: 56, importRows: 45, overwriteRows: 0, skippedRows: 84, errorRows: 0 },
          errors: [],
        })
      }
      if (href.includes('/api/customer-orders/import/confirm?customerId=CUST-002')) {
        return jsonResponse({
          summary: { totalRows: 1, importRows: 1, overwriteRows: 0, skippedRows: 0, errorRows: 0 },
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const reload = vi.fn(async () => undefined)
    render(<OrderWorkspace data={twoCustomerData} reload={reload} />)

    const customerGroup = screen.getByRole('group', { name: '客户' })
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))
    await user.click(screen.getByRole('button', { name: '订单 Excel 兼容导入' }))
    await user.upload(screen.getByLabelText('已填写订单数据文件'), new File(['xlsx'], 'orders.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    expect(screen.queryByRole('button', { name: '预检订单数据' })).not.toBeInTheDocument()

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-orders/import/preview?customerId=CUST-002'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    expect(screen.getByText('有效填写行：')).toBeInTheDocument()
    expect(screen.getByText('同步订单：')).toBeInTheDocument()
    expect(screen.getByText('忽略预留行：')).toBeInTheDocument()
    expect(screen.getByText('没有到货日期和订单数量的模板预留行会被忽略，不参与同步和计算。')).toBeInTheDocument()
    expect(screen.getByText('同一客户、仓库、SKU 和出库日期的多行会合并为一条订单。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认同步' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认同步客户订单' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '同步订单' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-orders/import/confirm?customerId=CUST-002'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('bulk deletes selected customer orders from the records table', async () => {
    const user = userEvent.setup()
    const bulkData: AppData = {
      ...data,
      actualPickups: [pickupRow, secondPickupRow],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/customer-orders/bulk-delete') && init?.method === 'POST') {
        return jsonResponse({ deletedCount: 2, rows: [] })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<OrderWorkspace data={bulkData} reload={reload} />)

    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-001' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 PICKUP-002' }))
    await user.click(screen.getByRole('button', { name: '删除所选订单' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认批量删除' })
    expect(within(confirmDialog).getByText('确认删除 2 条客户订单？')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '删除所选订单' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-orders/bulk-delete'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ ids: ['PICKUP-001', 'PICKUP-002'] }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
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
