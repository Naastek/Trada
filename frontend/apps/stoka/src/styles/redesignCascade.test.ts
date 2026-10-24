import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readStokaRedesignCss } from '../../tests/fixtures/stokaCssSources'

const redesignStyles = readStokaRedesignCss()
const originalPathStyles = readFileSync(resolve(__dirname, 'trada-redesign.css'), 'utf8')

describe('Stoka redesign CSS import closure', () => {
  it('keeps every visual section in the ordered application stylesheet', () => {
    expect(redesignStyles).not.toMatch(/--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/)
    expect(redesignStyles).toContain('.sidebar-footer {')
    expect(redesignStyles).toContain('.mobile-header {')
    expect(redesignStyles).toContain('.full-matrix-overview {')
    expect(redesignStyles).toContain('.full-matrix-table {')
    expect(redesignStyles).toContain('.full-matrix-drawer-summary {')
  })

  it('keeps the path-scoped shell exceptions in the original stylesheet', () => {
    expect(originalPathStyles).toContain('.sidebar-footer {')
    expect(originalPathStyles).toContain('.mobile-header {')
  })

  it('keeps theme presets in shared CSS and preserves shared-control rules', () => {
    expect(redesignStyles).not.toMatch(/data-theme|theme-choice|theme-swatch/)
    expect(redesignStyles).not.toMatch(/full-matrix-toggle input/)
    expect(redesignStyles).not.toMatch(/--trada-z-(?:top-layer|popover)\s*:/)
    expect(redesignStyles).not.toMatch(/\.drill-drawer\s*\{[^}]*z-index\s*:/s)
  })
})
