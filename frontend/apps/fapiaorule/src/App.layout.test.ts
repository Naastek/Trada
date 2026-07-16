import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

describe('Fapiao workbench desktop layout', () => {
  it('uses one native scroll container with sticky invoice side panels', () => {
    const desktopLayout = css.match(/@media \(min-width: 1181px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''

    expect(desktopLayout).toMatch(/\.workbench \{[\s\S]*height: max\(650px, calc\(100dvh - var\(--page-padding-y\) - 32px\)\);[\s\S]*flex-direction: column;/)
    expect(desktopLayout).toMatch(/\.workbench-flow \{[\s\S]*height: auto;[\s\S]*flex: 1 1 0;/)
    expect(desktopLayout).toMatch(/overflow-y: auto;/)
    expect(desktopLayout).toMatch(/overscroll-behavior-y: auto;/)
    expect(desktopLayout).toMatch(/\.workbench-board \{ max-height: none; overflow-y: visible; \}/)
    expect(desktopLayout).toMatch(/\.workbench-queue, \.workbench-detail \{[\s\S]*position: sticky;/)
    expect(desktopLayout).toMatch(/top: 0;/)
    expect(desktopLayout).not.toMatch(/--workbench-side-offset|translate3d|will-change/)
  })
})
