// @vitest-environment jsdom
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChoiceSelectField, ChoiceSelectMenu } from '@trada/ui/choiceSelect'
import { Modal } from '@trada/ui/surfaces'

describe('ChoiceSelectField', () => {
  it('navigates the directly rendered table filter menu with the same keyboard contract', async () => {
    const user = userEvent.setup()
    render(<ChoiceSelectMenu label="仓库" selectedValues={[]} onSelectedValuesChange={() => undefined} options={Array.from({ length: 20 }, (_, index) => ({ value: String(index), label: `仓库 ${index}` }))} sortOptions={false} />)
    await user.click(screen.getByRole('searchbox', { name: '搜索仓库' }))
    await user.keyboard('{ArrowDown}{End}')
    expect(screen.getByRole('option', { name: '仓库 19' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('button', { name: '全部' })).toHaveFocus()
  })

  it('keeps search clear and option navigation reachable by keyboard', async () => {
    const user = userEvent.setup()
    render(<><ChoiceSelectField label="客户" selectedValues={[]} onSelectedValuesChange={() => undefined} options={Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: `客户 ${index}` }))} /><input aria-label="下一字段" /></>)
    await user.click(screen.getByRole('combobox', { name: '选择客户' }))
    await user.type(screen.getByRole('searchbox', { name: '搜索客户' }), '客户')
    await user.tab()
    expect(screen.getByRole('button', { name: '清除搜索客户' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: '全部' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '清除搜索客户' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('searchbox', { name: '搜索客户' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    await user.tab()
    expect(screen.getByRole('textbox', { name: '下一字段' })).toHaveFocus()
  })

  it('retains search after refreshed options shrink and does not close a parent dialog during composition', async () => {
    const user = userEvent.setup()
    const options = Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: `客户 ${index}` }))
    function Host({ rows }: { rows: typeof options }) {
      const [open, setOpen] = useState(true)
      return <Modal open={open} title="编辑客户" onClose={() => setOpen(false)}><ChoiceSelectField label="客户" selectedValues={[]} onSelectedValuesChange={() => undefined} options={rows} /></Modal>
    }
    const view = render(<Host rows={options} />)
    await user.click(screen.getByRole('combobox', { name: '选择客户' }))
    await user.type(screen.getByRole('searchbox', { name: '搜索客户' }), '不存在')
    view.rerender(<Host rows={options.slice(0, 2)} />)
    const search = screen.getByRole('searchbox', { name: '搜索客户' })
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('dialog', { name: '编辑客户' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '客户选择器' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清除搜索客户' }))
    expect(search).toHaveFocus()
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('searches long option lists without changing the business order or hidden selections', async () => {
    const user = userEvent.setup()
    const options = Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: `客户 ${index + 1}` }))
    function Host() {
      const [selectedValues, setSelectedValues] = useState(['0', '11'])
      return <ChoiceSelectField label="客户" selectedValues={selectedValues} onSelectedValuesChange={setSelectedValues} options={options} allowMultiSelect sortOptions={false} />
    }
    render(<Host />)
    await user.click(screen.getByRole('combobox', { name: '选择客户' }))
    const search = screen.getByRole('searchbox', { name: '搜索客户' })
    expect(search).toHaveFocus()
    await user.type(search, '客户 2')
    expect(screen.queryByRole('checkbox', { name: '选择客户 客户 1' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: '选择客户 客户 2' }))
    expect(screen.getByRole('combobox', { name: '选择客户' })).toHaveTextContent('已选 3 项')
    await user.click(screen.getByRole('button', { name: '清除搜索客户' }))
    const checks = screen.getAllByRole('checkbox')
    expect(checks.map(item => item.textContent)).toEqual(options.map(item => item.label))
    expect(screen.getByRole('checkbox', { name: '选择客户 客户 1' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('checkbox', { name: '选择客户 客户 12' })).toHaveAttribute('aria-checked', 'true')
    expect(document.querySelector('.choice-select-menu__options')).not.toHaveClass('trada-scroll-area__viewport')
    expect(document.querySelector('.choice-select-popover > .trada-floating-surface__viewport')).toHaveClass('trada-scroll-area__viewport')
  })

  it('keeps search editing keys and provides a truthful empty result', async () => {
    const user = userEvent.setup()
    render(<ChoiceSelectField label="品名" selectedValues={[]} onSelectedValuesChange={() => undefined} options={Array.from({ length: 10 }, (_, index) => ({ value: String(index), label: `品名 ${index}` }))} />)
    await user.click(screen.getByRole('combobox', { name: '选择品名' }))
    const search = screen.getByRole('searchbox', { name: '搜索品名' })
    await user.type(search, '不存在')
    await user.keyboard('{Home}{End}')
    expect(search).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配选项')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('combobox', { name: '选择品名' })).toHaveFocus()
  })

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

    await user.click(screen.getByRole('combobox', { name: '选择客户' }))

    const menu = screen.getByRole('group', { name: '客户选项' })
    expect(within(menu).getByRole('button', { name: '全部客户' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(menu).queryByRole('option', { name: '全部客户' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('checkbox', { name: '选择客户 塔斯汀' })).not.toBeInTheDocument()

    const multiToggle = within(menu).getByRole('button', { name: '启用客户多选' })
    expect(multiToggle).toHaveTextContent('多选')

    await user.click(multiToggle)

    expect(within(menu).getByRole('checkbox', { name: '选择客户 塔斯汀' })).toBeInTheDocument()
    await user.click(within(menu).getByRole('checkbox', { name: '选择客户 塔斯汀' }))
    await user.click(within(menu).getByRole('checkbox', { name: '选择客户 正新鸡排' }))

    expect(screen.getByRole('combobox', { name: '选择客户' })).toHaveTextContent('已选 2 项')
  })

  it('participates in native required validation and restores validity after selection', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())

    function Host() {
      const [selectedValues, setSelectedValues] = useState<string[]>([])
      return (
        <form aria-label="必填选择表单" onSubmit={onSubmit}>
          <ChoiceSelectField
            label="目标仓库"
            required
            selectedValues={selectedValues}
            onSelectedValuesChange={setSelectedValues}
            options={[{ value: 'WH-001', label: '上海仓' }]}
          />
          <button type="submit">保存船期</button>
        </form>
      )
    }

    render(<Host />)

    const form = screen.getByRole('form', { name: '必填选择表单' }) as HTMLFormElement
    const trigger = screen.getByRole('combobox', { name: '选择目标仓库' })
    expect(trigger).toHaveAttribute('aria-required', 'true')
    expect(form.checkValidity()).toBe(false)

    await user.click(screen.getByRole('button', { name: '保存船期' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-invalid', 'true')

    await user.click(trigger)
    await user.click(screen.getByRole('option', { name: '上海仓' }))

    expect(form.checkValidity()).toBe(true)
    expect(trigger).not.toHaveAttribute('aria-invalid')
    await user.click(screen.getByRole('button', { name: '保存船期' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('renders the dropdown in the document layer so surrounding panels cannot clip it', async () => {
    const user = userEvent.setup()

    render(
      <div data-testid="clipped-panel" style={{ height: 36, overflow: 'hidden', position: 'relative' }}>
        <ChoiceSelectField
          label="SKU"
          selectedValues={['SKU-001']}
          onSelectedValuesChange={() => undefined}
          options={[
            { value: 'SKU-001', label: '土维艺起酥油' },
            { value: 'SKU-002', label: '稀奶油' },
          ]}
          allLabel="全部 SKU"
        />
      </div>,
    )

    const trigger = screen.getByRole('combobox', { name: '选择SKU' })
    trigger.getBoundingClientRect = () => ({
      bottom: 136,
      height: 36,
      left: 24,
      right: 204,
      top: 100,
      width: 180,
      x: 24,
      y: 100,
      toJSON: () => undefined,
    })

    await user.click(trigger)

    const clippedPanel = screen.getByTestId('clipped-panel')
    const popover = document.querySelector<HTMLElement>('.choice-select-popover')
    expect(popover).toBeInstanceOf(HTMLElement)
    const menu = popover?.querySelector<HTMLElement>('.choice-select-menu')
    const layer = popover?.parentElement
    expect(layer).toHaveClass('trada-floating-layer')
    expect(clippedPanel.querySelector('.choice-select-popover')).not.toBeInTheDocument()
    expect(layer?.parentElement).toBe(document.body)
    expect(layer).toHaveStyle({
      left: '24px',
      minWidth: '180px',
      position: 'fixed',
      top: '144px',
      width: 'fit-content',
    })
    expect(menu).toHaveAttribute('aria-label', 'SKU选项')
  })

  it('preserves business ordering and wraps long operational labels when requested', async () => {
    const user = userEvent.setup()

    render(
      <ChoiceSelectField
        label="关联审批"
        selectedValues={[]}
        onSelectedValuesChange={() => undefined}
        options={[
          { value: 'newest', label: '出差事由：客户项目现场沟通 · 出差行程：上海、深圳、2026-07-25' },
          { value: 'older', label: '出差事由：季度复盘 · 出差行程：北京、上海、2026-07-20' },
        ]}
        sortOptions={false}
        wrapOptionLabels
      />,
    )

    const trigger = screen.getByRole('combobox', { name: '选择关联审批' })
    expect(trigger.closest('.choice-select')).toHaveClass('choice-select--wrap-labels')
    await user.click(trigger)

    const options = screen.getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      '出差事由：客户项目现场沟通 · 出差行程：上海、深圳、2026-07-25',
      '出差事由：季度复盘 · 出差行程：北京、上海、2026-07-20',
    ])
    expect(options[0]).toHaveClass('choice-select-option')
    expect(screen.getByRole('group', { name: '关联审批选项' })).toHaveClass('choice-select-menu--wrap-labels')
  })

  it('skips a disabled selected option when assigning initial keyboard focus', async () => {
    const user = userEvent.setup()

    render(
      <ChoiceSelectField
        label="Trada 用户"
        selectedValues={['disabled-user']}
        onSelectedValuesChange={() => undefined}
        options={[
          { value: 'disabled-user', label: '已停用用户', disabled: true },
          { value: 'active-user', label: '可用用户' },
        ]}
        sortOptions={false}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: '选择Trada 用户' }))

    expect(screen.getByRole('option', { name: '已停用用户' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '全部' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: '可用用户' })).toHaveFocus()
  })
})
