import { STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FullMatrixPage } from './FullMatrixPage'
import { createFullMatrixFixtures, jsonResponse, redesignStyles } from '../../../tests/fixtures/fullMatrixTestFixtures'

type MatrixFixtures = ReturnType<typeof createFullMatrixFixtures>
let data: MatrixFixtures['data']
let matrixResponse: MatrixFixtures['matrixResponse']
let detailResponse: MatrixFixtures['detailResponse']

beforeEach(() => {
  const fixtures = createFullMatrixFixtures()
  data = fixtures.data
  matrixResponse = fixtures.matrixResponse
  detailResponse = fixtures.detailResponse
})

describe('FullMatrixPage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('maps backend matrix states into four visible card colors', async () => {
    const statusRows = [
      { key: 'covered', productName: '绿档 SKU', status: 'covered', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'none', productName: '空档 SKU', status: 'none', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'warning', productName: '黄档 SKU', status: 'warning', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'risk', productName: '橙档 SKU', status: 'risk', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'critical', productName: '红档 SKU', status: 'critical', label: '高风险', className: 'full-matrix-cell--critical' },
      { key: 'missing', productName: '黑档 SKU', status: 'missing', label: '断供', className: 'full-matrix-cell--missing' },
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      summary: {
        ...matrixResponse.summary,
        comboCount: statusRows.length,
        totalRowCount: statusRows.length,
      },
      rows: statusRows.map(({ key, productName, status }) => ({
        ...matrixResponse.rows[0],
        rowKey: `${key}::WH-001`,
        productId: key,
        productName,
        cells: {
          '2026-06-01': {
            ...matrixResponse.rows[0].cells['2026-06-01'],
            status,
            projectedDemandQtyTon: status === 'none' ? '0.000' : '300.000',
            projectedBalanceQtyTon: status === 'missing' ? '-100.000' : '100.000',
            shortageQtyTon: status === 'missing' ? '100.000' : '0.000',
          },
        },
      })),
      totalRowCount: statusRows.length,
    }))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    for (const row of statusRows) {
      const card = within(table).getByRole('button', { name: new RegExp(`${row.productName}.*${row.label}`) })
      expect(card).toHaveClass(row.className)
      expect(card.className).not.toMatch(/full-matrix-cell--covered|full-matrix-cell--warning|full-matrix-cell--none/)
    }
  })

  it('opens a matrix cell with source order plan inventory and inbound details', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/inspection/full-matrix-detail')) return jsonResponse(detailResponse)
      return jsonResponse(matrixResponse)
    })

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith('/api/inspection/full-matrix-detail?'))).toBe(true)
    })

    const drawer = await screen.findByRole('dialog', { name: /单元格明细/ })
    expect(within(drawer).getByText('单元格明细 · W23 · 26/06/01-26/06/07')).toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '起酥油' })).toBeInTheDocument()
    expect(within(drawer).getByText('南沙仓')).toBeInTheDocument()
    expect(within(drawer).getByText('本期增减来源')).toBeInTheDocument()
    expect(within(drawer).getByText('期初')).toBeInTheDocument()
    expect(within(drawer).getByText('期末')).toBeInTheDocument()
    expect(within(drawer).getByText('可撑')).toBeInTheDocument()
    // Exercise the cascade, not just the presence of the warning declaration.
    const summaryStyle = document.createElement('style')
    summaryStyle.textContent = [...redesignStyles.matchAll(/[^{}]*\.full-matrix-drawer-summary[^{}]*\{[^{}]*\}/g)]
      .map(([rule]) => rule)
      .join('\n')
      .replaceAll('var(--color-heading)', '#1c2a25')
      .replaceAll('var(--color-warning)', '#b06f1c')
      .replaceAll('var(--color-text-secondary)', '#565f59')
      .replaceAll('color-mix(in srgb, var(--color-danger) 65%, #1c2a25)', '#753829')
    document.head.appendChild(summaryStyle)
    try {
      const summary = drawer.querySelector('.full-matrix-drawer-summary')!
      const opening = within(summary as HTMLElement).getByText('期初').nextElementSibling!
      const ending = within(summary as HTMLElement).getByText('期末').nextElementSibling!
      const runway = within(summary as HTMLElement).getByText('可撑').nextElementSibling!
      expect(getComputedStyle(opening).color).toBe('rgb(86, 95, 89)')
      expect(parseFloat(getComputedStyle(ending).fontSize)).toBeGreaterThan(parseFloat(getComputedStyle(opening).fontSize))
      expect(getComputedStyle(ending).color).toBe('rgb(117, 56, 41)')
      expect(getComputedStyle(runway).color).toBe('rgb(176, 111, 28)')
    } finally {
      summaryStyle.remove()
    }
    expect(within(drawer).getByText('− 80')).toBeInTheDocument()
    expect(within(drawer).getByText('− 220')).toBeInTheDocument()
    expect(within(drawer).getByText('本周期无到货 · 可安排船期补充')).toBeInTheDocument()
    expect(within(drawer).queryByRole('heading', { name: '库存明细' })).not.toBeInTheDocument()

    expect(within(drawer).getByRole('heading', { name: '订单' })).toBeInTheDocument()
    const orderList = within(drawer).getByRole('list', { name: '订单明细列表' })
    expect(within(orderList).getByText('塔斯汀')).toBeInTheDocument()
    expect(within(orderList).getByText('订单日期')).toBeInTheDocument()
    expect(within(orderList).getByText('订单量')).toBeInTheDocument()
    expect(within(orderList).getByText('到港')).toBeInTheDocument()
    expect(within(orderList).getByText('入仓')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/02')).toBeInTheDocument()
    expect(within(orderList).getByText('50 吨')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/03')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/05')).toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '计划' })).toBeInTheDocument()
    expect(screen.getByText('PLAN-FULL-MATRIX-DETAIL')).toBeInTheDocument()
    expect(screen.getByText('2026/06/03 至 2026/06/07')).toBeInTheDocument()
