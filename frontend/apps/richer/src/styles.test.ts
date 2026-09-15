import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync('src/styles.css', 'utf8')

describe('Richer mobile drawer styles', () => {
  it('anchors the drawer below the shared mobile header instead of using a fixed child', () => {
    const start = styles.indexOf('.mobile-header > .mobile-menu {')
    const drawer = styles.slice(start, styles.indexOf('\n  }', start))
    expect(drawer).toContain('position: absolute')
    expect(drawer).toContain('top: 100%')
    expect(drawer).toContain('left: 0')
    expect(drawer).toContain('right: 0')
    expect(drawer).toContain('height: calc(100dvh - 64px)')
    expect(drawer).not.toContain('position: fixed')
  })

  it('uses shared Trada semantic tokens for business metrics and table chrome', () => {
    expect(styles).toContain('var(--color-ok)')
    expect(styles).toContain('var(--color-warning)')
    expect(styles).toContain('var(--trada-z-table-header)')
    expect(styles).not.toContain('#176946')
    expect(styles).not.toContain('#8a5b12')
  })
})

describe('Richer Folio workspace layout', () => {
  it('keeps the Folio toolbar on one compact row by default', () => {
    const folioStyles = readFileSync('src/folio/folio.css', 'utf8')
    expect(folioStyles).toMatch(/\.folio-toolbar\s*\{[^}]*flex-wrap:\s*nowrap;/s)
    expect(folioStyles).toMatch(/\.folio-row-actions\s*\{[^}]*flex-wrap:\s*nowrap;/s)
    expect(folioStyles).toMatch(/\.folio-truncate\s*\{[^}]*white-space:\s*nowrap;/s)
  })
})
