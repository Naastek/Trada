import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import { calculateSidePanelOffset } from './components/workbenchScroll'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

describe('Fapiao workbench desktop layout', () => {
  it('keeps both invoice side panels visible while the review board uses page scrolling', () => {
    const desktopLayout = css.match(/@media \(min-width: 1181px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''

    expect(desktopLayout).toMatch(/\.workbench-board \{ max-height: none; overflow-y: visible; \}/)
    expect(desktopLayout).toMatch(/\.workbench-queue, \.workbench-detail \{[\s\S]*position: relative;/)
    expect(desktopLayout).toMatch(/max-height: calc\(100dvh - var\(--page-padding-y\) - var\(--page-padding-y\)\);/)
    expect(desktopLayout).toMatch(/overflow-y: auto;/)
    expect(desktopLayout).toMatch(/transform: translate3d\(0, var\(--workbench-side-offset, 0px\), 0\);/)
    expect(desktopLayout).toMatch(/will-change: transform;/)
  })

  it('follows the main scroll without moving past the end of the review board', () => {
    expect(calculateSidePanelOffset({ flowTop: 180, flowHeight: 1200, panelHeight: 500, stickyTop: 24 })).toBe(0)
    expect(calculateSidePanelOffset({ flowTop: -376, flowHeight: 1200, panelHeight: 500, stickyTop: 24 })).toBe(400)
    expect(calculateSidePanelOffset({ flowTop: -900, flowHeight: 1200, panelHeight: 500, stickyTop: 24 })).toBe(700)
  })
})
