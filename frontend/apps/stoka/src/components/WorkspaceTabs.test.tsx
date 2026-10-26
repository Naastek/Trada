import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'

const options = [{ value: 'one', label: '第一项' }, { value: 'two', label: '第二项' }, { value: 'three', label: '第三项' }]

function Example({ label = '工作区' }: { label?: string }) {
  const [value, setValue] = useState('one')
  return <WorkspaceTabsPage title="示例" label={label} options={options} value={value} onChange={setValue}><span>{value}</span></WorkspaceTabsPage>
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('shared workspace tabs', () => {
  it('reveals the selected tab on resize without scrolling the page vertically', () => {
    const observations = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(element: Element) { observations.set(element, this.callback) }
      disconnect() {}
    })
    render(<Example />)
    const list = screen.getByRole('tablist')
    const selected = screen.getByRole('tab', { name: '第一项' })
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200 } as DOMRect)
    vi.spyOn(selected, 'getBoundingClientRect').mockReturnValue({ left: 160, right: 260 } as DOMRect)
    const scroll = vi.spyOn(window, 'scrollTo')
    observations.get(list)!()
    expect(list.scrollLeft).toBe(60)
    expect(scroll).not.toHaveBeenCalled()
  })

  it('sticks to the inner viewport below a tall mobile header', () => {
    const style = document.createElement('style')
    style.textContent = readFileSync(resolve(__dirname, '../../../../../trada/design-system/src/styles/workspaceTabs.css'), 'utf8')
    document.head.append(style)
    try {
      render(<div className="app-shell"><header className="mobile-header" style={{ height: 96 }}>导航</header><main><div className="app-shell__main-viewport"><Example /></div></main></div>)
      const toolbar = screen.getByRole('toolbar')
      expect(toolbar.closest('.app-shell__main-viewport')).not.toBeNull()
      expect(getComputedStyle(toolbar).position).toBe('sticky')
      expect(getComputedStyle(toolbar).top).toBe('0px')
    } finally {
      style.remove()
    }
  })

  it('selects and focuses tabs with arrows, Home and End; Tab enters the active panel', async () => {
    const user = userEvent.setup()
    render(<Example />)
    await user.tab()
    expect(screen.getByRole('tab', { name: '第一项' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: '第三项' })).toHaveFocus()
    expect(screen.getByRole('tabpanel')).toHaveTextContent('three')
    await user.keyboard('{ArrowRight}{End}{Home}{ArrowRight}')
    const active = screen.getByRole('tab', { name: '第二项' })
    expect(active).toHaveFocus()
    expect(active).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('tab').filter((tab) => tab.tabIndex === 0)).toEqual([active])
    const panel = screen.getByRole('tabpanel', { name: '第二项' })
    expect(active).toHaveAttribute('aria-controls', panel.id)
    await user.tab()
    expect(panel).toHaveFocus()
  })

  it('keeps tab/panel ids independent when two consumers render together', async () => {
    const user = userEvent.setup()
    render(<><Example label="甲" /><Example label="乙" /></>)
    const first = within(screen.getByRole('tablist', { name: '甲' }))
    const second = within(screen.getByRole('tablist', { name: '乙' }))
    await user.click(second.getByRole('tab', { name: '第三项' }))
    expect(first.getByRole('tab', { name: '第一项' })).toHaveAttribute('aria-selected', 'true')
    expect(second.getByRole('tab', { name: '第三项' })).toHaveAttribute('aria-selected', 'true')
    const ids = screen.getAllByRole('tab').map((tab) => tab.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const tab of screen.getAllByRole('tab')) expect(document.getElementById(tab.getAttribute('aria-controls')!)).not.toBeNull()
  })
})
