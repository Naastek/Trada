import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RadioGroup } from '@trada/ui/radio'

afterEach(cleanup)

it('keeps grouped choices in one keyboard sequence, skipping disabled options and empty groups', () => {
  function Example() {
    const [value, setValue] = useState('a')
    return <RadioGroup ariaLabel="软件" value={value} onChange={setValue}
      options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B', disabled: true }, { value: 'c', label: 'C' }]}
      groups={[{ key: 'tools', label: '工具', values: ['a', 'b'] }, { key: 'empty', label: '空分类', values: [] }, { key: 'services', label: '服务', values: ['c'] }]} />
  }
  render(<Example />)
  expect(screen.getAllByRole('radiogroup')).toHaveLength(1)
  expect(screen.queryByRole('group', { name: '空分类' })).not.toBeInTheDocument()
  expect(within(screen.getByRole('group', { name: '工具' })).getAllByRole('radio')).toHaveLength(2)
  fireEvent.keyDown(screen.getByRole('radio', { name: 'A' }), { key: 'ArrowDown' })
  expect(screen.getByRole('radio', { name: 'C' })).toHaveFocus()
  expect(screen.getByRole('radio', { name: 'C' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getAllByRole('radio').filter(node => node.tabIndex === 0)).toHaveLength(1)
  fireEvent.keyDown(screen.getByRole('radio', { name: 'C' }), { key: 'Home' })
  expect(screen.getByRole('radio', { name: 'A' })).toHaveFocus()
  fireEvent.keyDown(screen.getByRole('radio', { name: 'A' }), { key: 'End' })
  expect(screen.getByRole('radio', { name: 'C' })).toHaveFocus()
})

it('does not hide or duplicate options when presentation groups are incomplete', () => {
  render(<RadioGroup ariaLabel="软件" value="a" onChange={() => undefined}
    options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]}
    groups={[{ key: 'first', label: '第一组', values: ['a', 'missing'] }, { key: 'repeat', label: '重复组', values: ['a'] }]} />)
  expect(screen.getAllByRole('radio')).toHaveLength(2)
  expect(screen.getByRole('radio', { name: 'B' })).toBeVisible()
  expect(screen.queryByRole('group', { name: '重复组' })).not.toBeInTheDocument()
})
