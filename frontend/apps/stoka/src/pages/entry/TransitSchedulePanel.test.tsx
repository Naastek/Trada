// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { TransitSchedulePanel } from './TransitSchedulePanel'

describe('TransitSchedulePanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps weekly arrival rows visible when the optional snapshot summary cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'temporary failure' }), { status: 503, headers: { 'Content-Type': 'application/json' } })))
    render(<TransitSchedulePanel data={{ ...emptyData, shipments: [{ id: 'SHIP-1', snapshot_id: 'SNAP-1', product_id: 'SKU-1', target_warehouse_id: 'WH-1', quantity_ton: '8', schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', snapshot_date: '2026-09-01', product_name: '产品 A', warehouse_name: '上海仓' }] }} canRead />)

    expect(await screen.findByText('最近快照摘要暂不可用；周度到港记录仍可查看。')).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /产品 A.*上海仓.*2026 年第 36 周.*8/ })).toBeInTheDocument()
  })
})
