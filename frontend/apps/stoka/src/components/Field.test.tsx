// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { DateInput, Field } from '@trada/ui/form'

describe('DateInput', () => {
  it('renders as a native date picker and keeps ISO date values', async () => {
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
    expect(input).toHaveAttribute('type', 'date')
    expect(input).not.toHaveAttribute('pattern')
    expect(input).toHaveValue('2026-06-01')

    await user.clear(input)
    await user.type(input, '2026-06-10')

    expect(handleChange).toHaveBeenLastCalledWith('2026-06-10')
  })
})

describe('Field date input', () => {
  it('uses the native date picker for date fields', () => {
    render(<Field label="计划结束" type="date" value="2026-06-30" onChange={vi.fn()} />)

    expect(screen.getByLabelText('计划结束')).toHaveAttribute('type', 'date')
  })
})
