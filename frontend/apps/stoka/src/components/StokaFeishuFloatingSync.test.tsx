import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { StokaFeishuFloatingSync } from './StokaFeishuFloatingSync'
import type { User } from '../types'
import { fallbackUnconfiguredStatus } from '../feishuBitable'
import { STOKA_TOAST_EVENT } from './toastEvents'

const adminUser: User = {
  id: 'usr_admin',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
  isPlatformAdmin: true,
  customerScope: { restricted: false, customerIds: [] },
  defaultCustomerId: null,
  defaultPlanModel: 'iso_week_linear',
}

const viewerUser: User = {
  id: 'usr_viewer',
  username: 'viewer',
  displayName: '访客',
  role: 'dashboard_viewer',
  isPlatformAdmin: false,
  customerScope: { restricted: false, customerIds: [] },
  defaultCustomerId: null,
  defaultPlanModel: 'iso_week_linear',
}

describe('StokaFeishuFloatingSync', () => {
  const inventoryPreview = {
    sourceTitle: '库存示例', sourceUrl: 'https://example.feishu.cn/sheets/local', readAt: '2026-09-08T01:00:00Z',
    templateName: '来源映射', summary: { inventoryRows: 2, inventoryChangedRows: 2, inventoryZeroRows: 1, transitRows: 1, removedTransitRows: 0, errorCount: 0 },
    sheets: [], inventoryRows: [], transitRows: [], removedTransitRows: [], errors: [], confirmationToken: 'local-preview',
  }
  const planResponse = {
    status: { ...fallbackUnconfiguredStatus(), capabilityStatus: 'connected', mode: 'live' },
    summary: { plansRead: 1, plansUpserted: 1, plansRemoved: 0, ordersRead: 1, ordersUpserted: 1, ordersRemoved: 0, mappingIssues: [] },
  }
  function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }) }

  it('starts both sources together but writes inventory only after two confirmations', async () => {
    let finishPlans: ((response: Response) => void) | undefined
    const onSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/feishu-bitable/sync') return new Promise<Response>((resolve) => { finishPlans = resolve })
      if (url.endsWith('/settings')) return json({ configured: true, credentialsConfigured: true })
      if (url.endsWith('/preview')) return json(inventoryPreview)
      if (url.endsWith('/confirm')) return json({ summary: inventoryPreview.summary, snapshotId: 'confirmed' })
      throw new Error(`Unexpected request ${url}`)
    })
    try {
      const user = userEvent.setup()
      render(<StokaFeishuFloatingSync user={adminUser} onSynced={onSynced} />)
      await user.click(screen.getByRole('button', { name: '同步飞书' }))
      await screen.findByText('库存示例')
      expect(finishPlans).toBeDefined()
      expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
      expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/confirm'))).toBe(false)
      await act(async () => { finishPlans?.(json(planResponse)) })
      await screen.findByText('计划与订单：已更新 1 条计划、1 条订单。')
      await user.click(screen.getByRole('button', { name: '确认同步' }))
      expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/confirm'))).toBe(false)
      await user.click(within(screen.getByRole('dialog', { name: '确认同步飞书库存与在途' })).getByRole('button', { name: '确认同步' }))
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/feishu-inventory/confirm', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-Import-Preview-Token': 'local-preview' }) })))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '同步飞书' })).not.toBeInTheDocument())
      expect(onSynced).toHaveBeenCalledTimes(2)
    } finally { fetchSpy.mockRestore() }
  })

  it('keeps inventory preview usable when plan sync fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('bitable')) return json({ message: '计划来源不可用' }, 502)
      if (url.endsWith('/settings')) return json({ configured: true, credentialsConfigured: true })
      return json(inventoryPreview)
    })
    try {
      render(<StokaFeishuFloatingSync user={adminUser} />)
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
      await screen.findByText('计划与订单：计划来源不可用')
      await screen.findByText('库存示例')
      expect(screen.getByRole('button', { name: '确认同步' })).toBeEnabled()
    } finally { fetchSpy.mockRestore() }
  })

  it('keeps the successful plan result visible when inventory reading fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('bitable')) return json(planResponse)
      if (url.endsWith('/settings')) return json({ configured: true, credentialsConfigured: true })
      return json({ message: '库存来源不可用' }, 502)
    })
    try {
      const onSynced = vi.fn()
      render(<StokaFeishuFloatingSync user={adminUser} onSynced={onSynced} />)
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
      await screen.findByText('计划与订单：已更新 1 条计划、1 条订单。')
      await screen.findByText('库存来源不可用')
      expect(onSynced).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('button', { name: '确认同步' })).not.toBeInTheDocument()
    } finally { fetchSpy.mockRestore() }
  })

  it.each([
    ['plans', ['entry.demands.write']],
    ['inventory', ['entry.inventory.write', 'entry.shipments.write']],
  ] as const)('only calls permitted source for %s-only users', async (scope, permissionKeys) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('bitable') ? json(planResponse) : json({ configured: false, credentialsConfigured: true }))
    try {
      render(<StokaFeishuFloatingSync user={{ ...viewerUser, modulePermissions: { effectivePermissionKeys: [...permissionKeys] } }} />)
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
      expect(fetchSpy.mock.calls.every(([url]) => String(url).includes(scope === 'plans' ? 'bitable' : 'inventory'))).toBe(true)
    } finally { fetchSpy.mockRestore() }
  })

  it('does not deliver results to another user after the requester leaves', async () => {
    let finishPlans: ((response: Response) => void) | undefined
    const onSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('bitable')
      ? new Promise<Response>((resolve) => { finishPlans = resolve }) : json({ configured: false, credentialsConfigured: true }))
    try {
      const view = render(<StokaFeishuFloatingSync user={adminUser} onSynced={onSynced} />)
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
      view.rerender(<StokaFeishuFloatingSync user={viewerUser} onSynced={onSynced} />)
      await act(async () => { finishPlans?.(json(planResponse)) })
      expect(onSynced).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally { fetchSpy.mockRestore() }
  })

  it('rejects incomplete status instead of publishing success or refreshing business data', async () => {
    const onSynced = vi.fn()
    const notify = vi.fn()
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      status: { capabilityStatus: 'connected', mode: 'live', tables: {}, mapping: {} },
      summary: { plansRead: 0, plansUpserted: 0, plansRemoved: 0, ordersRead: 0, ordersUpserted: 0, ordersRemoved: 0, mappingIssues: [] },
    }), { status: 200 }))
    try {
      render(<StokaFeishuFloatingSync user={adminUser} onSynced={onSynced} />)
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
      await waitFor(() => expect(notify).toHaveBeenCalled())
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tone: 'error' })
      expect(onSynced).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })
  it('renders floating sync button for authorized user', async () => {
    const onSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        summary: {
          plansRead: 10,
          plansUpserted: 10,
          plansRemoved: 0,
          ordersRead: 5,
          ordersUpserted: 5,
          ordersRemoved: 0,
          mappingIssues: [],
        },
        status: { ...fallbackUnconfiguredStatus(), capabilityStatus: 'connected', mode: 'live' },
      }),
    } as unknown as Response))

    const user = userEvent.setup()
    render(<StokaFeishuFloatingSync user={adminUser} onSynced={onSynced} />)

    const trigger = screen.getByRole('button', { name: '同步飞书' })
    expect(trigger).toBeInTheDocument()

    await user.click(trigger)

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/feishu-bitable/sync',
        expect.objectContaining({ method: 'POST' }),
      )
      expect(onSynced).toHaveBeenCalled()
    })

    fetchSpy.mockRestore()
  })

  it('does not render for user without sync permission', () => {
    render(<StokaFeishuFloatingSync user={viewerUser} />)
    expect(screen.queryByRole('button', { name: /同步飞书/ })).not.toBeInTheDocument()
  })
})
