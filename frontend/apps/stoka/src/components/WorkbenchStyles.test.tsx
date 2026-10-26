// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { FloatingAction, FloatingToolbar } from '@trada/ui/floating'
import { readStokaRedesignCss, readStokaWorkbenchCss } from '../../tests/fixtures/stokaCssSources'

it('uses compact toolbar elevation and right-aligned period controls through the Stoka cascade', () => {
  const style = document.createElement('style')
  style.textContent = [
    '../../../../../trada/design-system/src/styles/floating.css',
    '../styles/shell.css',
    '../styles/workbench.css',
    '../styles/trada-redesign.css',
  ].map((file) => file === '../styles/workbench.css'
    ? readStokaWorkbenchCss()
    : file === '../styles/trada-redesign.css'
      ? readStokaRedesignCss()
      : readFileSync(resolve(__dirname, file), 'utf8')).join('\n')
  document.head.append(style)
  try {
    render(<>
      <FloatingToolbar label="全局计划工具" className="stoka-plan-toolbar">
        <FloatingAction label="计划工具" />
      </FloatingToolbar>
      <div className="coverage-controls" data-testid="period-controls">本月</div>
    </>)
    const toolbar = getComputedStyle(screen.getByRole('group', { name: '全局计划工具' }))
    expect(toolbar.getPropertyValue('--shadow-panel')).toBe('var(--shadow-soft)')
    expect(toolbar.position).toBe('sticky')
    expect(toolbar.zIndex).toBe('calc(var(--trada-z-mobile-header) - 1)')
    const tabsRule = Array.from(style.sheet?.cssRules ?? []).find((rule) => rule.cssText.includes('.main-area:has(> .app-shell__main-viewport > .stoka-plan-toolbar) .trada-workspace-tabs__bar'))
    expect(tabsRule?.cssText).toContain('var(--stoka-plan-toolbar-height, 0px) + 16px')
    expect(tabsRule?.cssText).toContain('z-index: calc(var(--trada-z-mobile-header) - 2)')
    const periods = getComputedStyle(screen.getByTestId('period-controls'))
    expect(periods.justifyContent).toBe('flex-end')
    expect(periods.flexWrap).toBe('wrap')
  } finally {
    style.remove()
  }
})
