// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ActualPickupRow, type CustomerPlanRow } from '../../types'
import { PlanEntrySection } from './PlanEntrySection'
import { OrderEntrySection } from './OrderEntrySection'
import { DemandOrderPage } from './DemandOrderPage'

vi.mock('../../components/FeishuBitablePanel', () => ({ FeishuBitablePanel: () => null }))

function plan(id: string, start: string, end: string, qty: string, customerId = 'C1'): CustomerPlanRow {
  return {
    id, customerId, productId: 'SKU1', planStartDate: start, planEndDate: end,
    totalQtyTon: qty, totalBoxQty: Number(qty) * 100, amplificationPct: '200', status: 'active', source: 'feishu_bitable',
    createdBy: null, createdAt: '', updatedAt: '', lifecycleStatus: 'in_progress',
    splits: [{ id: `${id}-split`, planId: id, customerId, productId: 'SKU1', warehouseId: 'W1', mappedWarehouseId: 'W1', splitQtyTon: qty, splitBoxQty: Number(qty) * 100, remainingQtyTon: qty, adjustedQtyTon: qty, extraQtyTon: '0' }],
  }
}
function order(id: string, date: string, qty: string, status = 'posted'): ActualPickupRow {
  return { id, customerId: 'C1', productId: 'SKU1', warehouseId: 'W1', outboundDate: date, qtyTon: qty, status, source: 'feishu_bitable', boxQty: Number(qty) * 100, createdBy: null, createdAt: '', cancelledBy: null, cancelledAt: null, remark: null }
}
const data: AppData = {
  ...emptyData,
  customers: [{ id: 'C1', customer_code: 'C1', customer_name: '甲客户' }, { id: 'C2', customer_code: 'C2', customer_name: '乙客户' }],
  customerPlans: [plan('old', '2026-08-01', '2026-08-31', '100'), plan('nov', '2026-11-01', '2026-11-30', '300'), plan('oct', '2026-10-01', '2026-10-31', '200'), plan('sep', '2026-09-01', '2026-09-30', '100')],
  actualPickups: [order('old-order', '2026-08-20', '120'), order('one', '2026-09-20', '20'), order('two', '2026-09-20', '20'), order('cancelled', '2026-09-20', '900', 'cancelled')],
}
const show = (override: Partial<AppData> = {}, permission = true) => render(<PlanEntrySection data={{ ...data, ...override }} reload={async () => undefined} customerId="__all_customers__" canReadOrders={permission} />)
function bodyRows() { return within(screen.getByRole('table', { name: '已保存计划' })).getAllByRole('row').filter((row) => row.parentElement?.tagName === 'TBODY') }
function footer() { return screen.getByRole('table', { name: '已保存计划' }).querySelector('tfoot') as HTMLElement }

