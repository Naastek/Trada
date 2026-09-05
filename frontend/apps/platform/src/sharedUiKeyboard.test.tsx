// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { DateInput } from '@trada/ui/form'
import { HelpTip, Modal, Panel } from '@trada/ui/surfaces'

describe('shared portal control keyboard behavior', () => {
  it('keeps HelpTip hidden until hover, focus, or tap, then supports hoverable text, Escape, and touch dismissal', () => {
    vi.useFakeTimers()
    try {
      render(
        <>
          <button type="button">面板外控件</button>
          <HelpTip content="保存前核对当前口径。" label="库存说明" />
        </>,
      )

      const trigger = screen.getByRole('button', { name: '库存说明' })
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

      fireEvent.pointerEnter(trigger)
      const tooltip = screen.getByRole('tooltip')
      expect(tooltip).toHaveTextContent('保存前核对当前口径。')
      expect(tooltip.closest('.trada-floating-layer')?.parentElement).toBe(document.body)

      fireEvent.pointerLeave(trigger)
      fireEvent.pointerEnter(tooltip)
      act(() => vi.advanceTimersByTime(150))
      expect(tooltip).toBeInTheDocument()

      trigger.focus()
      fireEvent.pointerLeave(trigger)
      act(() => vi.advanceTimersByTime(150))
      expect(tooltip).toBeInTheDocument()
      fireEvent.blur(trigger)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

      fireEvent.focus(trigger)
      fireEvent.keyDown(trigger, { key: 'Escape' })
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
      expect(trigger).toHaveAttribute('aria-expanded', 'false')

      fireEvent.click(trigger)
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      fireEvent.pointerDown(screen.getByRole('button', { name: '面板外控件' }))
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses a viewport-safe body portal for panel hints and keeps dynamic panel status visible', async () => {
    const originalInnerWidth = window.innerWidth
    const originalInnerHeight = window.innerHeight
    let rectSpy: ReturnType<typeof vi.spyOn> | undefined
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
    try {
      render(
        <Panel hint="已保存 3 条" title="库存概览" titleHint="展示当前库存和在途数量。">
          <p>面板内容</p>
        </Panel>,
      )

      expect(screen.getByText('已保存 3 条')).toBeVisible()
      const trigger = screen.getByRole('button', { name: '库存概览说明' })
      rectSpy = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
        bottom: 764,
        height: 24,
        left: 306,
        right: 320,
        top: 740,
        width: 14,
        x: 306,
        y: 740,
        toJSON: () => ({}),
      })
      fireEvent.focus(trigger)

      const tooltip = await screen.findByRole('tooltip')
      const floatingLayer = tooltip.closest<HTMLElement>('.trada-floating-layer')
      expect(floatingLayer?.parentElement).toBe(document.body)
      expect(floatingLayer).toHaveAttribute('data-placement', 'top')
      expect(floatingLayer).toHaveStyle({ left: '28px', top: '612px' })
    } finally {
      rectSpy?.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
    }
  })

  it('dismisses HelpTip Escape before it reaches the containing Modal', async () => {
    const onClose = vi.fn()
    render(
      <Modal open title="帮助弹窗" onClose={onClose}>
        <HelpTip content="这段说明只解释当前字段。" label="字段说明" />
      </Modal>,
    )

    const dialog = screen.getByRole('dialog', { name: '帮助弹窗' })
    const trigger = within(dialog).getByRole('button', { name: '字段说明' })
    await userEvent.click(trigger)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '帮助弹窗' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('cleans up HelpTip document and viewport listeners after it unmounts', () => {
    const removeListener = vi.spyOn(document, 'removeEventListener')
    const removeWindowListener = vi.spyOn(window, 'removeEventListener')
    const view = render(<HelpTip content="简短说明。" label="清理说明" />)

    fireEvent.focus(screen.getByRole('button', { name: '清理说明' }))
    view.unmount()

    expect(removeListener).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
    expect(removeListener).toHaveBeenCalledWith('keydown', expect.any(Function), true)
    expect(removeWindowListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(removeWindowListener).toHaveBeenCalledWith('scroll', expect.any(Function), true)
    removeListener.mockRestore()
    removeWindowListener.mockRestore()
  })

  it('moves ChoiceSelect focus into the selected option and returns through Escape and Tab', async () => {
    const user = userEvent.setup()

    function Host() {
      const [selectedValues, setSelectedValues] = useState(['beta'])
      return (
        <>
          <button type="button">前一个控件</button>
          <ChoiceSelectControl
            label="客户"
            selectedValues={selectedValues}
            onSelectedValuesChange={setSelectedValues}
            options={[
              { value: 'alpha', label: 'Alpha' },
              { value: 'beta', label: 'Beta' },
              { value: 'gamma', label: 'Gamma' },
            ]}
          />
          <button type="button">后一个控件</button>
        </>
      )
    }

    render(<Host />)

    const trigger = screen.getByRole('combobox', { name: '选择客户' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    const menu = screen.getByRole('group', { name: '客户选项' })
    const popup = screen.getByRole('dialog', { name: '客户选择器' })
    expect(trigger).toHaveAttribute('aria-controls', popup.id)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(menu).getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(menu).queryByRole('option', { name: '全部' })).not.toBeInTheDocument()
    const selected = within(menu).getByRole('option', { name: 'Beta' })
    const nextOption = within(menu).getByRole('option', { name: 'Gamma' })

    await waitFor(() => expect(selected).toHaveFocus())
    await user.keyboard('{ArrowDown}')
    expect(nextOption).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(selected).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: '客户选项' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    await user.click(trigger)
    await waitFor(() => expect(within(screen.getByRole('group', { name: '客户选项' })).getByRole('option', { name: 'Beta' })).toHaveFocus())
    await user.tab()

    expect(screen.queryByRole('group', { name: '客户选项' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '后一个控件' })).toHaveFocus()
  })

  it('reaches and activates the ChoiceSelect multi-select toggle without leaving its modal', async () => {
    const user = userEvent.setup()

    function Host() {
      const [selectedValues, setSelectedValues] = useState<string[]>([])
      return (
        <Modal open title="多选模态框" onClose={() => undefined}>
          <ChoiceSelectControl
            allowMultiSelect
            label="客户"
            selectedValues={selectedValues}
            onSelectedValuesChange={setSelectedValues}
            options={[
              { value: 'alpha', label: 'Alpha' },
              { value: 'beta', label: 'Beta' },
            ]}
          />
          <button type="button">模态框后一个控件</button>
        </Modal>
      )
    }

    render(<Host />)

    const dialog = screen.getByRole('dialog', { name: '多选模态框' })
    const trigger = within(dialog).getByRole('combobox', { name: '选择客户' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    const popup = screen.getByRole('dialog', { name: '客户选择器' })
    expect(trigger).toHaveAttribute('aria-controls', popup.id)
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    await waitFor(() => expect(screen.getByRole('button', { name: '全部' })).toHaveFocus())

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: '启用客户多选' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: '客户选择器' })).toHaveAttribute('id', popup.id)
    expect(trigger).toHaveAttribute('aria-controls', popup.id)

    await user.keyboard('{ArrowDown}')
    const alpha = screen.getByRole('checkbox', { name: '选择客户 Alpha' })
    expect(alpha).toHaveFocus()
    await user.keyboard(' ')
    await user.keyboard('{ArrowDown}')
    const beta = screen.getByRole('checkbox', { name: '选择客户 Beta' })
    expect(beta).toHaveFocus()
    await user.keyboard(' ')
    expect(trigger).toHaveTextContent('已选 2 项')

    await user.tab()
    expect(screen.queryByRole('group', { name: '客户选项' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '模态框后一个控件' })).toHaveFocus()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('moves DateInput focus into the selected day and supports grid arrows, Escape, and Tab', async () => {
    const user = userEvent.setup()

    function Host() {
      const [value, setValue] = useState('2026-07-10')
      return (
        <>
          <button type="button">日期前控件</button>
          <DateInput ariaLabel="发运日期" value={value} onChange={setValue} />
          <button type="button">日期后控件</button>
        </>
      )
    }

    render(<Host />)

    const input = screen.getByRole('textbox', { name: '发运日期' })
    await user.click(input)
    const calendar = screen.getByRole('dialog', { name: '发运日期日期选择' })
    expect(input).toHaveFocus()
    await user.clear(input)
    await user.type(input, '2026/07/10')
    expect(input).toHaveValue('2026-07-10')

    await user.keyboard('{ArrowDown}')
    const selectedDay = within(calendar).getByRole('button', { name: '选择 2026-07-10' })

    await waitFor(() => expect(selectedDay).toHaveFocus())
    const previousMonth = within(calendar).getByRole('button', { name: '上一月' })
    const nextMonth = within(calendar).getByRole('button', { name: '下一月' })
    expect(previousMonth).toHaveAttribute('aria-keyshortcuts', 'PageUp')
    expect(nextMonth).toHaveAttribute('aria-keyshortcuts', 'PageDown')

    await user.tab({ shift: true })
    expect(nextMonth).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(within(calendar).getByText('2026 年 8 月')).toBeInTheDocument()
    await user.tab({ shift: true })
    expect(previousMonth).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(within(calendar).getByText('2026 年 7 月')).toBeInTheDocument()
    await user.tab()
    expect(nextMonth).toHaveFocus()
    await user.tab()
    await waitFor(() => expect(within(calendar).getByRole('button', { name: '选择 2026-07-10' })).toHaveFocus())

    await user.keyboard('{PageDown}')
    await waitFor(() => expect(within(calendar).getByRole('button', { name: '选择 2026-08-10' })).toHaveFocus())
    expect(within(calendar).getByText('2026 年 8 月')).toBeInTheDocument()
    await user.keyboard('{PageUp}')
    await waitFor(() => expect(within(calendar).getByRole('button', { name: '选择 2026-07-10' })).toHaveFocus())
    await user.keyboard('{ArrowRight}')
    expect(within(calendar).getByRole('button', { name: '选择 2026-07-11' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(within(calendar).getByRole('button', { name: '选择 2026-07-18' })).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '发运日期日期选择' })).not.toBeInTheDocument()
    expect(input).toHaveFocus()

    await user.click(input)
    expect(input).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(screen.getByRole('button', { name: '选择 2026-07-10' })).toHaveFocus())
    await user.tab()

    expect(screen.queryByRole('dialog', { name: '发运日期日期选择' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '日期后控件' })).toHaveFocus()

    await user.click(input)
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(screen.getByRole('button', { name: '选择 2026-07-10' })).toHaveFocus())
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '下一月' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '上一月' })).toHaveFocus()
    await user.tab({ shift: true })

    expect(screen.queryByRole('dialog', { name: '发运日期日期选择' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '日期前控件' })).toHaveFocus()
  })

  it('keeps portal Tab navigation inside the nearest modal focus scope', async () => {
    const user = userEvent.setup()

    function ChoiceModalHost() {
      const [selectedValues, setSelectedValues] = useState(['alpha'])
      return (
        <>
          <Modal open title="下拉模态框" onClose={() => undefined}>
            <button type="button">模态框首项</button>
            <ChoiceSelectControl
              label="模态客户"
              selectedValues={selectedValues}
              onSelectedValuesChange={setSelectedValues}
              options={[{ value: 'alpha', label: 'Alpha' }]}
            />
          </Modal>
          <button type="button">模态框后的页面控件</button>
        </>
      )
    }

    const choiceRender = render(<ChoiceModalHost />)
    const choiceDialog = screen.getByRole('dialog', { name: '下拉模态框' })
    await user.click(within(choiceDialog).getByRole('combobox', { name: '选择模态客户' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Alpha' })).toHaveFocus())
    await user.tab()

    expect(within(choiceDialog).getByRole('button', { name: '关闭弹窗' })).toHaveFocus()
    expect(screen.getByRole('button', { name: '模态框后的页面控件' })).not.toHaveFocus()
    choiceRender.unmount()

    function DateModalHost() {
      const [value, setValue] = useState('2026-07-10')
      return (
        <>
          <button type="button">模态框前的页面控件</button>
          <Modal hideCloseButton open title="日期模态框" onClose={() => undefined}>
            <DateInput ariaLabel="模态日期" value={value} onChange={setValue} />
            <button type="button">模态框末项</button>
          </Modal>
        </>
      )
    }

    render(<DateModalHost />)
    const dateDialog = screen.getByRole('dialog', { name: '日期模态框' })
    const dateInput = within(dateDialog).getByRole('textbox', { name: '模态日期' })
    await user.click(dateInput)
    expect(dateInput).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(screen.getByRole('button', { name: '选择 2026-07-10' })).toHaveFocus())
    await user.tab({ shift: true })

    expect(screen.getByRole('button', { name: '下一月' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '上一月' })).toHaveFocus()
    await user.tab({ shift: true })

    expect(within(dateDialog).getByRole('button', { name: '模态框末项' })).toHaveFocus()
    expect(screen.getByRole('button', { name: '模态框前的页面控件' })).not.toHaveFocus()
  })
})
