import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Ellipsis } from 'lucide-react'
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from '@trada/ui/deletionNotices'

it('keeps unread acknowledgement and identity isolation behind the mobile More entry', async () => {
  const adapter: DeletionNoticeAdapter = {
    load: vi.fn(async () => ({ canRestore: false, notices: [{
      id: 'notice-mobile', recordId: 'sku-mobile', kind: 'products', code: null,
      label: '移动端示例产品', action: 'deleted' as const, actorName: null, occurredAt: null,
      detectedAt: '2026-09-17T08:00:00Z', readAt: null, affectedApps: ['stoka'],
      impact: [], status: 'deleted' as const, needsRestoreBinding: false, version: 1, error: null,
    }] })),
    markRead: vi.fn(async () => undefined),
    restore: vi.fn(async () => undefined),
  }
  const mobileTrigger = { label: '更多', icon: <Ellipsis aria-hidden="true" /> }
  const { rerender } = render(<DeletionNoticeCenter identityKey="mobile-a" adapter={adapter} mobileTrigger={mobileTrigger} />)
  fireEvent.click(await screen.findByRole('button', { name: '更多：资料变更通知，1 条未读' }))
  expect(await screen.findByRole('dialog', { name: '资料变更通知' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '恢复资料' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '已知晓' }))
  await waitFor(() => expect(adapter.markRead).toHaveBeenCalledWith('notice-mobile'))
  await screen.findByRole('button', { name: '更多：资料变更通知' })
  rerender(<DeletionNoticeCenter identityKey={null} adapter={adapter} mobileTrigger={mobileTrigger} />)
  expect(screen.queryByRole('button', { name: /更多/ })).not.toBeInTheDocument()
  expect(screen.queryByText('移动端示例产品')).not.toBeInTheDocument()
})