expect(screen.getByText('200 吨')).toBeInTheDocument()
    expect(screen.getByText('库存有效日期 2026/06/01 · 来源 manual')).toBeInTheDocument()
    expect(within(drawer).queryByText('冻结')).not.toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '入仓' })).toBeInTheDocument()
    expect(screen.getByText('SHIP-DETAIL-001')).toBeInTheDocument()
    expect(screen.getByText('已订舱')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /查看缺口明细/ })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /看 SKU 时间线/ })).toBeInTheDocument()
  })

  it('hides unavailable replenishment and timeline destinations in summary drawers', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: /风险组合/ }))
    const drawer = await screen.findByRole('dialog', { name: /风险组合/ })
    expect(within(drawer).queryByRole('button', { name: '查看缺口明细' })).not.toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: '看 SKU 时间线' })).not.toBeInTheDocument()
  })

  it('opens summary cards in a drawer before drilling into the matrix', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: /风险组合/ }))

    const drawer = await screen.findByRole('dialog', { name: /风险组合/ })
    expect(within(drawer).queryByText('塔斯汀')).not.toBeInTheDocument()
    expect(within(drawer).getByText('起酥油')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /查看缺口明细/ })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /看 SKU 时间线/ })).toBeInTheDocument()
  })

  it('uses explicit choice menus for product and warehouse filters without customer filtering', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const user = userEvent.setup()

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })

    expect(screen.queryByRole('combobox', { name: '搜索客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索大仓' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '客户选项' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: '选择产品' }))
    await user.click(screen.getByRole('button', { name: '启用产品多选' }))
    await user.click(screen.getByRole('checkbox', { name: '选择产品 起酥油' }))
    expect(screen.getByRole('combobox', { name: '选择产品' })).toHaveTextContent('起酥油')

    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('option', { name: '南沙仓' }))
    expect(screen.getByRole('combobox', { name: '选择大仓' })).toHaveTextContent('南沙仓')

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('productIds=SKU-001'))).toBe(true)
    })
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('warehouseIds=WH-001'))).toBe(true)
    })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds='))).toBe(false)
  })

  it('uses the ordered unified default customer group for the full matrix and its detail', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      jsonResponse(String(input).includes('full-matrix-detail') ? detailResponse : matrixResponse))
    const multiCustomerData = {
      ...data,
      customers: [...data.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }

    render(<FullMatrixPage
      data={multiCustomerData}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      }}
      onOpenShortage={vi.fn()}
      onOpenTrend={vi.fn()}
    />)

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-002%2CCUST-001'))).toBe(true)
    await user.click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => (
      String(input).includes('full-matrix-detail') && String(input).includes('customerIds=CUST-002%2CCUST-001')
    ))).toBe(true))
  })

  it('gives an explicit URL customer group precedence over saved full-matrix defaults', async () => {
    window.history.replaceState(null, '', '/?view=full_matrix&customerIds=CUST-001')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(<FullMatrixPage
      data={data}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-001'],
      }}
      onOpenShortage={vi.fn()}
      onOpenTrend={vi.fn()}
    />)

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-001'))).toBe(true)
  })

  it('keeps default-all and legacy unconfigured full-matrix behavior unfiltered', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const props = { data, onOpenShortage: vi.fn(), onOpenTrend: vi.fn() }
    const { unmount } = render(<FullMatrixPage {...props} user={{
      id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
      defaultAllCustomers: true, defaultCustomerIds: ['CUST-001'],
    }} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('customerIds=')

    unmount()
    render(<FullMatrixPage {...props} user={{
      id: 'USER-LEGACY', username: 'legacy', displayName: '旧账号', role: 'planner',
      defaultCustomerIds: null, defaultManagedCustomerIds: ['CUST-001'],
    }} />)
    await waitFor(() => {
      const lastMatrixRequest = [...fetchMock.mock.calls].reverse().find(([input]) => String(input).includes('/api/inspection/full-matrix?'))
      expect(String(lastMatrixRequest?.[0])).not.toContain('customerIds=')
    })
  })

  it('places warehouse and product filters in the table header with single-select menus by default', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    const { container } = render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })

    const filterGrid = container.querySelector('.full-matrix-filter-grid')
    expect(filterGrid).toBeInTheDocument()
    expect(container.querySelector('.full-matrix-filter-row--primary')).not.toBeInTheDocument()
    expect(container.querySelector('.full-matrix-filter-row--dimensions')).not.toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByLabelText('开始')).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByLabelText('结束')).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByRole('group', { name: '颗粒度' })).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByRole('switch', { name: '只看风险' })).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).queryByRole('combobox', { name: '选择产品' })).not.toBeInTheDocument()
    const header = container.querySelector('thead .full-matrix-dimension-filters') as HTMLElement
    expect(within(header).getByRole('combobox', { name: '选择产品' })).toBeInTheDocument()
    expect(within(header).getByRole('combobox', { name: '选择大仓' })).toBeInTheDocument()

    await user.click(within(header).getByRole('combobox', { name: '选择产品' }))

    const menu = screen.getByRole('group', { name: '产品选项' })
    expect(within(menu).getByRole('button', { name: '全部产品' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(menu).getByRole('button', { name: '启用产品多选' })).toHaveTextContent('多选')
    expect(within(menu).queryByRole('checkbox', { name: '选择产品 起酥油' })).not.toBeInTheDocument()
  })

  it('keeps compact signed chips scoped to the matrix without inherited inbound overrides', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ })
    expect(card.querySelectorAll('.formula-value.full-matrix-cell__flow--out')).toHaveLength(2)
    expect(card.querySelectorAll('.formula-value.full-matrix-cell__flow--in')).toHaveLength(0)
    expect(card.querySelector('.full-matrix-cell__num--in')).toBeNull()
    const compactStyles = readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    expect(compactStyles).toContain('.full-matrix-page .formula-value.full-matrix-cell__flow {')
    expect(compactStyles).toContain('table-layout: fixed;')
    expect(compactStyles).toContain('var(--matrix-flow-ink)')
    expect(compactStyles).toContain('.full-matrix-page .full-matrix-table .full-matrix-cell__row--in > .formula-value')
  })

  it('keeps header filters available when the selected scope has no rows', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ ...matrixResponse, rows: [] }))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByText('暂无可透视组合')
    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('option', { name: '南沙仓' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('warehouseIds=WH-001'))).toBe(true))
    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('button', { name: '全部大仓' }))
    await waitFor(() => expect(String(fetchMock.mock.calls.at(-1)?.[0])).not.toContain('warehouseIds='))
  })

  it('applies the local risk-only switch to the matrix query', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })

    await user.click(screen.getByRole('switch', { name: '只看风险' }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('riskOnly=true'))).toBe(true)
    })
  })
  it('keeps summary content, table DOM and scroll position during a deferred data-change refresh', async () => {
    let finish!: (response: Response) => void
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(matrixResponse))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    render(<FullMatrixPage data={data} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const summary = screen.getByRole('group', { name: '全盘透视摘要' })
    const text = summary.textContent
    const scroller = table.closest('.full-matrix-scroll')!
    scroller.scrollLeft = 125
    act(() => window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'feishu-sync' } })))
    expect(screen.getByRole('table', { name: '全盘透视矩阵' })).toBe(table)
    expect(summary.textContent).toBe(text)
    expect(scroller.scrollLeft).toBe(125)
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveClass('data-sync-status--loading')
    await act(async () => { finish(jsonResponse(matrixResponse)) })
    expect(screen.getByRole('table', { name: '全盘透视矩阵' })).toBe(table)
    expect(summary.textContent).toBe(text)
    expect(scroller.scrollLeft).toBe(125)
  })

})
