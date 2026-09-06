import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { DraftAttachments } from './DraftAttachments'

const attachment = { id: 'file-1', rootAttachmentId: 'file-1', generation: 1, role: 'supporting' as const, fileName: 'evidence.pdf', mimeType: 'application/pdf' as const, byteSize: 1024, isCurrent: true, createdAt: '2026-09-05T00:00:00.000Z' }

describe('DraftAttachments', () => {
  it('uses persisted server attachment URLs and deletes through the owning hook', async () => {
    const removeAttachment = vi.fn(async () => undefined)
    render(<DraftAttachments draftId="draft-1" attachments={[attachment]} uploadAttachment={vi.fn()} removeAttachment={removeAttachment} />)
    expect(screen.getByRole('button', { name: '预览' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下载' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '删除附件' })).toHaveClass('text-action--danger')
    fireEvent.click(screen.getByRole('button', { name: '删除附件' }))
    await waitFor(() => expect(removeAttachment).toHaveBeenCalledWith('file-1'))
  })

  it('uploads a selected file through the serialized hook callback and shows a real saved state', async () => {
    const uploadAttachment = vi.fn(async () => attachment)
    const onPendingCountChange = vi.fn()
    const props = { draftId: 'draft-1', defaultRole: 'main_contract' as const, onPendingCountChange, uploadAttachment, removeAttachment: vi.fn() }
    const { container, rerender } = render(<DraftAttachments {...props} attachments={[]} />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['test'], 'evidence.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(uploadAttachment).toHaveBeenCalledWith(expect.any(File), 'main_contract', undefined))
    expect(await screen.findByText('已保存')).toBeInTheDocument()
    expect(onPendingCountChange).toHaveBeenCalledWith(0)

    rerender(<DraftAttachments {...props} attachments={[attachment]} />)
    await waitFor(() => {
      expect(screen.getAllByText('evidence.pdf')).toHaveLength(1)
      expect(screen.queryByText('已保存')).not.toBeInTheDocument()
    })

    rerender(<DraftAttachments {...props} attachments={[]} />)
    await waitFor(() => expect(screen.queryByText('evidence.pdf')).not.toBeInTheDocument())
  })
})
