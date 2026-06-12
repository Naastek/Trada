import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CoverageBoardPage } from './CoverageBoardPage'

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
    rowKey: 'CUST-001::SKU-001',
    labelPrimary: '塔斯汀',
    labelSecondary: '土维艺起酥油',
    customerId: 'CUST-001',
    productId: 'SKU-001',
    cells: {
      this_week: {
        periodKey: 'this_week',
        periodLabel: '本周',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-07',
        lens: 'customer_product',
        rowKey: 'CUST-001::SKU-001',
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

  it('keeps the current matrix visible while a plan model switch loads new data', async () => {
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
      <CoverageBoardPage planModel="iso_week_linear" onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />,
    )

    expect(await screen.findByRole('table', { name: '供货矩阵' })).toBeInTheDocument()

    rerender(<CoverageBoardPage planModel="daily_linear" onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('planModel=daily_linear'), expect.any(Object))
    })
    expect(screen.getByRole('table', { name: '供货矩阵' })).toBeInTheDocument()
    expect(screen.queryByText('供货总览加载中')).not.toBeInTheDocument()
  })
})
