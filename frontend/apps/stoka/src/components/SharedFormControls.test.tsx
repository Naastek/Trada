// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { CheckboxField, SearchField } from '@trada/ui/form'

describe('shared search and ordinary checkbox controls', () => {
  it('keeps a labelled native searchbox controlled through onValueChange', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()

    function SearchHarness() {
      const [value, setValue] = useState('')
      return <SearchField ariaLabel="搜索客户" placeholder="搜索客户" value={value} onValueChange={(nextValue) => {
        onValueChange(nextValue)
        setValue(nextValue)
      }} />
    }

    render(<SearchHarness />)

    const searchbox = screen.getByRole('searchbox', { name: '搜索客户' })
    const searchField = searchbox.closest('label')
    expect(searchbox).toHaveAttribute('type', 'search')
    expect(searchField).toHaveClass('trada-search-field')
    searchbox.focus()
    expect(searchbox).toHaveFocus()
    await user.type(searchbox, '正新')
    expect(onValueChange).toHaveBeenLastCalledWith('正新')
    expect(searchbox).toHaveValue('正新')
  })

  it('associates ordinary checkbox labels and descriptions while keeping native focus behavior', async () => {
    const user = userEvent.setup()
    const onCheckedChange = vi.fn()
    render(
      <CheckboxField
        checked={false}
        description="启用后展示补充说明。"
        label="显示说明"
        onCheckedChange={onCheckedChange}
      />,
    )

    const checkbox = screen.getByRole('checkbox', { name: '显示说明' })
    expect(checkbox.closest('label')).toHaveClass('checkbox-field')
    expect(checkbox).toHaveAccessibleDescription('启用后展示补充说明。')
    checkbox.focus()
    expect(checkbox).toHaveFocus()
    await user.click(checkbox)
    expect(onCheckedChange).toHaveBeenLastCalledWith(true)
  })

  it('makes disabled shared controls native non-interactive and non-focusable', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    const onCheckedChange = vi.fn()
    render(<>
      <SearchField ariaLabel="搜索客户" disabled value="" onValueChange={onValueChange} />
      <CheckboxField checked={false} disabled label="普通选项" onCheckedChange={onCheckedChange} />
    </>)

    const searchbox = screen.getByRole('searchbox', { name: '搜索客户' })
    const checkbox = screen.getByRole('checkbox', { name: '普通选项' })
    expect(searchbox).toBeDisabled()
    expect(checkbox).toBeDisabled()
    expect(searchbox.closest('label')).toHaveClass('trada-search-field--disabled')
    expect(checkbox.closest('label')).toHaveClass('checkbox-field--disabled')

    searchbox.focus()
    expect(searchbox).not.toHaveFocus()
    checkbox.focus()
    expect(checkbox).not.toHaveFocus()
    await user.click(searchbox)
    await user.keyboard('不可输入')
    await user.click(checkbox)
    expect(onValueChange).not.toHaveBeenCalled()
    expect(onCheckedChange).not.toHaveBeenCalled()
  })
})
