import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from '@trada/ui/deletionNotices'

const notice = {
  id: 'notice-1', recordId: 'folio-1', kind: 'products', code: 'PRD-001', label: '测试产品', action: 'deleted' as const,
  actorName: null, occurredAt: null, detectedAt: '2026-09-14T08:00:00Z', readAt: null, affectedApps: ['folio', 'stoka'],
  impact: ['Stoka 新增使用已停止'], status: 'deleted' as const, needsRestoreBinding: false, version: 3, error: null,
}

function adapter(overrides: Partial<DeletionNoticeAdapter> = {}): DeletionNoticeAdapter {
  return {
    load: vi.fn(async () => ({ notices: [notice], canRestore: false })),
    markRead: vi.fn(async () => undefined),
    restore: vi.fn(async () => undefined),
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve })
  return { promise, resolve }
}

describe('DeletionNoticeCenter', () => {
  it('marks only the current user acknowledgement and clears it for the next user', async () => {
    const first = adapter()
    const second = adapter()
    const { rerender } = render(<DeletionNoticeCenter identityKey="user-a" adapter={first} />)
    const trigger = await screen.findByRole('button', { name: '资料变更通知，1 条未读' })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('button', { name: '已知晓' }))
    await waitFor(() => expect(first.markRead).toHaveBeenCalledWith('notice-1'))
    expect(screen.getByText('已知晓')).toBeInTheDocument()

    rerender(<DeletionNoticeCenter identityKey="user-b" adapter={second} />)
    await screen.findByRole('button', { name: '资料变更通知，1 条未读' })
    expect(second.load).toHaveBeenCalled()
  })

  it('does not expose restore to an unauthorized user', async () => {
    render(<DeletionNoticeCenter identityKey="user-a" adapter={adapter()} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    await screen.findByText(/测试产品/)
    expect(screen.queryByRole('button', { name: '恢复资料' })).not.toBeInTheDocument()
  })

  it('opens a first-load error and retries the feed for the same user', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('cross-proxy unavailable'))
      .mockResolvedValueOnce({ notices: [notice], canRestore: false })
      .mockResolvedValueOnce({ notices: [notice], canRestore: false })
    render(<DeletionNoticeCenter identityKey="user-a" adapter={adapter({ load })} />)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '资料变更通知' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('资料变更通知暂时无法更新')
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))

    await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
    expect(await screen.findByText(/测试产品/)).toBeInTheDocument()
  })

  it('requires confirmation and sends the supplied optimistic version for an authorized restore', async () => {
    const authorized = adapter({ load: vi.fn(async () => ({ notices: [notice], canRestore: true })) })
    render(<DeletionNoticeCenter identityKey="admin" adapter={authorized} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    fireEvent.click(await screen.findByRole('button', { name: '恢复资料' }))
    expect(await screen.findByRole('dialog', { name: '确认恢复资料' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认恢复' }))
    await waitFor(() => expect(authorized.restore).toHaveBeenCalledWith('notice-1', 3))
  })

  it('does not mark the next account read when the previous acknowledgement resolves late', async () => {
    const acknowledgement = deferred<void>()
    const first = adapter({ markRead: vi.fn(() => acknowledgement.promise) })
    const second = adapter({ load: vi.fn(async () => ({ notices: [notice], canRestore: false })) })
    const { rerender } = render(<DeletionNoticeCenter identityKey="user-a" adapter={first} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    fireEvent.click(await screen.findByRole('button', { name: '已知晓' }))
    await waitFor(() => expect(first.markRead).toHaveBeenCalledWith('notice-1'))

    rerender(<DeletionNoticeCenter identityKey="user-b" adapter={second} />)
    await waitFor(() => expect(second.load).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '确认恢复资料' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '资料变更通知，1 条未读' }))
    acknowledgement.resolve(undefined)

    await waitFor(() => expect(screen.getByRole('button', { name: '已知晓' })).toBeInTheDocument())
  })

  it('does not replace the next account feed when the previous restore resolves late', async () => {
    const restoration = deferred<void>()
    const firstNotice = { ...notice, label: '甲资料' }
    const secondNotice = { ...notice, id: 'notice-2', label: '乙资料' }
    const first = adapter({
      load: vi.fn(async () => ({ notices: [firstNotice], canRestore: true })),
      restore: vi.fn(() => restoration.promise),
    })
    const second = adapter({ load: vi.fn(async () => ({ notices: [secondNotice], canRestore: false })) })
    const { rerender } = render(<DeletionNoticeCenter identityKey="admin-a" adapter={first} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    fireEvent.click(await screen.findByRole('button', { name: '恢复资料' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认恢复' }))
    await waitFor(() => expect(first.restore).toHaveBeenCalledWith('notice-1', 3))

    rerender(<DeletionNoticeCenter identityKey="user-b" adapter={second} />)
    expect(screen.queryByText(/甲资料/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '确认恢复资料' })).not.toBeInTheDocument()
    await waitFor(() => expect(second.load).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: '资料变更通知，1 条未读' }))
    const previousAccountLoadCount = vi.mocked(first.load).mock.calls.length
    restoration.resolve(undefined)

    await waitFor(() => expect(screen.getByText(/乙资料/)).toBeInTheDocument())
    await Promise.resolve()
    expect(first.load).toHaveBeenCalledTimes(previousAccountLoadCount)
    expect(screen.getByRole('button', { name: '已知晓' })).toBeInTheDocument()
  })

  it('requires a verified Feishu record ID and sends it with the supplied version', async () => {
    const bindingNotice = { ...notice, needsRestoreBinding: true, status: 'restore_failed' as const }
    const authorized = adapter({
      load: vi.fn(async () => ({ notices: [bindingNotice], canRestore: true })),
      bindRestore: vi.fn(async () => undefined),
    })
    render(<DeletionNoticeCenter identityKey="admin" adapter={authorized} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    expect(screen.queryByRole('button', { name: '恢复资料' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: '核对并绑定飞书记录' }))
    expect(await screen.findByRole('dialog', { name: '核对并绑定飞书记录' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '飞书记录 ID' }), { target: { value: 'rec_verified_1' } })
    fireEvent.click(screen.getByRole('button', { name: '确认绑定并恢复' }))
    await waitFor(() => expect(authorized.bindRestore).toHaveBeenCalledWith('notice-1', 3, 'rec_verified_1'))
  })

  it('synchronously unmounts a previous account binding dialog', async () => {
    const first = adapter({
      load: vi.fn(async () => ({ notices: [{ ...notice, label: '甲资料', needsRestoreBinding: true }], canRestore: true })),
      bindRestore: vi.fn(async () => undefined),
    })
    const second = adapter({ load: vi.fn(async () => ({ notices: [{ ...notice, id: 'notice-2', label: '乙资料' }], canRestore: false })) })
    const { rerender } = render(<DeletionNoticeCenter identityKey="admin-a" adapter={first} />)
    fireEvent.click(await screen.findByRole('button', { name: '资料变更通知，1 条未读' }))
    fireEvent.click(await screen.findByRole('button', { name: '核对并绑定飞书记录' }))
    expect(await screen.findByRole('dialog', { name: '核对并绑定飞书记录' })).toBeInTheDocument()

    rerender(<DeletionNoticeCenter identityKey="user-b" adapter={second} />)
    expect(screen.queryByRole('dialog', { name: '核对并绑定飞书记录' })).not.toBeInTheDocument()
    expect(screen.queryByText(/甲资料/)).not.toBeInTheDocument()
  })
})
