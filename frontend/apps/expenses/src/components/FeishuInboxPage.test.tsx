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
    vi.mocked(api.fetchFeishuInbox).mockResolvedValue({ approvals: [
      { id: 's1', batchId: 'batch-1', batchTitle: '七月报销', status: 'approved', totalAmountCents: 123450, invoiceCount: 2, submittedAt: '2026-07-22T01:00:00.000Z', statusUpdatedAt: '2026-07-22T02:00:00.000Z' },
    ] })
  })

  it('shows one amount-first row for each approval without exposing instance codes', async () => {
    const { container } = render(<FeishuInboxPage />)

    expect(await screen.findByText('已通过')).toBeInTheDocument()
    expect(screen.getByText('¥1,234.50')).toBeInTheDocument()
    expect(screen.getByText('七月报销')).toBeInTheDocument()
    expect(screen.queryByText(/INSTANCE/)).not.toBeInTheDocument()
    expect([...container.querySelectorAll('col')].map((column) => column.className)).toEqual([
      'trada-data-table__column trada-data-table__column--identity',
      'trada-data-table__column trada-data-table__column--status',
      'trada-data-table__column trada-data-table__column--quantity',
      'trada-data-table__column trada-data-table__column--date',
      'trada-data-table__column trada-data-table__column--actions',
    ])
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
    expect(api.fetchFeishuInbox).toHaveBeenCalledTimes(2)
  })

  it('shows an empty state before the first Expenses submission', async () => {
    vi.mocked(api.fetchFeishuInbox).mockResolvedValueOnce({ approvals: [] })
    render(<FeishuInboxPage />)
    expect(await screen.findByText('暂无报销审批。')).toBeInTheDocument()
  })

  it('shows submitters to administrators without offering another users file details', async () => {
    vi.mocked(api.fetchFeishuInbox).mockResolvedValueOnce({ approvals: [
      { id: 's2', batchId: 'batch-2', batchTitle: '李四报销', status: 'pending', totalAmountCents: 20000, invoiceCount: 1, submittedAt: '2026-07-23T01:00:00.000Z', statusUpdatedAt: '2026-07-23T01:00:00.000Z', submittedBy: { displayName: '李四', username: 'li-si' }, canOpenDetail: false },
      { id: 's1', batchId: 'batch-1', batchTitle: '本人报销', status: 'approved', totalAmountCents: 123450, invoiceCount: 2, submittedAt: '2026-07-22T01:00:00.000Z', statusUpdatedAt: '2026-07-22T02:00:00.000Z', submittedBy: { displayName: '管理员', username: 'admin' }, canOpenDetail: true },
    ] })
    render(<FeishuInboxPage isPlatformAdmin />)

    expect(await screen.findByText('李四')).toBeInTheDocument()
    expect(screen.getByText('li-si')).toBeInTheDocument()
    expect(screen.getByText('管理员可查看所有用户最近保留的流程记录，最多 100 笔。')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '查看详情' })).toHaveLength(1)
    expect(screen.getByText('仅查看记录')).toBeInTheDocument()
  })
})
