import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FeishuBatchAttachmentSelector } from './FeishuBatchAttachmentSelector'
import type { FeishuBatchAttachment } from '../../shared/types'

const attachments: FeishuBatchAttachment[] = [1, 2, 3].map((attachmentIndex) => ({
  attachmentIndex,
  completionStatus: attachmentIndex === 1 ? 'completed' : 'pending',
  completedAt: attachmentIndex === 1 ? '2026-09-01T00:00:00.000Z' : '',
  completedLayersRevision: attachmentIndex === 1 ? 2 : 0,
  case: {
    id: `case-${attachmentIndex}`,
    title: `附件 ${attachmentIndex}`,
    sealReason: '',
    status: 'ready',
    operatorAuthUserId: 'user',
    operatorUsername: 'user',
    operatorDisplayName: 'User',
    approvalProofFileName: '',
    sourceFileName: `附件 ${attachmentIndex}.pdf`,
    archivedPdfPath: '',
    pageCount: 1,
    layers: [],
    oaExternalRef: '',
    createdAt: '',
    updatedAt: '',
    archivedAt: '',
  },
}))

describe('FeishuBatchAttachmentSelector', () => {
  it('keeps 1-based attachment labels and supports roving keyboard focus', () => {
    const onSelect = vi.fn()
    render(<FeishuBatchAttachmentSelector activeCaseId="case-1" attachments={attachments} dirty={false} onSelect={onSelect} />)

    const first = screen.getByRole('tab', { name: /附件 1.*附件 1\.pdf/ })
    const second = screen.getByRole('tab', { name: /附件 2.*附件 2\.pdf/ })
    const third = screen.getByRole('tab', { name: /附件 3.*附件 3\.pdf/ })
    expect(first).toHaveAttribute('tabindex', '0')
    expect(second).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('tablist')).toHaveAttribute('aria-orientation', 'vertical')

    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(second).toHaveFocus()
    expect(second).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(second, { key: 'End' })
    expect(third).toHaveFocus()
    fireEvent.keyDown(third, { key: 'ArrowUp' })
    expect(second).toHaveFocus()
    fireEvent.keyDown(second, { key: 'Home' })
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'ArrowUp' })
    expect(third).toHaveFocus()
    fireEvent.keyDown(third, { key: 'ArrowDown' })
    expect(first).toHaveFocus()
  })
})
