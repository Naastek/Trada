import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync('src/styles.css', 'utf8')
const inputDraftStyles = readFileSync('src/inputDraft.css', 'utf8')

describe('Richer workspace styles', () => {
  it('uses shared Trada semantic tokens for business metrics and table chrome', () => {
    expect(styles).toContain('var(--color-ok)')
    expect(styles).toContain('var(--color-warning)')
    expect(styles).toContain('var(--trada-z-table-header)')
    expect(styles).not.toContain('#176946')
    expect(styles).not.toContain('#8a5b12')
  })

  it('uses separate table borders, fluid auto-fit grids, and mobile sheet overrides', () => {
    expect(styles).toMatch(/\.richer-table\s*\{[^}]*border-collapse:\s*separate;\s*border-spacing:\s*0;/s)
    expect(styles).toMatch(/\.richer-metrics\s*\{[^}]*repeat\(auto-fit,\s*minmax\(min\(100%,\s*190px\),\s*1fr\)\)/s)
    expect(styles).toMatch(/\.richer-workflow\s*\{[^}]*repeat\(auto-fit,\s*minmax\(min\(100%,\s*185px\),\s*1fr\)\)/s)
    expect(styles).toContain('.modal-panel[data-mobile-presentation="sheet"].richer-contract-modal')
    expect(inputDraftStyles).toContain('container-type: inline-size')
    expect(inputDraftStyles).toContain('@container (max-width: 820px)')
    expect(inputDraftStyles).toContain('.modal-panel[data-mobile-presentation="sheet"].richer-input-workspace')
  })
})

describe('Richer master-data action layout', () => {
  it('wraps whole controls instead of shrinking the add action into broken characters', () => {
    expect(styles).toMatch(/\.richer-master-actions\s*\{[^}]*max-width:\s*100%;[^}]*flex-wrap:\s*wrap;[^}]*justify-content:\s*flex-end;/s)
    expect(styles).toMatch(/\.richer-master-actions \.trada-search-field\s*\{[^}]*flex:\s*1\s+1\s+260px;/s)
  })
})
