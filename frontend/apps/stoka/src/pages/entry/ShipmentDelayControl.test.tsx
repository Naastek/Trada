// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShipmentDelayControl } from './ShipmentDelayControl'
import type { ShipmentRow } from '../../types'

const row: ShipmentRow = { id: 'delay-1', snapshot_id: 'snapshot-1', product_id: 'sku', target_warehouse_id: 'wh', quantity_ton: '8', schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', product_name: '测试产品', warehouse_name: '测试仓', snapshot_date: '2026-09-01', delay_days: 0 }
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('ShipmentDelayControl', () => {
  it('disables pristine save, increments/decrements, saves once and refreshes consumers, then permits zero reset', async () => {
    const user = userEvent.setup()
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ calculation: { calculationRunId: 'DELAY-TEST-RUN' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const changed = vi.fn()
    window.addEventListener('stoka:data-changed', changed)
    render(<ShipmentDelayControl row={row} canEdit />)
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '减少延迟天数' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '增加延迟天数' }))
    expect(screen.getByText('1 天')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '减少延迟天数' }))
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '增加延迟天数' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ delayDays: 1, expectedDelayDays: 0 }) })
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '减少延迟天数' }))
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
    window.removeEventListener('stoka:data-changed', changed)
  })
  it('keeps a failed edit retryable and prevents readonly mutation', async () => {
    const user = userEvent.setup()
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ message: '保存失败' }), { status: 500 }))
    vi.stubGlobal('fetch', fetch)
    const view = render(<ShipmentDelayControl row={row} canEdit />)
    await user.click(screen.getByRole('button', { name: '增加延迟天数' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败')
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
    view.rerender(<ShipmentDelayControl key="readonly" row={{ ...row, delay_days: 2 }} canEdit={false} />)
    expect(screen.getByText('2 天')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
