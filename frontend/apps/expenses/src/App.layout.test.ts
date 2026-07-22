import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')

describe('Expenses workbench desktop layout', () => {
  it('uses Expenses reimbursement branding in the browser title', () => {
    expect(html).toContain('<title>Expenses 费用报销</title>')
    expect(html).not.toContain('Expenses 发票')
  })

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

  it('keeps the desktop detail column in the base workbench grid', () => {
    expect(css).toMatch(/\.workbench-flow \{[^}]*grid-template-columns: 240px minmax\(320px, 1fr\) 320px;/)
    expect(css).toMatch(/\.workbench-overview \{[^}]*grid-template-columns: minmax\(260px, 1fr\) minmax\(420px, auto\);/)
    expect(css).not.toContain('workbench-flow--detail-open')
  })

  it('gives task-specific pages a readable centered content measure', () => {
    expect(css).toMatch(/\.expenses-view--feishu-inbox,[^}]*\.expenses-view--pdf-export-settings \{ max-width: 1040px; margin-inline: auto; \}/)
    expect(css).toMatch(/\.expenses-view--feishu \{ max-width: 1120px; margin-inline: auto; \}/)
  })
})
