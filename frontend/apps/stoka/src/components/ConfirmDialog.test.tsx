// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'

describe('ConfirmDialog', () => {
  it('requires explicit confirmation text before dangerous actions', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()

    render(
      <ConfirmDialog
        open
        title="确认撤销出库"
        message="撤销后会把库存数字加回。"
        impact={['库存 +12 吨', 'actual_pickup 标记为 cancelled']}
        requiredText="确认"
        confirmLabel="撤销出库"
        onConfirm={onConfirm}
        onCancel={() => undefined}
      />,
    )

    const confirmButton = screen.getByRole('button', { name: '撤销出库' })
    expect(confirmButton).toBeDisabled()
    expect(screen.getByText('库存 +12 吨')).toBeInTheDocument()

    await user.type(screen.getByLabelText('输入"确认"后确认'), '确认')
    expect(confirmButton).toBeEnabled()
    await user.click(confirmButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
