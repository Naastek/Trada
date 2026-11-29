import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    expect(screen.queryByRole('heading', { name: '其他成员报销审批' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看详情' }).closest('.table-actions')).not.toBeNull()
    expect([...container.querySelectorAll('col')].map((column) => column.className)).toEqual([
      'trada-data-table__column trada-data-table__column--identity',
      'trada-data-table__column trada-data-table__column--amount',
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
    expect(await screen.findByText('暂无报销审批')).toBeInTheDocument()
  })

  it('shows a returned approval number and reason, and only exposes revision to the permitted owner', async () => {
    const onReviseApproval = vi.fn()
    vi.mocked(api.fetchFeishuInbox).mockResolvedValueOnce({ approvals: [
      { id: 'returned-owner', batchId: 'submitted-batch', batchTitle: '八月报销', status: 'returned', serialNumber: '202601010001', returnReason: '请将招待费单独申请', canRevise: true, isOwn: true, canOpenDetail: true, totalAmountCents: 422851, invoiceCount: 10, submittedAt: '2026-08-01T01:00:00.000Z', statusUpdatedAt: '2026-08-01T02:00:00.000Z' },
      { id: 'returned-other', batchId: 'other-batch', batchTitle: '他人报销', status: 'returned', serialNumber: '202601010002', returnReason: '补充说明', canRevise: false, isOwn: false, canOpenDetail: true, totalAmountCents: 100, invoiceCount: 1, submittedAt: '2026-08-01T01:00:00.000Z', statusUpdatedAt: '2026-08-01T02:00:00.000Z' },
    ] })
    render(<FeishuInboxPage isPlatformAdmin onReviseApproval={onReviseApproval} />)

    await waitFor(() => expect(screen.getAllByText('已退回')).toHaveLength(3))
    expect(screen.getByText('编号：202601010001')).toBeInTheDocument()
    expect(screen.getByText('退回意见：请将招待费单独申请')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '修改后重新提交' }).closest('.table-actions')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '修改后重新提交' }))
    expect(onReviseApproval).toHaveBeenCalledWith(expect.objectContaining({ id: 'returned-owner' }))
    expect(screen.getAllByRole('button', { name: '修改后重新提交' })).toHaveLength(1)
  })

  it('separates an administrators own flows from other users without the global-record hint', async () => {
    vi.mocked(api.fetchFeishuInbox).mockResolvedValueOnce({ approvals: [
      { id: 's2', batchId: 'batch-2', batchTitle: '李四报销', status: 'pending', totalAmountCents: 20000, invoiceCount: 1, submittedAt: '2026-07-23T01:00:00.000Z', statusUpdatedAt: '2026-07-23T01:00:00.000Z', submittedBy: { displayName: '李四', username: 'li-si' }, isOwn: false, canOpenDetail: false },
      { id: 's1', batchId: 'batch-1', batchTitle: '本人报销', status: 'approved', totalAmountCents: 123450, invoiceCount: 2, submittedAt: '2026-07-22T01:00:00.000Z', statusUpdatedAt: '2026-07-22T02:00:00.000Z', submittedBy: { displayName: '管理员', username: 'admin' }, isOwn: true, canOpenDetail: true },
    ] })
    render(<FeishuInboxPage isPlatformAdmin />)

    expect(await screen.findByRole('heading', { name: '我的报销审批' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '其他成员报销审批' })).toBeInTheDocument()
    expect(await screen.findByText('李四')).toBeInTheDocument()
    expect(screen.getByText('li-si')).toBeInTheDocument()
    expect(screen.queryByText(/管理员可查看所有用户/)).not.toBeInTheDocument()
    const ownPanel = screen.getByRole('heading', { name: '我的报销审批' }).closest('section')
    const otherPanel = screen.getByRole('heading', { name: '其他成员报销审批' }).closest('section')
    expect(ownPanel).not.toBeNull()
    expect(otherPanel).not.toBeNull()
    expect(within(ownPanel!).getByText('本人报销')).toBeInTheDocument()
    expect(within(otherPanel!).getByText('李四报销')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '查看详情' })).toHaveLength(1)
    expect(screen.getByText('仅查看记录')).toBeInTheDocument()
  })
})
