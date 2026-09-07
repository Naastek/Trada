import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CoverageBoardPage } from './CoverageBoardPage'

const redesignStyles = readFileSync(resolve(__dirname, '../../styles/trada-redesign.css'), 'utf8')

function cssRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return redesignStyles.match(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))?.[0] ?? ''
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((nextResolve) => {
    resolve = nextResolve
  })
  return { promise, resolve }
}

const overviewResponse = {
  calculationRunId: 'RUN-OLD',
  planModel: 'iso_week_linear',
  periods: [{ key: 'this_week', label: '本周', start: '2026-06-01', end: '2026-06-07' }],
  rows: [{
    rowKey: 'WH-1::SKU-001',
    labelPrimary: '广州黄埔仓',
    labelSecondary: '土维艺起酥油',
    warehouseId: 'WH-1',
    productId: 'SKU-001',
    cells: {
      this_week: {
        periodKey: 'this_week',
        periodLabel: '本周',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-07',
        lens: 'warehouse_product',
        rowKey: 'WH-1::SKU-001',
        warehouseId: 'WH-1',
        productId: 'SKU-001',
        requiredQtyTon: '100.000',
        allocatedQtyTon: '80.000',
        shortageQtyTon: '20.000',
        coveragePercent: '80.0',
        openAlertCount: 1,
        totalAlertCount: 1,
        status: 'risk',
      },
    },
  }],
}

