import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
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

    expect(await screen.findByRole('table', { name: '周期摘要' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '供货矩阵' })).not.toBeInTheDocument()

    rerender(<CoverageBoardPage planModel="daily_linear" onOpenShortage={vi.fn()} />)

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('planModel=daily_linear'), expect.any(Object))
    })
    expect(screen.getByRole('table', { name: '周期摘要' })).toBeInTheDocument()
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
    expect(screen.getByRole('row', { name: /本周.*预测待确认.*待确认.*待确认.*100.*待确认/ })).toBeInTheDocument()
  })

  it('uses sync status instead of the page refresh button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('table', { name: '周期摘要' })).toBeInTheDocument()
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

  it('turns supply risks into an action summary before the worklist', async () => {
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
    expect(screen.getByText('待安排 20 吨，最早 2026/06/01 前入仓。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '缺口，20 吨，查看明细' })).toBeInTheDocument()
    expect(screen.getByText('塔斯汀 / 土维艺起酥油')).toBeInTheDocument()
  })

  it('uses warehouse SKU as the only overview lens and renders a period summary instead of another matrix', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url.includes('/api/coverage/overview')) return jsonResponse(overviewResponse)
      if (url.includes('/api/shortage-worklist')) return jsonResponse({ rows: [] })
      return jsonResponse({})
    })

    render(<CoverageBoardPage onOpenShortage={vi.fn()} />)

    expect(await screen.findByRole('table', { name: '周期摘要' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '周期' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '覆盖率' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '供货矩阵' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '仓库 / SKU' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '覆盖视角' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '客户 x SKU' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '客户 x 大仓' })).not.toBeInTheDocument()
    expect(requests.some((url) => url.includes('/api/coverage/overview?lens=warehouse_product'))).toBe(true)
  })
})
