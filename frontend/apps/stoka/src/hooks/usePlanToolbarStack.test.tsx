// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePlanToolbarStack } from './usePlanToolbarStack'

function Example() {
  usePlanToolbarStack()
  return <main className="main-area" data-testid="main">
    <div className="stoka-plan-toolbar" data-testid="toolbar" />
    <div className="trada-workspace-tabs__bar" />
  </main>
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('tracks the real toolbar height as its contents wrap and removes the offset on unmount', () => {
  let resize: (() => void) | undefined
  let height = 48
  const disconnect = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { height: this.classList.contains('stoka-plan-toolbar') ? height : 0 } as DOMRect
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })

  const { unmount } = render(<Example />)
  const main = screen.getByTestId('main')
  expect(main.style.getPropertyValue('--stoka-plan-toolbar-height')).toBe('48px')
  height = 96
  resize?.()
  expect(main.style.getPropertyValue('--stoka-plan-toolbar-height')).toBe('96px')
  unmount()
  expect(main.style.getPropertyValue('--stoka-plan-toolbar-height')).toBe('')
  expect(disconnect).toHaveBeenCalledOnce()
})
