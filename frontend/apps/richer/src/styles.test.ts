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
