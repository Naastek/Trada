// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { downloadXlsx, requestJson } from '../../api/client'
import { DemandOrderPage } from './DemandOrderPage'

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
    plannedQtyTon: '50.000',
    orderQtyTon: '12.000',
    varianceQtyTon: '-38.000',
    fillRatePct: 24,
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
          plannedQtyTon: '50.000',
          orderQtyTon: '12.000',
          varianceQtyTon: '-38.000',
          fillRatePct: 24,
          uncoveredPlannedQtyTon: '38.000',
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

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
  ],
  products: [
    {
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '土维艺起酥油',
      product_family: '起酥油',
      specification: '10kg/箱',
      box_weight_kg: '10',
      box_conversion_rate: '100',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  bindings: [
    { id: 'PCB-001', customer_id: 'CUST-001', product_id: 'SKU-001' },
    { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
  ],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '上海仓',
      port_name: '上海',
      region: '华东',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
    {
      id: 'WH-002',
      warehouse_code: 'WH-002',
      warehouse_name: '广州仓',
      port_name: '广州',
      region: '华南',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
  planSplitTemplates: [
    {
      id: 'TPL-001',
      customerId: 'CUST-001',
      templateName: '默认模板',
      seasonLabel: null,
      status: 'active',
      createdBy: null,
      createdAt: '2026-05-01T08:00:00.000Z',
      updatedAt: '2026-05-01T08:00:00.000Z',
      lines: [
        { id: 'TPL-LINE-001', templateId: 'TPL-001', customerId: 'CUST-001', warehouseId: 'WH-001', splitRatioPct: '60.00' },
        { id: 'TPL-LINE-002', templateId: 'TPL-001', customerId: 'CUST-001', warehouseId: 'WH-002', splitRatioPct: '40.00' },
      ],
    },
  ],
  customerPlans: [
    {
      id: 'PLAN-001',
      customerId: 'CUST-001',
      productId: 'SKU-001',
      planStartDate: '2026-05-01',
      planEndDate: '2026-05-31',
      totalQtyTon: '50.000',
      totalBoxQty: 5000,
      amplificationPct: '120.00',
      planningBufferPct: '120',
      totalBufferedQtyTon: '60.000',
      totalBufferExtraQtyTon: '10.000',
      source: 'manual',
      status: 'confirmed',
      createdBy: null,
      createdAt: '2026-05-01T08:00:00.000Z',
      updatedAt: '2026-05-01T08:00:00.000Z',
      splits: [
        {
          id: 'SPLIT-001',
          planId: 'PLAN-001',
          customerId: 'CUST-001',
          productId: 'SKU-001',
          mappedWarehouseId: 'WH-001',
          warehouseId: 'WH-001',
          splitQtyTon: '30.000',
          splitBoxQty: 3000,
          remainingQtyTon: '18.000',
          bufferedQtyTon: '36.000',
          bufferedBoxQty: 3600,
          bufferExtraQtyTon: '6.000',
        },
        {
          id: 'SPLIT-002',
          planId: 'PLAN-001',
          customerId: 'CUST-001',
          productId: 'SKU-001',
          mappedWarehouseId: 'WH-002',
          warehouseId: 'WH-002',
          splitQtyTon: '20.000',
          splitBoxQty: 2000,
          remainingQtyTon: '12.000',
          bufferedQtyTon: '24.000',
          bufferedBoxQty: 2400,
          bufferExtraQtyTon: '4.000',
        },
      ],
    },
    {
      id: 'PLAN-002',
      customerId: 'CUST-002',
      productId: 'SKU-001',
      planStartDate: '2026-06-01',
      planEndDate: '2026-06-30',
      totalQtyTon: '80.000',
      totalBoxQty: 8000,
      planningBufferPct: '120',
      totalBufferedQtyTon: '96.000',
      totalBufferExtraQtyTon: '16.000',
      source: 'manual',
      status: 'confirmed',
      createdBy: null,
      createdAt: '2026-05-02T08:00:00.000Z',
      updatedAt: '2026-05-02T08:00:00.000Z',
      splits: [],
    },
  ],
}

const salesAssistantWithHistory: User = {
  id: 'USER-SALES-HISTORY',
  username: 'sales-history',
  displayName: '销售助理（可看历史）',
  role: 'sales_assistant',
  modulePermissions: {
    effectivePermissionKeys: ['entry.demands.read', 'entry.demands.write', 'system.operation_logs.read'],
  },
}

const keyAccountWithoutHistory: User = {
  id: 'USER-KA-NO-HISTORY',
  username: 'ka-no-history',
  displayName: 'KA（不可看历史）',
  role: 'key_account',
  modulePermissions: {
    effectivePermissionKeys: ['entry.demands.read', 'entry.demands.write'],
  },
}

async function settlePlanOrderComparison() {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('DemandOrderPage plan workflow UI', () => {
  afterEach(() => {
    vi.mocked(downloadXlsx).mockClear()
    vi.mocked(requestJson).mockClear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('shows plan-order comparison for the active customer and current plan model', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} planModel="daily_linear" />)

    await user.click(screen.getByRole('button', { name: '计划 vs 订单' }))
    expect(await screen.findByRole('heading', { name: '计划 vs 订单' })).toBeInTheDocument()
    expect(screen.getByText('计划 50 吨')).toBeInTheDocument()
    expect(screen.getByText('订单 12 吨')).toBeInTheDocument()
    expect(screen.getByText('叫货率 24%')).toBeInTheDocument()
    expect(screen.getByText('差异 -38 吨')).toBeInTheDocument()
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

  it('defaults the new customer plan period to the full current month', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-15T12:00:00+08:00'))

    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} />)
    await settlePlanOrderComparison()
    fireEvent.click(screen.getByRole('button', { name: '新增计划' }))

    expect(screen.getByLabelText('计划开始')).toHaveValue('2026-02-01')
    expect(screen.getByLabelText('计划结束')).toHaveValue('2026-02-28')
    expect(screen.getByLabelText('计划总量吨')).toHaveAttribute('min', '0.001')
    expect(screen.getByLabelText('计划总量吨')).toHaveAttribute('step', '0.001')
    expect(screen.getByLabelText('计划总包装数')).toHaveAttribute('max', '2147483647')
    expect(screen.queryByLabelText('预留库存百分比 %')).not.toBeInTheDocument()
  })

  it('gives the new plan preferred SKU selector enough width for the selected SKU label', async () => {
    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} />)
    await userEvent.click(screen.getByRole('button', { name: '新增计划' }))

    const skuTrigger = screen.getByRole('combobox', { name: '选择需求首选 SKU' })

    expect(skuTrigger).toHaveTextContent('土维艺起酥油 / SKU-001 / 10kg/箱')
    expect(skuTrigger.closest('.field')).toHaveClass('field--wide')
  })

  it('uses the personal default customer before default filter customers', async () => {
    const { container } = render(
      <DemandOrderPage
        data={data}
        reload={vi.fn(async () => undefined)}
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

  it('uses the design-system plan-entry layout and filters saved plans to the active customer', async () => {
    const user = userEvent.setup()
    const { container } = render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    expect(container.querySelector('.plan-entry-layout')).not.toBeInTheDocument()
    const headerActions = container.querySelector('.workspace-header .page-actions')
    expect(headerActions).not.toBeNull()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '管理分摊模板' })).toBeInTheDocument()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '新增计划' })).toHaveClass('primary-button')
    expect(screen.queryByRole('heading', { name: '操作客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '实际提货' })).not.toBeInTheDocument()

    const customerContextBar = container.querySelector('.customer-context-bar')
    expect(customerContextBar).not.toBeNull()
    expect(within(customerContextBar as HTMLElement).queryByText('当前客户')).not.toBeInTheDocument()
    expect(customerContextBar?.querySelector('.customer-context-bar__title')).not.toBeInTheDocument()
    expect(within(customerContextBar as HTMLElement).getByText('分摊模板')).toBeInTheDocument()
    expect(within(customerContextBar as HTMLElement).getByText('1 个')).toBeInTheDocument()
    const customerGroup = within(customerContextBar as HTMLElement).getByRole('group', { name: '客户' })
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()

    const savedPlansHeading = screen.getByRole('heading', { name: '已保存计划' })
    const comparisonToggle = screen.getByRole('button', { name: '计划 vs 订单' })
    expect(comparisonToggle.compareDocumentPosition(savedPlansHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '新增计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '大仓拆分' })).not.toBeInTheDocument()

    await user.click(within(headerActions as HTMLElement).getByRole('button', { name: '新增计划' }))
    const createDialog = screen.getByRole('dialog', { name: '新增计划' })
    expect(within(createDialog).getByText('大仓拆分')).toBeInTheDocument()
    expect(within(createDialog).queryByRole('button', { name: '下载分摊模板' })).not.toBeInTheDocument()
    expect(within(createDialog).queryByRole('button', { name: '上传分摊模板' })).not.toBeInTheDocument()
    expect(within(createDialog).queryByRole('button', { name: '平均分摊' })).not.toBeInTheDocument()
    expect(within(createDialog).queryByRole('button', { name: '模板分摊' })).not.toBeInTheDocument()
    await user.click(within(createDialog).getByRole('button', { name: '关闭弹窗' }))

    await user.click(within(headerActions as HTMLElement).getByRole('button', { name: '管理分摊模板' }))
    expect(screen.getByRole('dialog', { name: '分摊模板管理' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '下载模板' }))
    expect(vi.mocked(downloadXlsx)).toHaveBeenCalledWith(
      '/api/customer-plan-split-templates/template?customerId=CUST-001',
      'stoka-customer-plan-split-template-CUST-001.xlsx',
    )
    await user.click(screen.getAllByRole('button', { name: '关闭' })[0])

    expect(screen.getByText('5月份')).toBeInTheDocument()
    expect(screen.queryByText(/计划记录 PLAN-001/)).not.toBeInTheDocument()
    expect(screen.queryByText('6月份')).not.toBeInTheDocument()
    expect(screen.getByText('上海仓')).toBeInTheDocument()
    expect(screen.getByText('广州仓')).toBeInTheDocument()
    expect(screen.getByText('原始计划 30 吨')).toBeInTheDocument()
    expect(screen.getByText('剩余计划 18 吨')).toBeInTheDocument()
    expect(screen.getByText('放大新增 +3.6 吨')).toBeInTheDocument()
    expect(screen.getByText('调整后剩余 21.6 吨')).toBeInTheDocument()
    expect(screen.getByText(/包装规格 10kg\/箱/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查看明细' })).not.toBeInTheDocument()

    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))

    expect(screen.getByText('6月份')).toBeInTheDocument()
    expect(screen.queryByText('5月份')).not.toBeInTheDocument()
  })

  it('opens object-scoped operation history from a customer plan row', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href === '/api/operation-logs?objectType=customer_plan&objectId=PLAN-001') {
        return new Response(JSON.stringify({
          rows: [{
            id: 'LOG-PLAN-001',
            username: 'planner',
            display_name: '计划员',
            action_type: 'update_customer_plan',
            object_type: 'customer_plan',
            object_id: 'PLAN-001',
            reason: '调整大仓拆分',
            created_at: '2026-06-18T08:00:00.000Z',
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} user={salesAssistantWithHistory} />)
    await settlePlanOrderComparison()
    await user.click(screen.getByRole('button', { name: '查看计划历史' }))

    const dialog = await screen.findByRole('dialog', { name: '客户计划操作历史' })
    expect(within(dialog).getByText('调整大仓拆分')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs?objectType=customer_plan&objectId=PLAN-001',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('hides customer plan history when a key-account user lacks operation-log permission', async () => {
    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} user={keyAccountWithoutHistory} />)
    await settlePlanOrderComparison()

    expect(screen.queryByRole('button', { name: '查看计划历史' })).not.toBeInTheDocument()
  })

  it('shows forecast warnings inline after saving instead of blocking the page with a modal', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === '/api/customer-plans' && init?.method === 'POST') {
        return new Response(JSON.stringify({
          row: { id: 'PLAN-NEW' },
          forecastWarnings: [
            {
              shortageDate: '2026-07-08',
              warehouseId: 'WH-001',
              warehouseName: '上海仓',
              productId: 'SKU-001',
              productName: '土维艺起酥油',
              shortageQtyTon: '12.500',
              suggestedAction: '安排生产并确认船期',
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const { container } = render(<DemandOrderPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '新增计划' }))
    await user.type(screen.getByLabelText('计划总量吨'), '10')
    await user.type(screen.getByLabelText('上海仓拆分吨数'), '6')
    await user.type(screen.getByLabelText('广州仓拆分吨数'), '4')
    await user.click(screen.getByRole('button', { name: '保存客户计划' }))

    const warningPanel = await screen.findByRole('heading', { name: '远期库存预警' })
    expect(warningPanel.closest('section')).not.toHaveAttribute('role', 'dialog')
    expect(screen.queryByRole('dialog', { name: '远期库存预警' })).not.toBeInTheDocument()
    expect(container.querySelector('.inline-banner--warning')).not.toBeNull()
    expect(screen.getByText('保存后发现 1 条远期缺口，请按建议补齐生产或船期安排。')).toBeInTheDocument()
    expect(screen.getByText('安排生产并确认船期')).toBeInTheDocument()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('uploads split template data with the active customer id', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')) {
        return new Response(JSON.stringify({
          summary: { totalRows: 2, templateRows: 2, templateCount: 1, overwriteTemplates: 0, errorRows: 0 },
          errors: [],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (href.includes('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')) {
        return new Response(JSON.stringify({
          summary: { totalRows: 2, templateRows: 2, templateCount: 1, overwriteTemplates: 0, errorRows: 0 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const reload = vi.fn(async () => undefined)
    render(<DemandOrderPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '管理分摊模板' }))
    const dialog = screen.getByRole('dialog', { name: '分摊模板管理' })
    const fileInput = within(dialog).getByLabelText('分摊模板文件')
    expect(fileInput).toHaveClass('sr-only')
    expect(within(dialog).getByText('选择、拖拽或粘贴文件')).toBeInTheDocument()
    await user.upload(fileInput, new File(['xlsx'], 'split.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    expect(within(dialog).getByText('split.xlsx')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '预检上传' })).not.toBeInTheDocument()

    expect(await within(dialog).findByText('总行数：')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认同步' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认同步分摊模板' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '同步模板' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('applies the selected split template without a separate template split button', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增计划' }))
    await user.type(screen.getByLabelText('计划总量吨'), '10')
    expect(screen.queryByRole('combobox', { name: '分摊模板' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('combobox', { name: '选择分摊模板' }))
    await user.click(await screen.findByRole('option', { name: '默认模板' }))
    const splitPanel = screen.getByText('大仓拆分').closest('section') as HTMLElement

    await waitFor(() => {
      expect(within(splitPanel).getByLabelText('上海仓拆分吨数')).toHaveValue(6)
      expect(within(splitPanel).getByLabelText('上海仓拆分整包装数')).toHaveValue(600)
      expect(within(splitPanel).getByLabelText('广州仓拆分吨数')).toHaveValue(4)
      expect(within(splitPanel).getByLabelText('广州仓拆分整包装数')).toHaveValue(400)
    })
    expect(screen.queryByRole('button', { name: '模板分摊' })).not.toBeInTheDocument()
  })

  it('shows directed substitute SKUs even when they are not customer supply products', async () => {
    const substituteData: AppData = {
      ...data,
      products: [
        ...data.products,
        {
          id: 'SKU-002',
          product_code: 'SKU-002',
          product_name: '紫维艺起酥油',
          product_family: '起酥油',
          specification: '10kg/箱',
          box_weight_kg: '10',
          box_conversion_rate: '100',
          shelf_life_days: null,
          min_production_qty: null,
          status: 'active',
        },
      ],
      bindings: data.bindings.map((binding) =>
        binding.id === 'PCB-001'
          ? { ...binding, substitute_product_ids: ['SKU-002'] }
          : binding,
      ),
    }

    render(<DemandOrderPage data={substituteData} reload={vi.fn(async () => undefined)} />)
    await userEvent.click(screen.getByRole('button', { name: '新增计划' }))

    expect(screen.getByText(/备选产品 紫维艺起酥油/)).toBeInTheDocument()
  })

  it('does not rewrite the plan total while typing with a selected split template', async () => {
    const user = userEvent.setup()
    const fractionalBoxData = {
      ...data,
      products: data.products.map((product) => ({
        ...product,
        box_weight_kg: '16',
        box_conversion_rate: '62.5',
      })),
    }
    render(<DemandOrderPage data={fractionalBoxData} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增计划' }))
    await user.click(screen.getByRole('combobox', { name: '选择分摊模板' }))
    await user.click(await screen.findByRole('option', { name: '默认模板' }))
    await user.type(screen.getByLabelText('计划总量吨'), '10')
    const splitPanel = screen.getByText('大仓拆分').closest('section') as HTMLElement

    expect(screen.getByLabelText('计划总量吨')).toHaveValue(10)
    await waitFor(() => {
      expect(within(splitPanel).getByLabelText('上海仓拆分吨数')).toHaveValue(6)
      expect(within(splitPanel).getByLabelText('广州仓拆分吨数')).toHaveValue(4)
    })
  })

  it('rounds fractional boxes to whole warehouse boxes and lets tonnage follow the boxes', async () => {
    const user = userEvent.setup()
    render(<DemandOrderPage data={data} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增计划' }))
    await user.type(screen.getByLabelText('计划总量吨'), '0.175')
    await user.click(screen.getByRole('combobox', { name: '选择分摊模板' }))
    await user.click(await screen.findByRole('option', { name: '默认模板' }))
    const splitPanel = screen.getByText('大仓拆分').closest('section') as HTMLElement

    await waitFor(() => {
      expect(screen.getByLabelText('计划总量吨')).toHaveValue(0.18)
      expect(within(splitPanel).getByLabelText('上海仓拆分吨数')).toHaveValue(0.11)
      expect(within(splitPanel).getByLabelText('广州仓拆分吨数')).toHaveValue(0.07)
    })
  })

  it('keeps the plan dialog usable and explains how to repair a legacy invalid split template', async () => {
    const user = userEvent.setup()
    const toastMessages: string[] = []
    const onToast = ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener
    window.addEventListener('stoka:toast', onToast)
    const legacyTemplateData: AppData = {
      ...data,
      planSplitTemplates: data.planSplitTemplates.map((template) => ({
        ...template,
        lines: template.lines.map((line, index) => ({
          ...line,
          splitRatioPct: index === 0 ? '50.00' : '49.99',
        })),
      })),
    }
    try {
      render(<DemandOrderPage data={legacyTemplateData} reload={vi.fn(async () => undefined)} />)

      await user.click(screen.getByRole('button', { name: '新增计划' }))
      await user.type(screen.getByLabelText('计划总量吨'), '300')
      await user.click(screen.getByRole('combobox', { name: '选择分摊模板' }))
      await user.click(await screen.findByRole('option', { name: '默认模板' }))

      await waitFor(() => expect(toastMessages).toContain('分摊模板比例合计必须等于 100%，请重新导入模板'))
      expect(screen.getByRole('dialog', { name: '新增计划' })).toBeInTheDocument()
      expect(screen.getByLabelText('计划总量吨')).toHaveValue(300)
      expect(screen.getByLabelText('上海仓拆分整包装数')).toHaveValue(null)
      expect(screen.getByLabelText('广州仓拆分整包装数')).toHaveValue(null)
    } finally {
      window.removeEventListener('stoka:toast', onToast)
    }
  })

  it('moves expired plans into a collapsed history section and shows lifecycle metrics when expanded', async () => {
    const user = userEvent.setup()
    const lifecycleData: AppData = {
      ...data,
      customerPlans: [
        {
          ...data.customerPlans[0],
          lifecycleStatus: 'in_progress',
          orderHorizon: '2026-05-10',
          orderedQtyTon: '12.000',
          orderFillRatePct: 80,
        },
        {
          ...data.customerPlans[0],
          id: 'PLAN-EXPIRED',
          planStartDate: '2026-04-01',
          planEndDate: '2026-04-30',
          lifecycleStatus: 'expired',
          orderHorizon: null,
          orderedQtyTon: '0.000',
          orderFillRatePct: 0,
        },
      ],
    }

    render(<DemandOrderPage data={lifecycleData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByText('进行中')).toBeInTheDocument()
    expect(screen.getByText(/接管至 2026\/05\/10/)).toBeInTheDocument()
    expect(screen.getByText(/叫货率 80%/)).toBeInTheDocument()
    expect(screen.queryByText('已过期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/显示已过期计划/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /历史计划/ }))
    expect(screen.getByText('已过期')).toBeInTheDocument()
  })

  it('lets users edit and save an already saved customer plan from the table', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === '/api/customer-plans/PLAN-001' && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ row: { id: 'PLAN-001' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    render(<DemandOrderPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '编辑计划' }))
    expect(screen.getByRole('dialog', { name: '编辑计划' })).toBeInTheDocument()
    await user.clear(screen.getByLabelText('编辑计划开始'))
    await user.type(screen.getByLabelText('编辑计划开始'), '2026-05-03')
    await user.clear(screen.getByLabelText('编辑计划结束'))
    await user.type(screen.getByLabelText('编辑计划结束'), '2026-06-02')
    await user.clear(screen.getByLabelText('编辑计划总量吨'))
    await user.type(screen.getByLabelText('编辑计划总量吨'), '60')
    await user.clear(screen.getByLabelText('编辑上海仓拆分吨数'))
    await user.type(screen.getByLabelText('编辑上海仓拆分吨数'), '36')
    await user.clear(screen.getByLabelText('编辑广州仓拆分吨数'))
    await user.type(screen.getByLabelText('编辑广州仓拆分吨数'), '24')
    await user.click(screen.getByRole('button', { name: '保存计划' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/customer-plans/PLAN-001',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            customerId: 'CUST-001',
            productId: 'SKU-001',
            planStartDate: '2026-05-03',
            planEndDate: '2026-06-02',
            totalQtyTon: '60.000',
            totalBoxQty: 6000,
            splits: [
              { warehouseId: 'WH-001', splitQtyTon: '36.000', splitBoxQty: 3600 },
              { warehouseId: 'WH-002', splitQtyTon: '24.000', splitBoxQty: 2400 },
            ],
          }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '保存计划' })).not.toBeInTheDocument()
    })
  })

  it('deletes split templates from the management dialog', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/customer-plan-split-templates/TPL-001') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ row: { id: 'TPL-001', deleted: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    render(<DemandOrderPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '管理分摊模板' }))
    const templateRow = screen.getByRole('row', { name: /默认模板/ })
    await user.click(within(templateRow).getByRole('button', { name: '删除' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认删除分摊模板' })
    expect(within(confirmDialog).getByText('确认删除分摊模板 默认模板？')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '删除模板' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/customer-plan-split-templates/TPL-001'),
        expect.objectContaining({ method: 'DELETE' }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('only exposes plan selection after explicit bulk mode and never exposes local delete actions', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/customer-plans/bulk-update') && init?.method === 'POST') return new Response(JSON.stringify({ forecastWarnings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    render(<DemandOrderPage data={data} reload={reload} />)

    expect(screen.queryByRole('checkbox', { name: '选择计划 PLAN-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除计划' })).not.toBeInTheDocument()

    const savedPlansPanel = screen.getByRole('heading', { name: '已保存计划' }).closest('section') as HTMLElement
    await user.click(within(savedPlansPanel).getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择计划 PLAN-001' }))
    await user.click(screen.getByRole('button', { name: '修改所选计划' }))
    const editDialog = await screen.findByRole('dialog', { name: '修改所选计划' })
    await user.clear(within(editDialog).getByLabelText('计划开始'))
    await user.type(within(editDialog).getByLabelText('计划开始'), '2026-05-03')
    await user.click(within(editDialog).getByRole('button', { name: '修改所选计划' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/customer-plans/bulk-update',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['PLAN-001'], patch: { planStartDate: '2026-05-03' } }) }),
    ))

    await user.click(within(savedPlansPanel).getByRole('button', { name: '退出批量操作' }))
    expect(screen.queryByRole('checkbox', { name: '选择计划 PLAN-001' })).not.toBeInTheDocument()
  })

  it('keeps present plan selections across a refreshed array and closes a bulk edit if its source plan disappears', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<DemandOrderPage data={data} reload={async () => undefined} />)
    const savedPlansPanel = screen.getByRole('heading', { name: '已保存计划' }).closest('section') as HTMLElement
    await user.click(within(savedPlansPanel).getByRole('button', { name: '批量操作' }))
    const selection = screen.getByRole('checkbox', { name: '选择计划 PLAN-001' })
    await user.click(selection)

    rerender(<DemandOrderPage data={{ ...data, customerPlans: data.customerPlans.map((plan) => ({ ...plan })) }} reload={async () => undefined} />)
    expect(screen.getByRole('checkbox', { name: '选择计划 PLAN-001' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('button', { name: '修改所选计划' }))
    expect(screen.getByRole('dialog', { name: '修改所选计划' })).toBeInTheDocument()
    rerender(<DemandOrderPage data={{ ...data, customerPlans: [] }} reload={async () => undefined} />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改所选计划' })).not.toBeInTheDocument())
  })

  it('keeps plans readable but hides write and bulk controls without write permission', () => {
    render(<DemandOrderPage data={data} reload={async () => undefined} canEditPlans={false} />)

    expect(screen.getByRole('heading', { name: '已保存计划' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理分摊模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '选择计划 PLAN-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '修改所选计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选计划' })).not.toBeInTheDocument()
  })
})
