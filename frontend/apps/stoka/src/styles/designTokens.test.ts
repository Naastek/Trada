import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readStokaRedesignCss, readStokaWorkbenchCss } from '../../tests/fixtures/stokaCssSources'

const stylesDir = join(process.cwd(), 'src/styles')
const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|rgba?\(/g

function cssRule(source: string, selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return source.match(new RegExp(`${escapedSelector}\\s*\\{[^}]*\\}`, 's'))?.[0] ?? ''
}

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripRootTokenBlocks(source: string) {
  return source.replace(/:root(?:\[[^\]]+\])?\s*\{[^}]*\}/g, '')
}

function forbiddenColorLiterals(filename: string) {
  const filePath = join(stylesDir, filename)
  const source = stripComments(readFileSync(filePath, 'utf8'))
  const scanSource = (filename === 'trada-redesign.css' || /^trada-redesign-[^/.]+\.css$/.test(filename)) ? stripRootTokenBlocks(source) : source
  return scanSource
    .split('\n')
    .flatMap((line, index) => {
      const matches = line.match(colorLiteralPattern)
      return matches ? matches.map((match) => `${filename}:${index + 1} ${match}`) : []
    })
}

describe('Stoka design token guardrails', () => {
  it('keeps Stoka CSS color values behind design-system tokens', () => {
    const violations = readdirSync(stylesDir)
      .filter((filename) => filename.endsWith('.css') && filename !== 'statusTokens.css')
      .flatMap((filename) => forbiddenColorLiterals(filename))

    expect(violations).toEqual([])
  })

  it('leaves mobile-header layering to the shared shell at the 120 layer', () => {
    const responsiveStyles = readFileSync(join(stylesDir, 'settings-responsive.css'), 'utf8')
    const appMobileHeaderRule = responsiveStyles.match(/\.mobile-header\s*\{[^}]*\}/s)?.[0] ?? ''
    const sharedShellStyles = readFileSync(
      join(process.cwd(), '../../../trada/design-system/src/styles/shell.css'),
      'utf8',
    )

    expect(appMobileHeaderRule).not.toMatch(/z-index\s*:/)
    expect(sharedShellStyles).toMatch(
      /\.mobile-header\s*\{[^}]*z-index:\s*var\(--trada-z-mobile-header,\s*120\)\s*;/s,
    )
  })

  it('keeps drawers and transient overlays on the shared z-index ladder', () => {
    const workbenchStyles = readStokaWorkbenchCss()
    const sharedToastStyles = readFileSync(join(process.cwd(), '../../../trada/design-system/src/toast.css'), 'utf8')
    const tableStyles = readFileSync(join(stylesDir, 'tables.css'), 'utf8')
    const redesignStyles = readStokaRedesignCss()
    const sharedFloatingSource = readFileSync(join(process.cwd(), '../../../trada/design-system/src/floating.tsx'), 'utf8')

    expect(cssRule(workbenchStyles, '.drill-drawer')).toMatch(
      /z-index:\s*var\(--trada-z-modal\)\s*;/,
    )
    expect(cssRule(sharedToastStyles, '.trada-toast-viewport')).toMatch(
      /z-index:\s*var\(--trada-z-popover\)\s*;/,
    )
    expect(workbenchStyles).not.toContain('.toast-container')
    expect(cssRule(tableStyles, '.table-sort-chip-drag-preview')).not.toMatch(/z-index\s*:/)
    expect(redesignStyles).not.toMatch(/--trada-z-(?:top-layer|popover)\s*:/)
    expect(redesignStyles).not.toMatch(
      /\.drill-drawer\s*\{[^}]*z-index\s*:/s,
    )
    expect(sharedFloatingSource).not.toContain('--trada-z-top-layer')
    expect(sharedFloatingSource).toContain('var(--trada-z-popover)')
  })
})
