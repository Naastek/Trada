import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')

describe('Expenses workbench desktop layout', () => {
  it('uses Expenses reimbursement branding in the browser title', () => {
    expect(html).toContain('<title>Expenses｜费用报销</title>')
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
    expect(css).toMatch(/\.workbench-flow \{[^}]*grid-template-columns: clamp\(240px, 21vw, 272px\) minmax\(320px, 1fr\) 320px;/)
    expect(css).toMatch(/\.workbench-overview \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/)
    expect(css).not.toContain('workbench-flow--detail-open')
  })

  it('keeps compact file rows aligned without empty leading gutters', () => {
    // The text delete action must size to its complete label rather than an icon-width slot.
    expect(css).toMatch(/\.workbench-queue__row \{[^}]*grid-template-columns: 22px minmax\(0, 1fr\) auto;[^}]*column-gap: 3px;/)
    expect(css).toMatch(/\.workbench-queue__item \{[^}]*grid-template-columns: 22px minmax\(0, 1fr\) auto;[^}]*gap: 5px;[^}]*padding: 8px 2px;/)
    expect(css).toMatch(/\.workbench-queue__index \{[^}]*width: 22px;[^}]*justify-content: center;[^}]*background: var\(--color-surface-alt\);/)
    expect(css).toMatch(/\.workbench-itinerary-list li \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto auto;/)
  })

  it('preserves special VAT identity together with queue and board selection states', () => {
    expect(css).toMatch(/\.workbench-queue__row--special-vat\.workbench-queue__row--checked \{[^}]*background: var\(--color-brand-soft\);[^}]*0 0 0 1px var\(--color-brand\);/)
    expect(css).toMatch(/\.workbench-item--special-vat\.workbench-item--selected, \.workbench-item--special-vat\.workbench-item--checked \{[^}]*background: var\(--color-brand-soft\);[^}]*0 0 0 1px var\(--color-brand\);/)
  })

  it('keeps the review toolbar and category tabs inside narrow workspaces', () => {
    expect(css).toMatch(/\.workbench-category-tabs \{[^}]*display: flex;[^}]*overflow-x: auto;/)
    expect(css).toMatch(/\.workbench-category-tab \{[^}]*grid-template-columns: max-content;[^}]*flex: 0 0 max-content;[^}]*width: max-content;[^}]*min-width: max-content;[^}]*padding: 9px 12px;/)
    expect(css).toMatch(/@media \(max-width: 720px\) \{[\s\S]*?\.workbench-review > header \{[^}]*flex-direction: column;/)
    expect(css).toMatch(/@media \(max-width: 720px\) \{[\s\S]*?\.workbench-category-tabs \{[^}]*overflow-x: auto;/)
    expect(css).toMatch(/@media \(max-width: 720px\) \{[\s\S]*?\.workbench-category-tab \{[^}]*width: max-content;[^}]*min-width: max-content;[^}]*max-width: none;[^}]*padding-inline: 10px;/)
  })

  it('lets the drag overlay inherit the measured source-card size', () => {
    expect(css).toMatch(/\.workbench-item--overlay \{[^}]*width: var\(--workbench-drag-width\);/)
    expect(css).not.toMatch(/\.workbench-item--overlay \{[^}]*width: min\(330px/)
  })

  it('gives task-specific pages a readable centered content measure', () => {
    expect(css).toMatch(/\.expenses-view--feishu-inbox,[^}]*\.expenses-view--pdf-export-settings \{ max-width: 1040px; margin-inline: auto; \}/)
    expect(css).toMatch(/\.expenses-view--feishu \{ max-width: 1120px; margin-inline: auto; \}/)
  })

  it('switches workbench panes and unsticks submission review controls on narrow mobile screens', () => {
    const mobileSheetLayout = css.match(/@media \(max-width: 767px\) \{([\s\S]*)\n\}/)?.[1] ?? ''
    expect(css).toContain('.workbench-mobile-tabs { display: none; }')
    expect(mobileSheetLayout).toContain('.workbench-mobile-tabs {')
    expect(mobileSheetLayout).toContain('.workbench-flow[data-mobile-pane="queue"]')
    expect(mobileSheetLayout).toContain('.submission-review__preview-controls { position: static; }')
  })
})
