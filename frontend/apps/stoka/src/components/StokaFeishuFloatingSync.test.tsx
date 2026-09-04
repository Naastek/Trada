import { render, screen, waitFor } from '@testing-library/react'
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
      await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书多维表格' }))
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

    const trigger = screen.getByRole('button', { name: '同步飞书多维表格' })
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
