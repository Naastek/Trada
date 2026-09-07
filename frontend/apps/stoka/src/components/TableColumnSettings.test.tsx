// @vitest-environment jsdom
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { TableColumnSettings, type TableColumnSettingsState } from './TableSystem'

describe('TableColumnSettings', () => {
  const columns = [
    { key: 'warehouse', label: '仓库', group: '身份', required: true, pinned: true, pixelWidth: 152 },
    { key: 'product', label: '产品', group: '身份', required: true, pinned: true, pixelWidth: 152 },
    { key: 'demand', label: '订单需求', group: '日期 2026-09-07', pixelWidth: 120 },
  ]

  it('keeps required identity columns visible while applying group visibility, width and reset controls', async () => {
    const user = userEvent.setup()
    function Host() {
      const [value, setValue] = useState<TableColumnSettingsState>({
        order: ['warehouse', 'product', 'demand'],
        columns: { demand: { visible: true, pixelWidth: 120 } },
      })
      return <TableColumnSettings columns={columns} open onChange={setValue} onClose={() => undefined} value={value} />
    }

    render(<Host />)
    const warehouse = screen.getByRole('checkbox', { name: '显示仓库' })
    expect(warehouse).toBeDisabled()
    expect(warehouse).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('checkbox', { name: '显示日期 2026-09-07字段组' }))
    expect(screen.getByRole('checkbox', { name: '显示订单需求' })).toHaveAttribute('aria-checked', 'false')

    const width = screen.getByRole('spinbutton', { name: '订单需求列宽' })
    expect(width.closest('.field')).toBeInTheDocument()
    fireEvent.change(width, { target: { value: '180' } })
    expect(width).toHaveValue(180)

    await user.click(screen.getByRole('button', { name: '恢复完整默认列' }))
    expect(screen.getByRole('checkbox', { name: '显示订单需求' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('spinbutton', { name: '订单需求列宽' })).toHaveValue(120)
  })
})
