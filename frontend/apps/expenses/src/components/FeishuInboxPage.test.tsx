import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as api from '../api/client'
import { FeishuInboxPage } from './FeishuInboxPage'

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, fetchFeishuInbox: vi.fn() }
})

describe('FeishuInboxPage', () => {
  beforeEach(() => {
    vi.mocked(api.fetchFeishuInbox).mockResolvedValue({ notifications: [
      { id: 's1:approved', type: 'approval_approved', batchId: 'batch-1', instanceCode: 'INSTANCE-1', title: '飞书审批已通过', message: '审批实例 INSTANCE-1 已完成并通过。', occurredAt: '2026-07-22T02:00:00.000Z' },
      { id: 's1:submitted', type: 'submission_succeeded', batchId: 'batch-1', instanceCode: 'INSTANCE-1', title: '飞书审批上传成功', message: '审批实例 INSTANCE-1 已创建，正在等待飞书审批。', occurredAt: '2026-07-22T01:00:00.000Z' },
    ] })
  })

  it('shows upload and final approval notifications for the current user', async () => {
    const { container } = render(<FeishuInboxPage />)

    expect(await screen.findByText('飞书审批已通过')).toBeInTheDocument()
    expect(screen.getByText('飞书审批上传成功')).toBeInTheDocument()
    expect(screen.getAllByText('INSTANCE-1')).toHaveLength(2)
    expect([...container.querySelectorAll('col')].map((column) => column.className)).toEqual([
      'trada-data-table__column trada-data-table__column--date',
      'trada-data-table__column trada-data-table__column--status',
      'trada-data-table__column trada-data-table__column--identity',
      'trada-data-table__column trada-data-table__column--wide-content',
    ])
    fireEvent.click(screen.getByRole('button', { name: '刷新通知' }))
    expect(api.fetchFeishuInbox).toHaveBeenCalledTimes(2)
  })

  it('shows an empty state before the first Expenses submission', async () => {
    vi.mocked(api.fetchFeishuInbox).mockResolvedValueOnce({ notifications: [] })
    render(<FeishuInboxPage />)
    expect(await screen.findByText(/暂无审批通知/)).toBeInTheDocument()
  })
})
