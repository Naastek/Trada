import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync('src/styles.css', 'utf8')

describe('Richer workspace styles', () => {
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
