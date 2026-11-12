import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SelectField } from '@trada/ui/form'

afterEach(cleanup)
it('未选提示仍显示，但菜单不能提交空共同资料', () => {
  const onChange = vi.fn()
  render(<SelectField label="客户" value="" onChange={onChange} showEmptyOption={false}
    options={[{ value: '', label: '请选择' }, { value: 'customer-1', label: '示例客户' }]} />)
  fireEvent.click(screen.getByRole('combobox', { name: '选择客户' }))
  expect(screen.queryByRole('button', { name: '请选择' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: '示例客户' }))
  expect(onChange).toHaveBeenCalledWith('customer-1')
})
