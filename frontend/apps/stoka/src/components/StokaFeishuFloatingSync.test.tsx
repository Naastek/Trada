import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StokaFeishuFloatingSync } from './StokaFeishuFloatingSync'
import type { User } from '../types'

const user: User = {
  id: 'viewer', username: 'viewer', displayName: '看板用户', role: 'dashboard_viewer', isPlatformAdmin: false,
  customerScope: { restricted: true, customerIds: ['C-1'] }, defaultCustomerId: null, defaultPlanModel: 'iso_week_linear',
  modulePermissions: { effectivePermissionKeys: [] },
}
const success = { mode: 'live', sources: {
  plansOrders: { status: 'success', message: '计划与订单同步完成', calculationRunId: 'RUN-PLANS' },
  inventory: { status: 'success', message: '库存与在途同步完成', calculationRunId: 'RUN-INVENTORY' },
} }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

describe('StokaFeishuFloatingSync', () => {
  afterEach(() => vi.restoreAllMocks())
  it.each(['dashboard_viewer', 'planner', 'admin'] as const)('lets %s trigger the same global sync without write permissions or preview confirmation', async (role) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(success))
    const onSynced = vi.fn()
    render(<StokaFeishuFloatingSync user={{ ...user, role }} onSynced={onSynced} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    await screen.findByText('库存与在途同步完成')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/feishu-sync/manual', expect.objectContaining({ method: 'POST', credentials: 'include' }))
    expect(fetchMock.mock.calls[0][1]?.body).toBeUndefined()
    expect(onSynced).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '确认同步' })).not.toBeInTheDocument()
  })
  it('keeps independent success and failure visible, including unknown outcomes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ ...success, sources: { ...success.sources, inventory: { status: 'unknown', message: '库存同步结果待核实' } } }))
    render(<StokaFeishuFloatingSync user={user} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    await screen.findByText('计划与订单同步完成')
    expect(screen.getByRole('alert')).toHaveTextContent('库存同步结果待核实')
  })
  it('does not treat unconfigured sources or malformed responses as successful updates', async () => {
    const onSynced = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ sources: { plansOrders: { status: 'skipped', message: '未配置计划与订单来源' }, inventory: { status: 'skipped', message: '未配置库存来源' } } })).mockResolvedValueOnce(json({ sources: {} }))
    render(<StokaFeishuFloatingSync user={user} onSynced={onSynced} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    await screen.findByText('库存与在途：未配置库存来源')
    expect(onSynced).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('未收到完整同步结果')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(onSynced).not.toHaveBeenCalled()
  })
  it('prevents duplicate clicks while running and does not deliver to a changed user', async () => {
    let finish: (response: Response) => void = () => {}
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve }))
    const onSynced = vi.fn()
    const view = render(<StokaFeishuFloatingSync user={user} onSynced={onSynced} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    expect(screen.getByRole('button', { name: '正在同步飞书' })).toBeDisabled()
    view.rerender(<StokaFeishuFloatingSync user={{ ...user, id: 'other-user' }} onSynced={onSynced} />)
    await act(async () => finish(json(success)))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onSynced).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
  it('shows network and refresh failures truthfully', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(json(success))
    render(<StokaFeishuFloatingSync user={user} onSynced={async () => { throw new Error('refresh') }} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('网络中断')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('同步结果已保存，页面刷新失败'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('rejects a claimed success that lacks its committed calculation identity', async () => {
    const onSynced = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ ...success, sources: { ...success.sources, inventory: { status: 'success', message: '已完成' } } }))
    render(<StokaFeishuFloatingSync user={user} onSynced={onSynced} />)
    await userEvent.click(screen.getByRole('button', { name: '同步飞书' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('未收到完整同步结果')
    expect(onSynced).not.toHaveBeenCalled()
  })

})
