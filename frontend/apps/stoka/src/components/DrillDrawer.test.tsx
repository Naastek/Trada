import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { DrillDrawer } from './DrillDrawer'

function Harness() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>打开业务明细</button>
      <DrillDrawer open={open} title="业务明细" onClose={() => setOpen(false)}>
        <button type="button">抽屉操作</button>
      </DrillDrawer>
    </>
  )
}

describe('DrillDrawer', () => {
  it('focuses and contains keyboard navigation, closes on Escape, and restores its opener', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const opener = screen.getByRole('button', { name: '打开业务明细' })
    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: '业务明细' })
    const close = within(dialog).getByRole('button', { name: '关闭' })
    const action = within(dialog).getByRole('button', { name: '抽屉操作' })
    expect(close).toHaveFocus()

    await user.tab()
    expect(action).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '业务明细' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('restores focus when the scrim dismisses the drawer', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const opener = screen.getByRole('button', { name: '打开业务明细' })
    await user.click(opener)
    await user.click(within(screen.getByRole('dialog', { name: '业务明细' })).getByRole('button', { name: '关闭明细' }))

    expect(screen.queryByRole('dialog', { name: '业务明细' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })
})
