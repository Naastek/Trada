import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { ResultPage } from './ResultPage'
import { STOKA_DATA_CHANGED_EVENT } from '../../api/client'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResponse(message: string, status = 500, code?: string) {
  return new Response(JSON.stringify({ message, code }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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
      specification: '',
      box_weight_kg: '10.000',
      box_conversion_rate: '0.010',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '华南仓',
      port_name: '广州',
      region: '华南',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
}

const context = {
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  periodKey: '2026-06-01',
  from: '2026-06-01',
  to: '2026-06-07',
  rowKey: 'CUST-001::SKU-001::WH-001',
}

const worklistRow = {
  id: 'SHORT-1',
  demandId: 'PLAN-SPLIT-1',
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  customerName: '塔斯汀',
  warehouseName: '华南仓',
  productName: '土维艺起酥油',
  demandDate: '2026-06-05',
  requiredQtyTon: '100.000',
  allocatedQtyTon: '40.000',
  shortageQtyTon: '60.000',
  riskLevel: 'P1',
  reason: '当前库存不足',
  suggestedAction: '补充船期安排',
  owner: '计划部',
  status: 'open',
  rowKey: 'CUST-001::SKU-001',
}

describe('ResultPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('uses the ordered unified default customer group for the replenishment queue', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))

    render(<ResultPage
      data={data}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      }}
      onOpenTrend={vi.fn()}
      onOpenShipments={vi.fn()}
    />)

    await screen.findByRole('heading', { name: '补货队列' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-002%2CCUST-001'))).toBe(true)
  })

  it('embeds in the workbench and lifts its data sync status to the shared header', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const onSyncStatusChange = vi.fn()
    const { unmount } = render(
      <ResultPage
        data={data}
        embedded
        onSyncStatusChange={onSyncStatusChange}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '补货优先级' })
    expect(screen.queryByRole('heading', { name: '补货队列', level: 1 })).not.toBeInTheDocument()
    expect(onSyncStatusChange).toHaveBeenCalledWith(expect.anything())

    unmount()
    expect(onSyncStatusChange).toHaveBeenLastCalledWith(null)
  })

  it('applies the unified default customer group after async customers bootstrap', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const props = {
      user: {
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      },
      onOpenTrend: vi.fn(),
      onOpenShipments: vi.fn(),
    }
    const { rerender } = render(<ResultPage data={{ ...emptyData }} {...props} />)

    await screen.findByRole('heading', { name: '补货队列' })
    rerender(<ResultPage data={data} {...props} />)

    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => (
      String(input).includes('customerIds=CUST-002%2CCUST-001')
    ))).toBe(true))
  })

  it('applies an explicit URL customer group after async customers bootstrap', async () => {
    window.history.replaceState(null, '', '/?view=shortage_worklist&customerIds=CUST-001')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const props = {
      user: {
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      },
      onOpenTrend: vi.fn(),
      onOpenShipments: vi.fn(),
    }
    const { rerender } = render(<ResultPage data={{ ...emptyData }} {...props} />)

    await screen.findByRole('heading', { name: '补货队列' })
    rerender(<ResultPage data={data} {...props} />)

    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-001'))).toBe(true))
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-002%2CCUST-001'))).toBe(false)
  })

  it('does not restore a default group after the user clears it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const userEventInstance = userEvent.setup()
    const props = {
      user: {
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      },
      onOpenTrend: vi.fn(),
      onOpenShipments: vi.fn(),
    }
    const { rerender } = render(<ResultPage data={{ ...emptyData }} {...props} />)

    await screen.findByRole('heading', { name: '补货队列' })
    rerender(<ResultPage data={data} {...props} />)

    const defaultChip = await screen.findByRole('button', { name: '客户：正新鸡排、塔斯汀' })
    await userEventInstance.click(defaultChip)
    expect(screen.queryByRole('button', { name: '客户：正新鸡排、塔斯汀' })).not.toBeInTheDocument()

    rerender(<ResultPage data={{ ...data, customers: [...data.customers] }} {...props} />)
    await waitFor(() => expect(String(fetchMock.mock.calls.at(-1)?.[0])).not.toContain('customerIds=CUST-002%2CCUST-001'))
  })

  it('gives an explicit URL customer group precedence over the saved replenishment default', async () => {
    window.history.replaceState(null, '', '/?view=shortage_worklist&customerIds=CUST-001')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))

    render(<ResultPage
      data={data}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      }}
      onOpenTrend={vi.fn()}
      onOpenShipments={vi.fn()}
    />)

    await screen.findByRole('heading', { name: '补货队列' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-001'))).toBe(true)
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-002%2CCUST-001'))).toBe(false)
  })

  it('keeps default-all and legacy unconfigured queue defaults compatible', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const props = { data, onOpenTrend: vi.fn(), onOpenShipments: vi.fn() }

    const { unmount } = render(<ResultPage {...props} user={{
      id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
      defaultAllCustomers: true, defaultCustomerIds: ['CUST-002', 'CUST-001'],
    }} />)
    await screen.findByRole('heading', { name: '补货队列' })
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('customerIds=')
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('customerId=')

    unmount()
    render(<ResultPage {...props} user={{
      id: 'USER-LEGACY', username: 'legacy', displayName: '旧账号', role: 'planner',
      defaultCustomerIds: null, defaultManagedCustomerIds: ['CUST-002', 'CUST-001'],
    }} />)
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerId=CUST-002'))).toBe(true))
  })

  it('uses sync status instead of the page refresh button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(screen.queryByText(/全盘透视用于发现供货风险/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '补货优先级说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('按到仓截止跟进补货任务')
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
  })

  it('does not present empty-success metrics or stale rows when loading the queue fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => errorResponse('补货队列服务暂不可用'))

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('补货队列加载失败')
    expect(screen.getByRole('alert')).toHaveTextContent('当前无法读取补货队列')
    expect(screen.queryByRole('group', { name: '补货队列概览' })).not.toBeInTheDocument()
    expect(screen.queryByText('不断货')).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取失败')
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument()
  })

  it('explains stale calculation results without presenting them as a Feishu sync failure or recalculating', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => errorResponse(
      '计划计算口径已更新，历史计算结果已暂停展示，请重新计算。',
      409,
      'STOKA_CALCULATION_STALE',
    ))

    render(<ResultPage data={data} user={{ id: 'admin', username: 'admin', displayName: '管理员', role: 'admin' }} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('补货队列暂不可用')
    expect(alert).toHaveTextContent('当前计算结果已过期，未生成可用的补货队列')
    expect(within(alert).getByRole('link', { name: '查看计划与订单' })).toHaveAttribute('href', expect.stringContaining('view=demands'))
    expect(screen.queryByText('同步失败')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '补货队列概览' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/calculation/run') && init?.method === 'POST')).toBe(false)
  })

  it('does not offer plan navigation to a shipment-only user when the calculation is stale', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => errorResponse(
      '计划计算口径已更新，历史计算结果已暂停展示，请重新计算。', 409, 'STOKA_CALCULATION_STALE',
    ))
    render(<ResultPage data={data} user={{ id: 'shipment-user', username: 'shipment', displayName: '船期计划员', role: 'upstream_singapore' }} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('补货队列暂不可用')
    expect(screen.queryByRole('link', { name: '查看计划与订单' })).not.toBeInTheDocument()
  })

  it('keeps replenishment filters independent after applying an external context once', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const user = userEvent.setup()
    const props = {
      data,
      initialContext: context,
      onOpenTrend: vi.fn(),
      onOpenShipments: vi.fn(),
    }

    const { rerender } = render(<ResultPage {...props} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '补货队列概览' })).toHaveClass('trada-dynamic-summary')
    expect(screen.getByRole('button', { name: /缺口任务数/ })).toBeInTheDocument()
    expect(screen.queryByText('每一行=客户+SKU+目标仓+到仓截止的一条缺口；不是单纯仓库数量。')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '补货队列概览' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /客户：塔斯汀/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /客户：塔斯汀/ }))

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /客户：塔斯汀/ })).not.toBeInTheDocument()
    })

    rerender(<ResultPage {...props} initialContext={{ ...context }} />)
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(screen.queryByRole('button', { name: /客户：塔斯汀/ })).not.toBeInTheDocument()
  })

  it('shows a display-only suggested production date from the editable lead days', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const user = userEvent.setup()

    const { container } = render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    expect(within(priorityTable).getByRole('columnheader', { name: '建议生产时间' })).toBeInTheDocument()
    expect(within(priorityTable).getByRole('columnheader', { name: '负责人' })).toBeInTheDocument()
    expect(within(priorityTable).getByRole('columnheader', { name: '处理状态' })).toBeInTheDocument()
    expect(within(priorityTable).queryByRole('button', { name: '状态筛选' })).not.toBeInTheDocument()
    expect(within(priorityTable).getByText('2026/05/29 开始安排')).toBeInTheDocument()
    expect(within(priorityTable).getByText('60 吨')).toHaveClass('shortage-quantity shortage-quantity--danger')
    expect(within(priorityTable).getByText('60 吨').closest('tr')).toHaveClass('table-row--danger')

    const leadDaysInput = screen.getByLabelText('排产提前期试算（天）')
    expect(leadDaysInput).toHaveValue(7)
    expect(screen.getByText('仅用于本页倒推排产日期，不创建生产或船期安排')).toBeInTheDocument()

    await user.clear(leadDaysInput)
    await user.type(leadDaysInput, '35')

    expect(within(priorityTable).getByText('2026/05/01 开始安排')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('opens selected shortage details with the SKU timeline drilldown copy', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/coverage/drill')) {
        return jsonResponse({ allocations: [], alerts: [], replenishmentRequirements: [] })
      }
      return jsonResponse({ rows: [worklistRow] })
    })
    const user = userEvent.setup()

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    await user.click(within(priorityTable).getByRole('row', { name: /塔斯汀.*土维艺起酥油/ }))

    const detailPanel = await screen.findByRole('heading', { name: '安排建议：塔斯汀 / 土维艺起酥油' })
    const panel = detailPanel.closest('section') as HTMLElement
    expect(within(panel).getByRole('button', { name: 'SKU 时间线' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
  })

  it('keeps deadline sorting independent from shortage quantity', async () => {
    const firstRow = {
      ...worklistRow,
      id: 'SHORT-1',
      customerId: 'CUST-002',
      customerName: '正新鸡排',
      shortageQtyTon: '20.000',
    }
    const secondRow = {
      ...worklistRow,
      id: 'SHORT-2',
      customerId: 'CUST-001',
      customerName: '塔斯汀',
      shortageQtyTon: '60.000',
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [firstRow, secondRow] }))

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    const dataRows = within(priorityTable).getAllByRole('row').slice(1)

    expect(dataRows[0]).toHaveTextContent('正新鸡排')
    expect(dataRows[1]).toHaveTextContent('塔斯汀')
  })

  it('keeps personal shortage projections read-only even for planners', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow], readOnly: true, isPersonalView: true }))
    render(<ResultPage data={data} user={{ id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner' }} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '补货优先级' })
    expect(within(table).queryByRole('columnheader', { name: '处理' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: /^编辑 / })).not.toBeInTheDocument()
    expect(within(table).getByText('土维艺起酥油')).toBeInTheDocument()
  })

  it('lets admin and planner users edit shortage owner and status from the worklist', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: Event) => {
      toastMessages.push((event as CustomEvent<{ message: string }>).detail.message)
    }) as EventListener)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/shortage-worklist/SHORT-1' && init?.method === 'PATCH') {
        return jsonResponse({ row: { ...worklistRow, owner: '王计划', status: 'waiting' } })
      }

      return jsonResponse({ rows: [worklistRow] })
    })
    const user = userEvent.setup()

    render(
      <ResultPage
        data={data}
        user={{ id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner' }}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    expect(within(priorityTable).getByRole('columnheader', { name: '负责人' })).toBeInTheDocument()
    expect(within(priorityTable).getByRole('columnheader', { name: '处理状态' })).toBeInTheDocument()
    expect(within(priorityTable).getByText('计划部')).toBeInTheDocument()
    expect(within(priorityTable).getByText('待处理')).toBeInTheDocument()

    await user.click(within(priorityTable).getByRole('button', { name: '编辑 塔斯汀 土维艺起酥油' }))

    const dialog = await screen.findByRole('dialog', { name: '处理补货任务' })
    const statusGroup = within(dialog).getByRole('group', { name: '处理状态' })
    expect(within(statusGroup).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '待处理',
      '处理中',
      '等待中',
      '已解决',
      '已忽略',
    ])

    await user.clear(within(dialog).getByLabelText('负责人'))
    await user.type(within(dialog).getByLabelText('负责人'), '王计划')
    await user.click(within(statusGroup).getByRole('button', { name: '等待中' }))
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(requests.some(({ url, init }) => (
        url === '/api/shortage-worklist/SHORT-1' &&
        init?.method === 'PATCH' &&
        String(init.body) === JSON.stringify({ owner: '王计划', status: 'waiting' })
      ))).toBe(true)
    })
    await waitFor(() => expect(toastMessages).toContain('补货任务已更新'))
    expect(requests.filter(({ url }) => url.startsWith('/api/shortage-worklist?')).length).toBeGreaterThanOrEqual(2)
  })

  it('does not show the shortage edit action to read-only roles', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))

    render(
      <ResultPage
        data={data}
        user={{ id: 'USER-SHIPPER', username: 'shipper', displayName: '船期计划员', role: 'upstream_singapore' }}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    expect(within(priorityTable).getByText('计划部')).toBeInTheDocument()
    expect(within(priorityTable).getByText('待处理')).toBeInTheDocument()
    expect(within(priorityTable).queryByRole('button', { name: '编辑 塔斯汀 土维艺起酥油' })).not.toBeInTheDocument()
  })
  it('keeps the same queue table after a transient background failure and labels its quantities as stale', async () => {
    let fail = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => fail ? errorResponse('暂时无法读取') : jsonResponse({ rows: [worklistRow] }))
    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)
    const summary = await screen.findByRole('group', { name: '补货队列概览' })
    const table = screen.getAllByRole('table')[0]
    fail = true
    act(() => window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'feishu-sync' } })))
    expect(await screen.findByRole('alert')).toHaveTextContent('刷新失败，当前显示上次结果，数据待确认')
    expect(screen.getByRole('group', { name: '补货队列概览' })).toBe(summary)
    expect(table.isConnected).toBe(true)
  })

  it('aborts the previous row detail so its late failure cannot overwrite the next selection', async () => {
    const user = userEvent.setup()
    let finishOld!: (response: Response) => void
    let oldSignal: AbortSignal | null | undefined
    let detailCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('/coverage/drill')) {
        if (++detailCalls === 1) { oldSignal = init?.signal; return new Promise<Response>((resolve) => { finishOld = resolve }) }
        return jsonResponse({ allocations: [], shortages: [], demands: [], alerts: [], replenishmentRequirements: [] })
      }
      return jsonResponse({ rows: [worklistRow, { ...worklistRow, id: 'second', rowKey: 'second', customerName: '第二客户' }] })
    })
    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '补货优先级' })
    await user.click(within(table).getByText('塔斯汀'))
    await user.click(within(table).getByText('第二客户'))
    expect(oldSignal?.aborted).toBe(true)
    await waitFor(() => expect(detailCalls).toBe(2))
    await act(async () => { finishOld(errorResponse('旧请求失败')) })
    expect(screen.queryByText('旧请求失败')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /安排建议：第二客户/ })).toBeInTheDocument()
  })

})
