import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')

describe('Expenses workbench desktop layout', () => {
  it('uses Expenses reimbursement branding in the browser title', () => {
    expect(html).toContain('<title>Expenses｜报销</title>')
    expect(html).not.toContain('Expenses 发票')
  })

  it('gives every invoice column an independent desktop scroll container', () => {
    const desktopLayout = css.match(/@media \(min-width: 1181px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''

    expect(desktopLayout).toMatch(/\.workbench \{[\s\S]*height: max\(650px, calc\(100dvh - var\(--page-padding-y\) - 32px\)\);[\s\S]*flex-direction: column;/)
    expect(desktopLayout).toMatch(/\.workbench-flow \{[\s\S]*height: auto;[\s\S]*flex: 1 1 0;/)
    expect(desktopLayout).toMatch(/align-items: stretch;/)
    expect(desktopLayout).toMatch(/overflow: hidden;/)
    expect(desktopLayout).toMatch(/\.workbench-categories, \.workbench-review, \.workbench-detail \{[\s\S]*height: 100%;[\s\S]*overflow-y: auto;[\s\S]*overscroll-behavior: contain;/)
    expect(desktopLayout).toMatch(/\.workbench-board \{ max-height: none; overflow-y: visible; \}/)
    expect(desktopLayout).not.toMatch(/position: sticky|translate3d|will-change/)
  })

  it('keeps the desktop detail column, centered top header, and compact strip in the base workbench grid', () => {
    expect(css).toMatch(/\.workbench-flow \{[^}]*grid-template-columns: minmax\(210px, max-content\) minmax\(360px, 1fr\) 320px;/)
    expect(css).toMatch(/\.workbench-overview__header \{[^}]*grid-template-columns: minmax\(0, auto\) minmax\(0, 1fr\) auto;/)
    expect(css).toMatch(/\.workbench-compact-strip \{[^}]*grid-template-columns: minmax\(360px, 0\.95fr\) minmax\(0, 1\.25fr\);/)
    expect(css).not.toContain('workbench-flow--detail-open')
  })

  it('keeps compact attachment rows, aligned subgrid category tabs without clipped left bars, and compact category groups', () => {
    expect(css).toMatch(/\.workbench-itinerary-list li \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto auto;/)
    expect(css).toMatch(/\.workbench-category-tabs \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) auto auto;/)
    expect(css).toMatch(/\.workbench-category-tab \{[^}]*grid-template-columns: subgrid;[^}]*width: 100%;/)
    expect(css).not.toMatch(/\.workbench-category-tab--active \{[^}]*inset 2px 0 0/)
    expect(css).toMatch(/\.workbench-category \{[^}]*min-height: 0;/)
  })

  it('preserves special VAT identity together with board selection states without left inset bars', () => {
    expect(css).toMatch(/\.workbench-item--special-vat\.workbench-item--selected, \.workbench-item--special-vat\.workbench-item--checked \{[^}]*background: var\(--color-brand-soft\);/)
    expect(css).not.toMatch(/inset [34]px 0 0/)
  })

  it('keeps the review toolbar inside narrow workspaces', () => {
    expect(css).toMatch(/@media \(max-width: 720px\) \{[\s\S]*?\.workbench-review > header \{[^}]*flex-direction: column;/)
    expect(css).toMatch(/@media \(max-width: 720px\) \{[\s\S]*?\.workbench-compact-strip \{[^}]*grid-template-columns: 1fr;/)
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
    expect(mobileSheetLayout).toContain('.workbench-flow[data-mobile-pane="categories"]')
    expect(mobileSheetLayout).toContain('.submission-review__preview-controls { position: static; }')
  })

  it('keeps hover delete collapsed until hovered without covering the drag handle, aligns the special VAT badge column, and centers upload guidance', () => {
    const hoverLayout = css.match(/@media \(hover: hover\) and \(pointer: fine\) \{([\s\S]*)\n\}/)?.[1] ?? ''
    expect(hoverLayout).not.toMatch(/\.workbench-item \.workbench-item__delete \{[^}]*position: absolute/)
    expect(hoverLayout).toMatch(/\.workbench-item \.workbench-item__delete \{[^}]*max-width: 0;/)
    expect(hoverLayout).toMatch(/\.workbench-item:hover \.workbench-item__delete,[\s\S]*max-width: 72px;/)
    expect(css).toMatch(/\.workbench-item__select \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) 36px minmax\(72px, auto\);/)
    expect(css).toMatch(/\.workbench-upload-hub__foot \{[^}]*justify-content: center;/)
  })
})
