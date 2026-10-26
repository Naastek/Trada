// @vitest-environment jsdom
import { createRef, useState } from 'react'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ScrollArea } from '@trada/ui/scrollArea'
import { TextAreaControl, TextAreaField } from '@trada/ui/form'

describe('shared textarea scrolling', () => {
  it('keeps scrollbar clicks out of clickable document or record surfaces', () => {
    const click = vi.fn()
    const view = render(<div onClick={click}><ScrollArea><span>资料</span></ScrollArea></div>)
    fireEvent.click(view.container.querySelector('.trada-scroll-area__track')!)
    expect(click).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('资料'))
    expect(click).toHaveBeenCalledOnce()
  })

  it('prevents a scrollbar track from taking focus away from the textarea', () => {
    const view = render(<TextAreaControl aria-label="长说明" defaultValue="第一行\n第二行" />)
    const input = screen.getByRole('textbox', { name: '长说明' })
    input.focus()
    const track = view.container.querySelector('.trada-scroll-area__track--vertical')!
    const event = createEvent.pointerDown(track, { bubbles: true, cancelable: true })
    fireEvent(track, event)
    expect(event.defaultPrevented).toBe(true)
    expect(input).toHaveFocus()
  })

  it('keeps the real textarea ref, selection, editing and blur callbacks', async () => {
    const user = userEvent.setup()
    const ref = createRef<HTMLTextAreaElement>()
    const blur = vi.fn()
    function Editor() {
      const [value, setValue] = useState('第一行\n第二行')
      return <><TextAreaControl aria-label="资料原文" ref={ref} rows={3} value={value} onBlur={blur} onChange={event => setValue(event.target.value)} /><button>下一字段</button></>
    }
    render(<Editor />)
    const input = screen.getByRole('textbox', { name: '资料原文' })
    expect(ref.current).toBe(input)
    expect(input).toHaveClass('trada-scroll-area__viewport')
    expect(input.closest('.trada-scroll-area')).not.toBeNull()
    await user.click(input)
    await user.keyboard('{Control>}{End}{/Control}{Enter}第三行')
    expect(input).toHaveValue('第一行\n第二行\n第三行')
    expect(ref.current?.selectionStart).toBe(ref.current?.value.length)
    await user.tab()
    expect(blur).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: '下一字段' })).toHaveFocus()
  })

  it('preserves required, readonly and field error relationships', () => {
    render(<TextAreaField label="业务说明" value="原文" onChange={() => undefined} error="请核对说明" required readOnly />)
    const input = screen.getByRole('textbox', { name: '业务说明' })
    expect(input).toBeRequired()
    expect(input).toHaveAttribute('readonly')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('请核对说明')
  })
})
