import { act, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { StokaFeishuFloatingSync, StokaFeishuLoginSync } from './StokaFeishuFloatingSync'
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

describe('StokaFeishuLoginSync', () => {
  it('automatically requests one full sync for an entered workspace, including a user without manual sync access', async () => {
    const onSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      performed: true,
      outcome: 'success',
    }), { status: 200 }))
    try {
      const view = render(<StrictMode><StokaFeishuLoginSync user={viewerUser} onSynced={onSynced} /></StrictMode>)
      await waitFor(() => expect(onSynced).toHaveBeenCalledTimes(1))
      view.rerender(<StrictMode><StokaFeishuLoginSync user={{ ...viewerUser, displayName: '更新后的访客' }} onSynced={onSynced} /></StrictMode>)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/feishu-bitable/login-sync',
        expect.objectContaining({ method: 'POST' }),
      )
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('reports an incomplete connector as skipped instead of pretending it synchronized', async () => {
    const notify = vi.fn()
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      performed: false,
      outcome: 'skipped',
    }), { status: 200 }))
    try {
      render(<StrictMode><StokaFeishuLoginSync user={viewerUser} /></StrictMode>)
      await waitFor(() => expect(notify).toHaveBeenCalled())
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        message: '飞书自动同步未执行：连接尚未完整配置。',
        tone: 'info',
      })
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })

  it('reports an automatic-sync failure after StrictMode replays effects', async () => {
    const notify = vi.fn()
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('飞书服务暂不可用'))
    try {
      render(<StrictMode><StokaFeishuLoginSync user={viewerUser} /></StrictMode>)
      await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        message: '飞书服务暂不可用',
        tone: 'error',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })

  it('reports a partial automatic sync without exposing its record details', async () => {
    const notify = vi.fn()
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      performed: true,
      outcome: 'partial',
    }), { status: 200 }))
    try {
      render(<StrictMode><StokaFeishuLoginSync user={viewerUser} /></StrictMode>)
      await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        message: '飞书自动同步已完成，但有待处理记录，请联系管理员检查。',
        tone: 'error',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })

  it('distinguishes a completed sync from a later workspace-refresh failure', async () => {
    const notify = vi.fn()
    const onSynced = vi.fn().mockRejectedValue(new Error('页面数据读取失败'))
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      performed: true,
      outcome: 'success',
    }), { status: 200 }))
    try {
      render(<StrictMode><StokaFeishuLoginSync user={viewerUser} onSynced={onSynced} /></StrictMode>)
      await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        message: '飞书同步已完成，但页面刷新失败，请刷新页面。',
        tone: 'error',
      })
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })

  it('reports a failed automatic sync result without exposing record details', async () => {
    const notify = vi.fn()
    window.addEventListener(STOKA_TOAST_EVENT, notify)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      performed: true,
      outcome: 'failed',
    }), { status: 200 }))
    try {
      render(<StrictMode><StokaFeishuLoginSync user={viewerUser} /></StrictMode>)
      await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
      expect((notify.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
        message: '飞书自动同步失败，请联系管理员查看同步记录。',
        tone: 'error',
      })
    } finally {
      fetchSpy.mockRestore()
      window.removeEventListener(STOKA_TOAST_EVENT, notify)
    }
  })

  it('does not update an unmounted workspace after its automatic request resolves', async () => {
    let resolveResponse: ((response: Response) => void) | undefined
    const onSynced = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((resolve) => {
      resolveResponse = resolve
    }))
    try {
      const view = render(<StokaFeishuLoginSync user={viewerUser} onSynced={onSynced} />)
      view.unmount()
      await act(async () => {
        resolveResponse?.(new Response(JSON.stringify({ performed: true, outcome: 'success' }), { status: 200 }))
        await Promise.resolve()
      })
      expect(onSynced).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