describe('plan and order presentation', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-08T12:00:00Z')); window.history.replaceState(null, '', '/') })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); window.history.replaceState(null, '', '/') })

  it('puts status first and achievement directly after original, sorts current months first, and excludes expired rows from totals', () => {
    show()
    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent)
    expect(headers[1]).toContain('状态')
    expect(headers.findIndex((title) => title?.includes('计划落实（达成率）'))).toBe(headers.findIndex((title) => title?.includes('原始计划')) + 1)
    expect(bodyRows().map((row) => row.textContent?.match(/[0-9]+月份/)?.[0])).toEqual(['9月份', '10月份', '11月份', '8月份'])
    expect(footer()).toHaveTextContent('600 吨')
    expect(within(footer()).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '不足 560 吨，6.7%')
    const ended = within(bodyRows()[3]).getByRole('progressbar')
    expect(ended).toHaveAttribute('aria-valuetext', '超出 20 吨，120%')
    expect(ended).toHaveAttribute('aria-valuenow', '100')
    expect(ended.parentElement).toHaveClass('plan-achievement--complete')
    expect(within(bodyRows()[0]).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '不足 60 吨，40%')
    expect(bodyRows()[0]).toHaveTextContent('截至目前 · 不足 60 吨')
    expect(bodyRows()[3]).toHaveTextContent('全周期 · 超出 20 吨')
  })

  it('keeps expired rows last under descending month sorting and restores chronological sorting after clear', () => {
    show()
    fireEvent.click(within(screen.getByRole('columnheader', { name: /月份/ })).getAllByRole('button')[0])
    expect(bodyRows().map((row) => row.textContent?.match(/[0-9]+月份/)?.[0])).toEqual(['11月份', '10月份', '9月份', '8月份'])
    fireEvent.click(screen.getByRole('button', { name: '清除筛选和排序' }))
    expect(bodyRows()[0]).toHaveTextContent('9月份')
  })

  it('preserves unknown, zero baseline and denied order permission', () => {
    const { unmount } = show({ customerPlans: [plan('zero', '2026-08-01', '2026-08-31', '0')] })
    expect(bodyRows()[0]).toHaveTextContent('无计划基数')
    expect(within(bodyRows()[0]).queryByRole('progressbar')).not.toBeInTheDocument()
    unmount()
    show({}, false)
    expect(bodyRows()[0]).toHaveTextContent('需要订单查看权限')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('shows an exact plan as 正好 and labels the unfinished period as current registered orders', () => {
    show({ customerPlans: [plan('matched', '2026-09-01', '2026-09-30', '50')], actualPickups: [order('matched-order', '2026-09-20', '50')] })
    const row = bodyRows()[0]
    expect(row).toHaveTextContent('截至目前 · 正好')
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '正好，100%')
  })

  it('filters the totals along with rows and retains unknown quantities', () => {
    const missing = plan('missing', '2026-12-01', '2026-12-31', '5')
    missing.splits[0].remainingQtyTon = undefined
    show({ customerPlans: [...data.customerPlans, missing] })
    expect(footer()).toHaveTextContent('待确认')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索客户计划' }), { target: { value: '9月份' } })
    expect(bodyRows()).toHaveLength(1)
    expect(footer()).toHaveTextContent('100 吨')
    expect(within(footer()).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '不足 60 吨，40%')
  })

  it('orders December before next January and leaves completed years last', () => {
    vi.setSystemTime(new Date('2026-12-08T12:00:00Z'))
    show({ customerPlans: [plan('jan', '2027-01-01', '2027-01-31', '30'), plan('past', '2026-11-01', '2026-11-30', '10'), plan('dec', '2026-12-01', '2026-12-31', '20')] })
    expect(bodyRows().map((row) => row.textContent)).toEqual([expect.stringContaining('12月份'), expect.stringContaining('2027'), expect.stringContaining('11月份')])
  })

  it('clears a legacy customer filter so the page customer scope remains authoritative', () => {
    window.history.replaceState(null, '', '/?planCustomerId=C2&view=demands&unrelated=keep')
    show()
    expect(bodyRows()).toHaveLength(4)
    expect(new URLSearchParams(window.location.search).has('planCustomerId')).toBe(false)
    expect(new URLSearchParams(window.location.search).get('unrelated')).toBe('keep')
  })

  it('keeps invalid periods unknown instead of excluding their quantities as expired', () => {
    show({ customerPlans: [plan('unknown', '2026-09-01', '', '100')] })
    expect(bodyRows()[0]).toHaveTextContent('待确认')
    expect(bodyRows()[0]).not.toHaveTextContent('已过期')
    expect(footer()).toHaveTextContent('100 吨')
    expect(footer()).toHaveTextContent('待确认')
  })

  it('exports source text as text even if a name starts with a spreadsheet formula', () => {
    let csv = ''
    vi.stubGlobal('Blob', class { constructor(parts: string[]) { csv = parts.join('') } })
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:demo', revokeObjectURL: () => undefined }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    show({ customers: [{ id: 'C1', customer_code: 'C1', customer_name: '=1+1' }] })
    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(csv).toContain(`"'=1+1"`)
    expect(csv).not.toContain('"=1+1"')
  })

  it('uses one top customer selector for both tables and preserves it across remounts', () => {
    window.history.replaceState(null, '', '/?customerId=__all_customers__')
    const scopedData = { ...data, customerPlans: [...data.customerPlans, plan('other', '2026-09-01', '2026-09-30', '80', 'C2')], actualPickups: [...data.actualPickups, { ...order('other-order', '2026-09-23', '30'), customerId: 'C2' }] }
    const { unmount } = render(<DemandOrderPage data={scopedData} reload={async () => undefined} />)
    const customerBar = screen.getByRole('group', { name: '客户' })
    expect(customerBar.closest('.workspace')).toBeNull()
    fireEvent.click(within(customerBar).getByRole('button', { name: '乙客户' }))
    expect(bodyRows()).toHaveLength(1)
    expect(bodyRows()[0]).toHaveTextContent('乙客户')
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('乙客户')
    expect(within(screen.getByRole('table', { name: '客户订单记录表' })).queryByText('甲客户')).not.toBeInTheDocument()
    unmount()
    render(<DemandOrderPage data={scopedData} reload={async () => undefined} />)
    expect(screen.getByRole('button', { name: '乙客户' })).toHaveAttribute('aria-pressed', 'true')
    expect(bodyRows()).toHaveLength(1)
  })

  it('omits redundant order columns without displaying cancelled orders as effective', () => {
    render(<OrderEntrySection data={data} reload={async () => undefined} customerId="__all_customers__" />)
    const table = screen.getByRole('table', { name: '客户订单记录表' })
    expect(within(table).queryByRole('columnheader', { name: '状态' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '订单覆盖' })).not.toBeInTheDocument()
    expect(within(table).queryByText('900')).not.toBeInTheDocument()
    expect(within(table).getAllByText('20')).toHaveLength(2)
  })
})
