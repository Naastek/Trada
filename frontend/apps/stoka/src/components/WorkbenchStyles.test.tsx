// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { FloatingAction } from '@trada/ui/floating'
import { readStokaRedesignCss, readStokaWorkbenchCss } from '../../tests/fixtures/stokaCssSources'

it('docks global plan controls at the bottom without top workspace-tab offset and keeps right-aligned period controls', () => {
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
      <div className="stoka-plan-dock" role="group" aria-label="全局计划工具">
        <div className="stoka-plan-dock__left">
          <span className="stoka-plan-dock__status">当前按原始客户计划（100%）运行</span>
        </div>
        <div className="stoka-plan-dock__right">
          <div className="stoka-plan-dock__rail">
            <FloatingAction label="计划工具" />
          </div>
        </div>
      </div>
      <div className="coverage-controls" data-testid="period-controls">本月</div>
    </>)
    const dock = getComputedStyle(screen.getByRole('group', { name: '全局计划工具' }))
    expect(dock.position).toBe('sticky')
    expect(dock.bottom).toBe('0px')
    expect(dock.zIndex).toBe('calc(var(--trada-z-mobile-header) - 1)')
    const legacyTabsRule = Array.from(style.sheet?.cssRules ?? []).find((rule) => rule.cssText.includes('--stoka-plan-toolbar-height'))
    expect(legacyTabsRule).toBeUndefined()
    const periods = getComputedStyle(screen.getByTestId('period-controls'))
    expect(periods.justifyContent).toBe('flex-end')
    expect(periods.flexWrap).toBe('wrap')
  } finally {
    style.remove()
  }
})
