import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlanAnalysisPage } from './PlanAnalysisPage'
import { analysisPayload } from './planAnalysisTestFixtures'
import { defaultView, writeAnalysisUrl } from './planAnalysisModel'
import { setPlanViewToken } from '../../planViewContext'
import { STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import type { User } from '../../types'

const user: User = { id: 'analysis-reader', username: 'reader', displayName: '分析员', role: 'planner', modulePermissions: { effectivePermissionKeys: ['entry.demands.read', 'entry.outbound_registration.read'] } }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), clear: () => storage.clear() })
  window.history.replaceState(null, '', '/trada/stoka/?view=plan_analysis&unrelated=keep#anchor')
  writeAnalysisUrl({ ...defaultView('2026-09'), groupBy: [] }, 'customers')
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setPlanViewToken(null); window.history.replaceState(null, '', '/') })

describe('PlanAnalysisPage', () => {
  it('mounts a read-only table using 100% plan data and both read grants', async () => {
    setPlanViewToken('PERSONAL-DO-NOT-USE')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(analysisPayload()))
    render(<PlanAnalysisPage user={user} />)
    const table = await screen.findByRole('table', { name: '计划分析明细' })
    expect(table).toHaveTextContent('计划外订单')
    expect(table).toHaveTextContent('超出计划')
    expect(table).toHaveTextContent('不足计划')
    expect(table).toHaveTextContent('差额量（吨）')
    expect(table).toHaveTextContent('+50')
    expect(within(table).getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('112.5%37.5%')
    expect(fetchMock.mock.calls[0][0]).toContain('/plan-analysis?fromMonth=2026-04&toMonth=2026-09')
    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty('X-Stoka-Plan-View')
    expect(screen.queryByRole('button', { name: '计划放大' })).not.toBeInTheDocument()
  })
  it('labels incomplete periods as current registered orders instead of actual dispatches', async () => {
    const payload = analysisPayload()
    payload.rows[0] = { ...payload.rows[0], periodStatus: 'in_progress' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(payload))
    const browser = userEvent.setup()
    render(<PlanAnalysisPage user={user} />)
    expect(await screen.findByText(/截至目前 1 项/)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '计划分析明细' })).toHaveTextContent('截至目前')
    await browser.click(screen.getAllByText('客户甲')[0].closest('tr')!)
    expect(await screen.findByText('包含截至目前的未结束月份；订单为已登记预计出货，非实际发货，结果会随登记更新。')).toBeInTheDocument()
  })
  it('does not request either business line for a plan-only account', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    render(<PlanAnalysisPage user={{ ...user, modulePermissions: { effectivePermissionKeys: ['entry.demands.read'] } }} />)
    expect(screen.getByText('需要计划和订单查看权限')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('keeps independent view filters, month columns, detail and URL state', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(analysisPayload()))
    const browser = userEvent.setup()
    render(<PlanAnalysisPage user={user} />)
    await screen.findByRole('table', { name: '计划分析明细' })
    await browser.type(screen.getByRole('searchbox', { name: '搜索计划分析' }), '客户甲')
    expect(screen.getByRole('table', { name: '计划分析明细' })).not.toHaveTextContent('客户乙')
    await browser.click(screen.getByRole('tab', { name: '月份交叉表' }))
    const pivot = screen.getByRole('table', { name: '计划分析交叉表' })
    expect(pivot).toHaveTextContent('2026-04')
    expect(pivot).toHaveTextContent('2026-09')
    expect(pivot).toHaveTextContent('客户乙')
    await browser.click(within(pivot).getAllByRole('button', { name: '50%' })[0])
    expect(screen.getByRole('dialog', { name: '计划与订单明细' })).toHaveTextContent('客户甲')
    expect(screen.getByRole('table', { name: '对比来源明细' })).toHaveTextContent('2026-08-10')
    expect(window.location.search).toContain('paDetail=')
    await browser.keyboard('{Escape}')
    await browser.click(screen.getByRole('tab', { name: '客户分析' }))
    expect(screen.getByRole('searchbox', { name: '搜索计划分析' })).toHaveValue('客户甲')
    expect(window.location.search).toContain('unrelated=keep')
    expect(window.location.hash).toBe('#anchor')
  })
  it('saves and reloads a personal view without storing the business dataset', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(analysisPayload()))
    const browser = userEvent.setup()
    const host = render(<PlanAnalysisPage user={user} />)
    await screen.findByRole('table', { name: '计划分析明细' })
    await browser.type(screen.getByRole('searchbox', { name: '搜索计划分析' }), '起酥油')
    await browser.click(screen.getByRole('button', { name: '个人视图' }))
    await browser.type(screen.getByRole('textbox', { name: '视图名称' }), '油脂复盘')
    await browser.click(screen.getByRole('button', { name: '保存为新视图' }))
    expect(screen.getByRole('tab', { name: '油脂复盘' })).toHaveAttribute('aria-selected', 'true')
    const persisted = localStorage.getItem(`stoka:plan-analysis:v1:${user.id}`)!
    expect(persisted).not.toContain('planQtyTon":100')
    expect(persisted).not.toContain('orderDetails')
    host.unmount(); render(<PlanAnalysisPage user={user} />)
    await screen.findByRole('table', { name: '计划分析明细' })
    expect(screen.getByRole('tab', { name: '油脂复盘' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('searchbox', { name: '搜索计划分析' })).toHaveValue('起酥油')
  })
  it('retains same-query results on network failure but clears them for a permission denial', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(analysisPayload())).mockResolvedValueOnce(json({ message: 'temporary' }, 503)).mockResolvedValueOnce(json({ message: 'denied' }, 403))
    const browser = userEvent.setup()
    render(<PlanAnalysisPage user={user} />)
    await screen.findByRole('table', { name: '计划分析明细' })
    await browser.click(screen.getByRole('button', { name: '刷新' }))
    expect(await screen.findByText('数据待确认')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '计划分析明细' })).toHaveTextContent('客户甲')
    await browser.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByRole('table', { name: '计划分析明细' })).not.toBeInTheDocument())
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
  it('ignores amplification events and guards delayed responses after a month change', async () => {
    let resolveOld!: (value: Response) => void
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve })).mockImplementation(async () => json({ ...analysisPayload(), fromMonth: '2026-05', rows: [] }))
    render(<PlanAnalysisPage user={user} />)
    fireEvent.change(screen.getByLabelText('开始月份'), { target: { value: '2026-05' } })
    await screen.findByRole('table', { name: '计划分析明细' })
    await act(async () => { resolveOld(json(analysisPayload())) })
    expect(screen.getByRole('table', { name: '计划分析明细' })).not.toHaveTextContent('客户甲')
    await act(async () => { window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'plan-amplification' } })) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('marks missing historical baseline honestly and does not leak data across account changes', async () => {
    const payload = analysisPayload(); payload.rows[0].baseline = { mode: 'latest_plan_fallback', frozenAt: null, warning: 'No snapshot' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(payload)).mockImplementation(() => new Promise<Response>(() => undefined))
    const host = render(<PlanAnalysisPage user={user} />)
    expect(await screen.findByText(/个月缺少月初冻结记录/)).toBeInTheDocument()
    host.rerender(<PlanAnalysisPage user={{ ...user, id: 'other-reader' }} />)
    expect(screen.queryByRole('table', { name: '计划分析明细' })).not.toBeInTheDocument()
  })
})

it('can narrow the server query even when the unfiltered response exceeds its limit', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ message: 'too large' }, 400)).mockImplementation(async () => json(analysisPayload()))
  const browser = userEvent.setup()
  render(<PlanAnalysisPage user={user} data={{ customers: [{ id: 'c1', customer_code: 'C1', customer_name: '客户甲' }], products: [], warehouses: [] }} />)
  expect(await screen.findByText(/当前范围无法完整分析/)).toBeInTheDocument()
  await browser.click(screen.getByRole('button', { name: '筛选' }))
  await browser.click(screen.getByRole('combobox', { name: '选择客户' }))
  await browser.click(screen.getByRole('option', { name: '客户甲' }))
  await waitFor(() => expect(fetchMock.mock.calls.at(-1)?.[0]).toContain('customerId=c1'))
})
