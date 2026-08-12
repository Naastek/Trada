import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync('src/styles.css', 'utf8')

describe('Richer mobile drawer styles', () => {
  it('anchors the drawer below the shared mobile header instead of using a fixed child', () => {
    const start = styles.indexOf('.mobile-header > .mobile-menu {')
    const drawer = styles.slice(start, styles.indexOf('\n  }', start))
    expect(drawer).toContain('position: absolute')
    expect(drawer).toContain('top: 100%')
    expect(drawer).toContain('left: -12px')
    expect(drawer).toContain('right: -12px')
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

describe('Richer master-data action layout', () => {
  it('wraps whole controls instead of shrinking the add action into broken characters', () => {
    expect(styles).toMatch(/\.richer-master-actions\s*\{[^}]*max-width:\s*100%;[^}]*flex-wrap:\s*wrap;[^}]*justify-content:\s*flex-end;/s)
    expect(styles).toMatch(/\.richer-master-actions \.trada-search-field\s*\{[^}]*flex:\s*1\s+1\s+260px;/s)
  })
})
