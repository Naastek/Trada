import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), archive: vi.fn() }))
vi.mock('./inputDraftApi', () => ({ inputDraftApi: api }))

import { InputDraftList, InputDraftSaveStatus } from './InputDraftList'

const editing = { id: 'draft-1', formKind: 'legal_contract' as const, dealId: 'deal-1', targetId: null, schemaVersion: 1, version: 2, baseVersion: null, status: 'editing' as const, fields: {}, attachments: [], completedResourceType: null, completedResourceId: null, createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' }
const submitting = { ...editing, id: 'draft-2', status: 'submitting' as const }

describe('InputDraftList', () => {
  it('lists editable drafts and owner-filtered completed results without reopening the completed workflow', async () => {
    api.list.mockResolvedValue([editing, submitting, { ...editing, id: 'done', status: 'completed' }])
    const onResume = vi.fn(); const onClose = vi.fn(); const onViewCompleted = vi.fn()
    const completed = { ...editing, id: 'done', status: 'completed' as const, completedResourceType: 'legal_contract', completedResourceId: 'contract-1' }
    api.list.mockResolvedValue([editing, submitting, completed])
    render(<InputDraftList open boot={{ deals: [{ id: 'deal-1', customerGroupName: '客户甲', businessPortfolioName: '业务组一', code: 'D-001', productName: '产品甲' }] as never }} onClose={onClose} onResume={onResume} onViewCompleted={onViewCompleted} />)
    expect((await screen.findAllByText('合同与价格')).length).toBe(3)
    expect(screen.getByText('正在提交，正在查询结果，暂不能继续编辑。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '继续填写' }))
    expect(onResume).toHaveBeenCalledWith(editing)
    expect(onClose).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '查看提交结果' }))
    expect(onViewCompleted).toHaveBeenCalledWith(completed)
    expect(onResume).toHaveBeenCalledOnce()
  })

  it('uses an archive request instead of a physical delete after explicit confirmation', async () => {
    api.list.mockResolvedValue([editing]); api.archive.mockResolvedValue({ draft: { ...editing, status: 'archived' } })
    render(<InputDraftList open onClose={vi.fn()} onResume={vi.fn()} onViewCompleted={vi.fn()} />)
    await screen.findByText('合同与价格')
    expect(screen.getByRole('button', { name: '移除' })).toHaveClass('danger-subtle-button')
    expect(screen.getByRole('button', { name: '移除' }).closest('.page-actions')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '移除' }))
    fireEvent.click(screen.getByRole('button', { name: '移除草稿' }))
    await waitFor(() => expect(api.archive).toHaveBeenCalledWith('draft-1', { expectedVersion: 2 }))
  })

  it('omits noisy saved timestamps and saving text while still surfacing unfinished attachments', () => {
    const { rerender, container } = render(<InputDraftSaveStatus state="saving" />)
    expect(container).toBeEmptyDOMElement()
    rerender(<InputDraftSaveStatus state="saved" savedAt="2026-09-05T00:00:00.000Z" pendingAttachmentCount={0} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<InputDraftSaveStatus state="saved" savedAt="2026-09-05T00:00:00.000Z" pendingAttachmentCount={2} />)
    expect(screen.getByText('另有 2 个附件未完成。')).toBeInTheDocument()
    expect(screen.queryByText(/字段已保存/)).not.toBeInTheDocument()
  })
})