describe('CoverageBoardPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it.each(['overview', 'shortage'])('does not report zero risk when the %s request fails', async (failed) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes(failed === 'overview' ? '/api/coverage/overview' : '/api/shortage-worklist')) {
        return new Response(JSON.stringify({ message: '计算结果暂不可用' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
      }
      return jsonResponse(url.includes('/api/coverage/overview') ? overviewResponse : { rows: [] })
    })
    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)
    expect(await screen.findByText('计算结果暂不可用')).toBeInTheDocument()
    if (failed === 'overview') {
      expect(screen.queryByRole('region', { name: '供货状态摘要' })).not.toBeInTheDocument()
    } else {
      expect(screen.getByRole('heading', { name: '本周补货明细暂不可用' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '需求，100 吨，查看明细' })).toBeInTheDocument()
    }
    expect(screen.queryByText('当前没有待补缺口')).not.toBeInTheDocument()
  })

  it('keeps authorized overview data without requesting an unauthorized replenishment queue', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (
      jsonResponse(String(input).includes('/api/coverage/overview') ? overviewResponse : { rows: [] })
    ))
    render(<CoverageBoardPage canReadShortage={false} onOpenShortage={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '需求，100 吨，查看明细' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '仓库库存与需求' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '补货优先级' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/shortage-worklist'))).toBe(false)
  })

  it('keeps the current period summary visible while a plan model switch loads new data', async () => {
    const nextOverview = deferredResponse()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url.includes('/api/coverage/overview') && url.includes('planModel=daily_linear')) {
        return nextOverview.promise
      }

      if (url.includes('/api/coverage/overview')) {
        return jsonResponse(overviewResponse)
      }

      if (url.includes('/api/shortage-worklist')) {
        return jsonResponse({ rows: [] })
      }

      return jsonResponse({})
    })

    const { rerender } = render(
      <CoverageBoardPage planModel="iso_week_linear" onOpenShortage={vi.fn()} />,
    )

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '供货矩阵' })).not.toBeInTheDocument()

    rerender(<CoverageBoardPage planModel="daily_linear" onOpenShortage={vi.fn()} />)

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('planModel=daily_linear'), expect.any(Object))
    })
    expect(screen.getByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.queryByText('总览加载中')).not.toBeInTheDocument()
  })

  it('summarizes a healthy supply period as one readable status block', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url.includes('/api/coverage/overview')) {
        return jsonResponse({
          calculationRunId: 'RUN-HEALTHY',
          periods: [{ key: 'this_week', label: '本周 (W23)', start: '2026-06-08', end: '2026-06-14' }],
          rows: [{
            rowKey: 'WH-1::SKU-001',
            labelPrimary: '广州黄埔仓',
            labelSecondary: '土维艺起酥油',
            warehouseId: 'WH-1',
            productId: 'SKU-001',
            cells: {
              this_week: {
                periodKey: 'this_week',
                periodLabel: '本周',
                periodStart: '2026-06-08',
                periodEnd: '2026-06-14',
                lens: 'warehouse_product',
                rowKey: 'WH-1::SKU-001',
                warehouseId: 'WH-1',
                productId: 'SKU-001',
                requiredQtyTon: '3.000',
                allocatedQtyTon: '3.000',
                shortageQtyTon: '0.000',
                coveragePercent: '100.0',
                openAlertCount: 0,
                totalAlertCount: 0,
                status: 'covered',
              },
            },
          }],
        })
      }

      if (url.includes('/api/shortage-worklist')) {
        return jsonResponse({ rows: [] })
      }

      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周无供货风险' })).toBeInTheDocument()
    expect(screen.getByText('3 吨需求已覆盖，当前没有待补缺口或未处理预警。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /缺口组合，0，查看明细/ })).not.toBeInTheDocument()

    const statusBlock = screen.getByRole('heading', { name: '本周无供货风险' }).closest('.supply-status')
    expect(statusBlock).toHaveClass('supply-status--ok')
    expect(cssRule('.supply-status--ok')).toContain('border-color: color-mix(in srgb, var(--color-ok) 22%, var(--color-border-panel));')
  })

  it('keeps missing current transit data pending instead of deriving zero coverage or a shortage conclusion', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) {
        return jsonResponse({
          ...overviewResponse,
          transitSnapshotAvailable: false,
          rows: [{
            ...overviewResponse.rows[0],
            cells: {
              this_week: {
                ...overviewResponse.rows[0].cells.this_week,
                allocatedQtyTon: null,
                shortageQtyTon: null,
                coveragePercent: null,
                status: 'unknown',
                forecastKnown: false,
              },
            },
          }],
        })
      }
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周预测供货待确认' })).toBeInTheDocument()
    expect(screen.getByText('缺少当前在途快照，覆盖率、缺口和预警待确认；已知需求仍保留供查阅。')).toBeInTheDocument()
    const statusBlock = screen.getByRole('heading', { name: '本周预测供货待确认' }).closest('.supply-status')
    expect(statusBlock).not.toHaveClass('supply-status--ok')
    expect(statusBlock).not.toHaveClass('supply-status--risk')
    expect(screen.getAllByText('待确认').length).toBeGreaterThanOrEqual(3)
    expect(screen.getByText('预测缺口待确认，暂不将历史缺口列为当前待补。')).toBeInTheDocument()
    expect(screen.queryByText(/需求已覆盖/)).not.toBeInTheDocument()
    expect(screen.queryByText('当前没有待补缺口')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '需求，100 吨，查看明细' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '周期摘要' })).not.toBeInTheDocument()
  })

  it('uses sync status instead of the page refresh button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')
  })

  it('renders as an embedded overview lens without its own page heading', async () => {
    const onSyncStatusChange = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(
      <CoverageBoardPage
        embedded
        onOpenShortage={vi.fn()}
        onSyncStatusChange={onSyncStatusChange}
      />,
    )

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '总览', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/总览：结论\/摘要/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '数据同步状态' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(onSyncStatusChange).toHaveBeenCalledWith(expect.any(Object))
    })
  })

  it('renders four clickable KPI cards that open the period detail drawer', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url.includes('/api/coverage/period-detail')) {
        return jsonResponse({
          lens: 'warehouse_product',
          period: { key: 'this_week', label: '本周', start: '2026-06-01', end: '2026-06-07' },
          demands: [{
            demand_date: '2026-06-01',
            customer_name: '塔斯汀',
            product_name: '土维艺起酥油',
            warehouse_name: '广州黄埔仓',
            quantity_ton: '100.000',
          }],
          allocations: [],
          shortages: [{
            demand_date: '2026-06-01',
            customer_name: '塔斯汀',
            product_name: '土维艺起酥油',
            warehouse_name: '广州黄埔仓',
            shortage_qty_ton: '20.000',
            reason: '当前库存不足',
          }],
          replenishmentRequirements: [],
          alerts: [],
        })
      }

      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    const kpiGroup = screen.getByLabelText('总览 KPI 下钻')
    expect(kpiGroup).toHaveTextContent('需求')
    expect(kpiGroup).toHaveTextContent('覆盖率')
    expect(kpiGroup).toHaveTextContent('缺口')
    expect(kpiGroup).toHaveTextContent('预警')
    expect(kpiGroup.querySelectorAll('.stat-card')).toHaveLength(4)

    await user.click(screen.getByRole('button', { name: '需求，100 吨，查看明细' }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/coverage/period-detail'))).toBe(true)
    })
    const drawer = await screen.findByRole('dialog', { name: '需求明细' })
    expect(drawer).toHaveTextContent('塔斯汀')
    expect(drawer).toHaveTextContent('土维艺起酥油')
  })

  it('shows shortage dates without worklist assignment or action columns', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url.includes('/api/coverage/overview')) {
        return jsonResponse(overviewResponse)
      }

      if (url.includes('/api/shortage-worklist')) {
        return jsonResponse({
          rows: [{
            id: 'SHORT-1',
            demandId: 'PLAN-SPLIT-1',
            customerId: 'CUST-001',
            warehouseId: 'WH-1',
            productId: 'SKU-001',
            customerName: '塔斯汀',
            warehouseName: '广州黄埔仓',
            productName: '土维艺起酥油',
            demandDate: '2026-06-01',
            requiredQtyTon: '100.000',
            allocatedQtyTon: '80.000',
            shortageQtyTon: '20.000',
            riskLevel: 'P1',
            reason: '当前库存不足',
            suggestedAction: '安排补货',
            status: 'open',
            rowKey: 'CUST-001::SKU-001',
          }],
        })
      }

      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.getByText('缺口 20 吨，预计最早断货：2026/06/01 当周。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '缺口，20 吨，查看明细' })).toBeInTheDocument()
    expect(screen.getByText('塔斯汀 / 土维艺起酥油')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '预计断货周' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: '2026/06/01 当周' })).toBeInTheDocument()
    for (const name of ['负责人', '处理状态', '动作', '到仓截止']) {
      expect(within(screen.getByRole('table', { name: '补货优先级' })).queryByRole('columnheader', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByText('待处理')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '看补货队列' })).not.toBeInTheDocument()
  })

  it('keeps the warehouse SKU overview and date controls without a duplicate period summary', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '本周有 1 个缺口组合需要处理' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '周期摘要' })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '周期模式' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '供货矩阵' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '仓库 / SKU' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '覆盖视角' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '客户 x SKU' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '客户 x 大仓' })).not.toBeInTheDocument()
    expect(requests.some((url) => url.includes('/api/coverage/overview?lens=warehouse_product'))).toBe(true)
  })
  it.each([
    ['iso_week_linear', '2026-06-03', '预计断货周', '2026/06/01 当周'],
    ['daily_linear', '2026-06-03', '预计断货日期', '2026/06/03'],
    ['iso_week_linear', null, '预计断货周', '待确认'],
  ] as const)('shows the selected-period shortage precision for %s', async (planModel, demandDate, title, value) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [
        { id: 'SHORT-1', customerName: '客户甲', productName: '产品甲', warehouseName: '仓库甲', demandDate, shortageQtyTon: '20' },
        { id: 'SHORT-2', customerName: '客户乙', productName: '产品乙', warehouseName: '仓库乙', demandDate: '2026-06-08', shortageQtyTon: '10' },
      ] })
      return jsonResponse({})
    })
    render(<CoverageBoardPage planModel={planModel} onOpenShortage={vi.fn()} />)
    expect(await screen.findByRole('table', { name: '补货优先级' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: title })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: value })).toBeInTheDocument()
  })

  it('keeps replenishment priority in sync with the selected fixed period', async () => {
    const user = userEvent.setup()
    const periods = [
      ...overviewResponse.periods,
      { key: 'next_week', label: '下周', start: '2026-06-08', end: '2026-06-14' },
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse({
        ...overviewResponse,
        periods,
        rows: [{ ...overviewResponse.rows[0], cells: Object.fromEntries(periods.map((period) => [period.key, {
          ...overviewResponse.rows[0].cells.this_week,
          periodKey: period.key,
        }])) }],
      })
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [
        { id: 'SHORT-THIS', customerName: '本周客户', productName: '产品甲', warehouseName: '仓库甲', demandDate: '2026-06-03', shortageQtyTon: '20' },
        { id: 'SHORT-NEXT', customerName: '下周客户', productName: '产品乙', warehouseName: '仓库乙', demandDate: '2026-06-10', shortageQtyTon: '10' },
      ] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByText('本周客户 / 产品甲')).toBeInTheDocument()
    expect(screen.queryByText('下周客户 / 产品乙')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '下周' }))

    expect(screen.getByText('下周客户 / 产品乙')).toBeInTheDocument()
    expect(screen.queryByText('本周客户 / 产品甲')).not.toBeInTheDocument()
  })

  it('filters replenishment priority by a custom period while retaining missing demand dates as unassigned', async () => {
    window.history.replaceState(null, '', '/?overviewPeriod=custom&overviewFrom=2026-06-08&overviewTo=2026-06-14')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse({
        ...overviewResponse,
        periods: [{ key: 'custom', label: '自定义', start: '2026-06-08', end: '2026-06-14' }],
        rows: [{ ...overviewResponse.rows[0], cells: {
          custom: { ...overviewResponse.rows[0].cells.this_week, periodKey: 'custom' },
        } }],
      })
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [
        { id: 'SHORT-PAST', customerName: '本周客户', productName: '产品甲', warehouseName: '仓库甲', demandDate: '2026-06-03', shortageQtyTon: '20' },
        { id: 'SHORT-CUSTOM', customerName: '自定义客户', productName: '产品乙', warehouseName: '仓库乙', demandDate: '2026-06-10', shortageQtyTon: '10' },
        { id: 'SHORT-UNKNOWN', customerName: '日期待确认客户', productName: '产品丙', warehouseName: '仓库丙', demandDate: null, shortageQtyTon: '8' },
      ] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByText('自定义客户 / 产品乙')).toBeInTheDocument()
    expect(screen.queryByText('本周客户 / 产品甲')).not.toBeInTheDocument()
    expect(screen.getByText('日期待确认客户 / 产品丙')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: '待确认' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '缺口，20 吨，查看明细' })).toBeInTheDocument()
  })

  it('switches fixed KPI periods and retains custom date inputs without the period table', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?keep=1#anchor')
    const periods = [
      ...overviewResponse.periods,
      { key: 'next_week', label: '下周', start: '2026-06-08', end: '2026-06-14' },
      { key: 'this_month', label: '本月', start: '2026-06-01', end: '2026-06-30' },
      { key: 'next_month', label: '下月', start: '2026-07-01', end: '2026-07-31' },
    ]
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse({
        ...overviewResponse, periods,
        rows: [{ ...overviewResponse.rows[0], cells: Object.fromEntries(periods.map((period, index) => [period.key, {
          ...overviewResponse.rows[0].cells.this_week,
          periodKey: period.key, requiredQtyTon: String(100 + index),
        }])) }],
      })
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      if (url.includes('/api/coverage/period-detail')) return jsonResponse({ demands: [], allocations: [], shortages: [], replenishmentRequirements: [], alerts: [] })
      return jsonResponse({})
    })
    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)
    await screen.findByRole('heading', { name: '本月有 1 个缺口组合需要处理' })
    expect(screen.getByRole('button', { name: '本月' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '需求，102 吨，查看明细' })).toBeInTheDocument()
    for (const [index, period] of periods.entries()) {
      await user.click(screen.getByRole('button', { name: period.label }))
      expect(new URLSearchParams(window.location.search).get('overviewPeriod')).toBe(period.key)
      expect(new URLSearchParams(window.location.search).get('keep')).toBe('1')
      expect(window.location.hash).toBe('#anchor')
      const metric = screen.getByRole('button', { name: `需求，${100 + index} 吨，查看明细` })
      await user.click(metric)
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`periodKey=${period.key}`), expect.any(Object)))
      await user.click(screen.getByRole('button', { name: '关闭' }))
    }
    await user.click(screen.getByRole('button', { name: '自定义日期' }))
    expect(screen.getByLabelText('开始')).toBeInTheDocument()
    expect(screen.getByLabelText('结束')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('period=custom&from='), expect.any(Object)))
    expect(screen.queryByRole('table', { name: '周期摘要' })).not.toBeInTheDocument()
  })

  it('restores a selected period after remount and falls back from an invalid URL period', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      return jsonResponse({ rows: [] })
    })
    window.history.replaceState(null, '', '/?overviewPeriod=next_month')
    const first = render(<CoverageBoardPage onOpenShortage={vi.fn()} />)
    expect(screen.getByRole('button', { name: '下月' })).toHaveAttribute('aria-pressed', 'true')
    first.unmount()
    const second = render(<CoverageBoardPage onOpenShortage={vi.fn()} />)
    expect(screen.getByRole('button', { name: '下月' })).toHaveAttribute('aria-pressed', 'true')
    second.unmount()
    window.history.replaceState(null, '', '/?overviewPeriod=invalid')
    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)
    expect(screen.getByRole('button', { name: '本月' })).toHaveAttribute('aria-pressed', 'true')
  })

})
