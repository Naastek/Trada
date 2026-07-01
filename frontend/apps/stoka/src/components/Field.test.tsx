// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { DateInput, Field } from '@trada/ui/form'

describe('DateInput', () => {
  it('renders as an app-owned calendar input and keeps ISO date values', async () => {
    const user = userEvent.setup()
    const handleChange = vi.fn()

    function DateInputHarness() {
      const [value, setValue] = useState('2026-06-01')
      return <DateInput ariaLabel="计划开始" value={value} onChange={(nextValue) => {
        handleChange(nextValue)
        setValue(nextValue)
      }} />
    }

    render(<DateInputHarness />)

    const input = screen.getByLabelText('计划开始')
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    expect(input).toHaveValue('2026-06-01')

    await user.click(input)
    expect(await screen.findByRole('dialog', { name: '计划开始日期选择' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '选择 2026-06-10' }))

    expect(handleChange).toHaveBeenLastCalledWith('2026-06-10')
    expect(input).toHaveValue('2026-06-10')

    await user.clear(input)
    await user.type(input, '2026/06/11')

    expect(handleChange).toHaveBeenLastCalledWith('2026-06-11')
  })
})

describe('Field date input', () => {
  it('uses the shared app date picker for date fields', async () => {
    const user = userEvent.setup()
    render(<Field label="计划结束" type="date" value="2026-06-30" onChange={vi.fn()} />)

    const input = screen.getByLabelText('计划结束')
    expect(input).toHaveAttribute('type', 'text')
    await user.click(input)
    expect(await screen.findByRole('dialog', { name: '计划结束日期选择' })).toBeInTheDocument()
  })
})
