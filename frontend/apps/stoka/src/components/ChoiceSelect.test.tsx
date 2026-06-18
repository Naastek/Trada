// @vitest-environment jsdom
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'

describe('ChoiceSelectField', () => {
  it('starts as a single-select menu and enables multi-select from the first row action', async () => {
    const user = userEvent.setup()

    function Host() {
      const [selectedValues, setSelectedValues] = useState<string[]>([])
      return (
        <ChoiceSelectField
          label="客户"
          selectedValues={selectedValues}
          onSelectedValuesChange={setSelectedValues}
          options={[
            { value: 'CUST-001', label: '塔斯汀' },
            { value: 'CUST-002', label: '正新鸡排' },
          ]}
          allLabel="全部客户"
          allowMultiSelect
        />
      )
    }

    render(<Host />)

    await user.click(screen.getByRole('button', { name: '选择客户' }))

    const menu = screen.getByRole('group', { name: '客户选项' })
    expect(within(menu).getByRole('option', { name: '全部客户' })).toHaveAttribute('aria-selected', 'true')
    expect(within(menu).queryByRole('checkbox', { name: '选择客户 塔斯汀' })).not.toBeInTheDocument()

    const multiToggle = within(menu).getByRole('button', { name: '启用客户多选' })
    expect(multiToggle).toHaveTextContent('多选')

    await user.click(multiToggle)

    expect(within(menu).getByRole('checkbox', { name: '选择客户 塔斯汀' })).toBeInTheDocument()
    await user.click(within(menu).getByRole('checkbox', { name: '选择客户 塔斯汀' }))
    await user.click(within(menu).getByRole('checkbox', { name: '选择客户 正新鸡排' }))

    expect(screen.getByRole('button', { name: '选择客户' })).toHaveTextContent('已选 2 项')
  })
})
