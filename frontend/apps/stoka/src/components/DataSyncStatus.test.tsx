import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DataSyncStatus } from './DataSyncStatus'

describe('DataSyncStatus', () => {
  it('shows a compact syncing state while data is loading', () => {
    render(<DataSyncStatus loading error="" lastSyncedAt={null} onRetry={vi.fn()} />)

    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取中')
    expect(screen.queryByRole('button', { name: '重新读取当前数据' })).not.toBeInTheDocument()
  })

  it('shows the last synced time after a successful load', () => {
    render(<DataSyncStatus loading={false} error="" lastSyncedAt={new Date('2026-06-18T06:32:00Z')} onRetry={vi.fn()} />)

    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent(/数据读取 .*\d{2}:\d{2}/)
    expect(screen.queryByRole('button', { name: '重新读取当前数据' })).not.toBeInTheDocument()
  })

  it('only shows the retry action when sync fails', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(<DataSyncStatus loading={false} error="仓库库存读取失败" lastSyncedAt={null} onRetry={onRetry} />)

    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取失败')
    await user.click(screen.getByRole('button', { name: '重新读取当前数据' }))

    expect(onRetry).toHaveBeenCalledTimes(1)
  })
  it('keeps the visible timestamp and uses the refreshing icon while reading again', () => {
    const at = new Date('2026-06-18T06:32:00Z')
    const props = { error: '', lastSyncedAt: at, onRetry: vi.fn() }
    const { rerender } = render(<DataSyncStatus {...props} loading={false} />)
    const value = document.querySelector('.trada-sync-status-readout > span:last-child')!
    const text = value.textContent
    rerender(<DataSyncStatus {...props} loading />)
    expect(value.textContent).toBe(text)
    expect(document.querySelector('.stoka-data-source-label')).toHaveTextContent('后端读取中')
    expect(document.querySelector('.data-sync-status__icon .lucide-refresh-cw')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveClass('data-sync-status--loading')
  })

})
