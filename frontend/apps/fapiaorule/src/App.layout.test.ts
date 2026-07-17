import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

describe('Fapiao workbench desktop layout', () => {
  it('gives every invoice column an independent desktop scroll container', () => {
    const desktopLayout = css.match(/@media \(min-width: 1181px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''

    expect(desktopLayout).toMatch(/\.workbench \{[\s\S]*height: max\(650px, calc\(100dvh - var\(--page-padding-y\) - 32px\)\);[\s\S]*flex-direction: column;/)
    expect(desktopLayout).toMatch(/\.workbench-flow \{[\s\S]*height: auto;[\s\S]*flex: 1 1 0;/)
    expect(desktopLayout).toMatch(/align-items: stretch;/)
    expect(desktopLayout).toMatch(/overflow: hidden;/)
    expect(desktopLayout).toMatch(/\.workbench-queue, \.workbench-review, \.workbench-detail \{[\s\S]*height: 100%;[\s\S]*overflow-y: auto;[\s\S]*overscroll-behavior: contain;/)
    expect(desktopLayout).toMatch(/\.workbench-board \{ max-height: none; overflow-y: visible; \}/)
    expect(desktopLayout).not.toMatch(/position: sticky|translate3d|will-change/)
  })
})
