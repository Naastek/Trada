import { describe, expect, it } from 'vitest'
import { readFormDeskAppStyles } from '../tests/fixtures/readAppStyles'

const appStyles = readFormDeskAppStyles()

function splitSelectorList(prelude: string): string[] {
  const selectors: string[] = []
  let current = ''
  let depth = 0
  for (const character of prelude) {
    if (character === '(' || character === '[') depth += 1
    if ((character === ')' || character === ']') && depth > 0) depth -= 1
    if (character === ',' && depth === 0) {
      selectors.push(current.trim())
      current = ''
      continue
    }
    current += character
  }
  if (current.trim()) selectors.push(current.trim())
  return selectors
}

function allRuleSelectors(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
  const selectors: string[] = []
  let boundary = 0
  let blockDepth = 0
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === '{') {
      const prelude = source.slice(boundary, index).trim()
      if (prelude && !prelude.startsWith('@')) selectors.push(...splitSelectorList(prelude.replace(/\s+/g, ' ')))
      blockDepth += 1
      boundary = index + 1
    } else if (character === '}') {
      blockDepth -= 1
      boundary = index + 1
    } else if (character === ';' && blockDepth === 0 && source.slice(boundary, index).trim().startsWith('@')) {
      // Statement at-rules must not hide the next selector rule.
      boundary = index + 1
    }
  }
  return selectors
}

describe('FormDesk complete local CSS closure', () => {
  it('does not recreate the retired loading screen selector', () => {
    expect(appStyles).not.toMatch(/(?:^|\n)\s*\.loading-screen\s*[,{]/)
  })

  it('does not restore the old block-layout data table', () => {
    expect(appStyles).not.toMatch(/\.data-table,\s*\.data-table thead,\s*\.data-table tbody,[\s\S]*?display:\s*block/)
  })

  it('detects shared roots after imports and inside nested media selector lists', () => {
    const source = [
      "@import '@trada/ui/theme.css';",
      '.sidebar { color: red; }',
      '@media (min-width: 640px) {',
      '  @supports (display: grid) { .local, .modal-panel { display: grid; } }',
      '}',
    ].join('\n')
    expect(allRuleSelectors(source).filter((selector) => selector === '.sidebar' || selector === '.modal-panel')).toEqual(['.sidebar', '.modal-panel'])
  })

  it('keeps shared shell and simple Modal root selectors in the Design System', () => {
    const sharedRoots = new Set([
      '.app-shell', '.sidebar', '.mobile-header', '.mobile-menu',
      '.modal-backdrop', '.modal-panel', '.modal-heading', '.modal-heading__title',
      '.session-expired-backdrop', '.session-expired-modal',
    ])
    const violations = allRuleSelectors(appStyles).filter((selector) => sharedRoots.has(selector))
    expect(violations).toEqual([])
  })
})
