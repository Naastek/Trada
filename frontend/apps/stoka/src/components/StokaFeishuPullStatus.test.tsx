import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fallbackUnconfiguredStatus } from '../feishuBitable'
import { publishFeishuSyncStatus } from '../feishuSyncEvents'
import type { User } from '../types'
import { StokaFeishuPullStatus } from './StokaFeishuPullStatus'
import { dataFreshnessTime } from './dataFreshnessTime'

const user: User = { id: 'status-admin', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true, defaultCustomerId: null, defaultPlanModel: 'iso_week_linear', customerScope: { restricted: false, customerIds: [] } }
const status = { ...fallbackUnconfiguredStatus(), lastSyncAt: '2026-09-07T01:12:00Z', lastSyncStatus: 'success' }
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
afterEach(() => vi.restoreAllMocks())

describe('StokaFeishuPullStatus', () => {
  it('uses server time and keeps the date of older pulls visible', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response(status))
    render(<StokaFeishuPullStatus user={user} />)
    expect(await screen.findByText('飞书拉取 2026-09-07 09:12 · 成功')).toBeInTheDocument()
  })
  it.each(['partial', 'failed'])('does not present %s as a successful pull', async (lastSyncStatus) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ ...status, lastSyncStatus }))
    render(<StokaFeishuPullStatus user={user} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /飞书拉取/ })).toHaveAttribute('data-tone', 'danger'))
    expect(screen.getByRole('status')).not.toHaveTextContent('成功')
  })
  it('fails closed for malformed responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ lastSyncAt: status.lastSyncAt }))
    render(<StokaFeishuPullStatus user={user} />)
    expect(await screen.findByText('飞书状态读取失败')).toBeInTheDocument()
  })
  it('does not fetch connector settings without read permission', () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    render(<StokaFeishuPullStatus user={{ ...user, role: 'dashboard_viewer', isPlatformAdmin: false }} />)
    expect(screen.getByRole('status')).toHaveTextContent('无查看权限')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('ignores other users and prevents an earlier read replacing a completed pull', async () => {
    let resolve!: (value: Response) => void
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((done) => { resolve = done }))
    render(<StokaFeishuPullStatus user={user} />)
    act(() => publishFeishuSyncStatus(status, 'other-user'))
    expect(screen.getByRole('status')).toHaveTextContent('读取中')
    act(() => publishFeishuSyncStatus({ ...status, lastSyncStatus: 'partial' }, user.id))
    await act(async () => resolve(response(status)))
    expect(screen.getByRole('status')).toHaveTextContent('部分异常')
  })
  it('marks mock pulls and missing history explicitly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ ...fallbackUnconfiguredStatus(), mode: 'mock' }))
    render(<StokaFeishuPullStatus user={user} />)
    expect(await screen.findByText('飞书尚未拉取（模拟）')).toBeInTheDocument()
  })
})

describe('dataFreshnessTime', () => {
  it('uses Shanghai time and rejects invalid timestamps', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-09-08T01:00:00Z'))
    expect(dataFreshnessTime(new Date('2026-09-08T00:12:00Z'))).toBe('08:12')
    expect(dataFreshnessTime(new Date('2026-09-07T00:12:00Z'))).toBe('2026-09-07 08:12')
    expect(dataFreshnessTime(new Date('invalid'))).toBe('时间待确认')
    vi.useRealTimers()
  })
})
