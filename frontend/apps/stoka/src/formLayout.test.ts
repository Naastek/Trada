import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readStokaRedesignCss } from '../tests/fixtures/stokaCssSources'

function resolveCssImport(fromFile: string, importPath: string): string {
  if (importPath.startsWith('@trada/ui/')) {
    return resolve(__dirname, '../../../../trada/design-system/src', importPath.slice('@trada/ui/'.length))
  }
  return resolve(dirname(fromFile), importPath)
}

function readCssWithImports(filePath: string, visited = new Set<string>()): string {
  if (visited.has(filePath)) return ''
  visited.add(filePath)
  const css = readFileSync(filePath, 'utf8')
  return css.replace(/@import ['"](.+)['"];/g, (_statement, importPath: string) =>
    readCssWithImports(resolveCssImport(filePath, importPath), visited),
  )
}

const appStyles = readCssWithImports(resolve(__dirname, 'App.css'))
const redesignStyles = readStokaRedesignCss()
const formGridFieldRule = appStyles.match(/\.form-grid > \.field \{[^}]+\}/)?.[0] ?? ''
const modalBackdropRule = appStyles.match(/\.modal-backdrop \{[^}]+\}/)?.[0] ?? ''
const sessionExpiredActionsRule = appStyles.match(/\.session-expired-modal \.form-actions \{[^}]+\}/)?.[0] ?? ''
const primaryButtonRule = appStyles.match(/\.primary-button \{[^}]+\}/)?.[0] ?? ''
const sharedComponentStyles = readCssWithImports(resolve(__dirname, '../../../../trada/design-system/src/styles/components.css'))
const sharedModalPanelRule = sharedComponentStyles.match(/(?:^|\n)\.modal-panel \{[^}]+\}/)?.[0] ?? ''

function listTsxFiles(dirPath: string): string[] {
  return readdirSync(dirPath).flatMap((entry) => {
    const entryPath = resolve(dirPath, entry)
    if (statSync(entryPath).isDirectory()) return listTsxFiles(entryPath)
    return entryPath.endsWith('.tsx') ? [entryPath] : []
  })
}

// Modal markup now lives in the shared @trada/ui surfaces module.
const modalComponentPath = resolve(__dirname, '../../../../trada/design-system/src/surfaces.tsx')
const modalBackdropMarkupOwners = listTsxFiles(resolve(__dirname))
  .filter((filePath) => !filePath.endsWith('.test.tsx'))
  .filter((filePath) => readFileSync(filePath, 'utf8').includes('modal-backdrop'))
  .map((filePath) => filePath.replace(`${__dirname}/`, ''))

describe('Stoka form layout', () => {
  it('uses adaptive wrapping controls instead of fixed half-width columns', () => {
    expect(appStyles).toContain('.form-grid {\n  --form-field-min-width: 160px;')
    expect(appStyles).toContain('display: flex;\n  flex-wrap: wrap;')
    expect(formGridFieldRule).toContain('flex: 1 1 var(--form-field-width);')
    expect(formGridFieldRule).toContain('max-width: var(--form-field-max-width);')
    expect(appStyles).toContain('.form-grid > .field--wide {')
    expect(appStyles).toContain('flex-basis: var(--form-field-wide-width);')
    expect(appStyles).toContain('max-width: var(--form-field-wide-max-width);')
    expect(appStyles).toContain('.form-summary {\n  flex: 1 0 100%;')
    expect(appStyles).toContain('.form-actions {\n  flex: 1 0 100%;')
    expect(appStyles).toContain('.form-grid > .field,\n  .form-grid--filters > .field,\n  .form-grid--compact > .field {\n    flex-basis: 100%;\n    max-width: none;')
    expect(appStyles).not.toContain('.form-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));')
  })

  it('keeps workspace page headers integrated with the app background', () => {
    expect(appStyles).toContain('.workspace-header {\n  min-width: 0;')
    expect(appStyles).toContain('background: transparent;')
    expect(appStyles).not.toContain('.workspace-header::before {')
    expect(appStyles).toContain('.workspace-header h1 {\n  margin: 0;\n  color: var(--color-heading);')
    expect(appStyles).toContain('.workspace-header__description {')
  })

  it('centers modal panels in the viewport and centers the session-expired action', () => {
    expect(modalBackdropRule).toContain('place-items: center;')
    expect(modalBackdropRule).not.toContain('place-items: start center;')
    expect(sharedModalPanelRule).toContain('max-height: calc(100dvh - 40px);')
    expect(sharedModalPanelRule).toContain('overflow: hidden;')
    expect(sharedComponentStyles).toMatch(/\.modal-panel__viewport \{[^}]*max-height: 100%;/)
    expect(sharedComponentStyles).toMatch(/\.trada-scroll-area__viewport \{[^}]*overflow: auto;/)
    expect(sessionExpiredActionsRule).toContain('justify-content: center;')
  })

  it('defines fast shared motion for dialogs and reduced-motion users', () => {
    const motionStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/motion.css'), 'utf8')
    const combinedStyles = `${motionStyles}\n${appStyles}`
    expect(combinedStyles).toContain('@media (prefers-reduced-motion: no-preference)')
    expect(combinedStyles).toContain('.modal-backdrop {')
    expect(combinedStyles).toContain('animation: trada-motion-backdrop-enter var(--trada-motion-duration-panel)')
    expect(combinedStyles).toContain('.modal-panel {')
    expect(combinedStyles).toContain('animation: trada-motion-dialog-enter var(--trada-motion-duration-panel)')
    expect(combinedStyles).toContain('@media (prefers-reduced-motion: reduce)')
    expect(combinedStyles).toContain('animation: none !important;')
  })

  it('delegates floating help, tooltips, and popover motion to the shared floating module', () => {
    expect(redesignStyles).not.toContain('--trada-z-top-layer')
    expect(redesignStyles).not.toContain('--trada-z-popover:')
    expect(redesignStyles).toContain('--trada-z-tooltip: var(--trada-z-popover);')
    expect(appStyles).toContain('.info-popover__bubble {')
    expect(appStyles).not.toContain('.segmented-control__tooltip {')
    expect(appStyles).not.toContain('.formula-value__bubble--layer')
    expect(readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/floating.css'), 'utf8')).toContain(
      'animation: trada-floating-enter var(--trada-motion-duration-fast)',
    )
    expect(appStyles).not.toContain('border-bottom: 1px dotted color-mix(in srgb, currentColor 38%, transparent);')
  })

  it('keeps modal backdrop markup inside the Modal component', () => {
    const modalSource = readFileSync(modalComponentPath, 'utf8')
    expect(modalSource).toContain("'modal-backdrop'")
    expect(modalSource).toContain('visual.backdropClassName')
    expect(modalBackdropMarkupOwners).toEqual([])
  })

  it('centers button text inside the button box', () => {
    expect(primaryButtonRule).toContain('justify-content: center;')
    expect(primaryButtonRule).toContain('text-align: center;')
    expect(primaryButtonRule).toContain('line-height: 1;')
  })

  it('applies the approved Stoka redesign skin through the app stylesheet', () => {
    expect(readStokaRedesignCss()).not.toMatch(/--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/)
    expect(readStokaRedesignCss()).not.toMatch(/--color-app-bg\s*:/)
    expect(appStyles).toContain('--font-display: "Newsreader", "Noto Serif SC", "Songti SC", serif;')
    expect(appStyles).toContain('.login-panel h1 {')
    expect(appStyles).not.toContain('.workspace-header h1,\n.login-panel h1 {')
    expect(appStyles).toContain('.data-table th,\n.data-table td {\n  border: 0;')
    expect(appStyles).toContain('.nav-item--active::before,')
    expect(appStyles).toContain('.full-matrix-cell__stockout {')
  })

  it('keeps redesigned table controls readable on narrow screens', () => {
    expect(appStyles).toContain('.table-state-chip,\n.table-sort-chip,\n.table-sort-chip__label,\n.table-sort-chip__direction {')
    expect(appStyles).toContain('white-space: nowrap;')
    expect(appStyles).toContain('@media (max-width: 640px) {\n  .table-control-bar,')
    expect(appStyles).not.toContain('@media (max-width: 640px) {\n  .panel-heading {')
    expect(appStyles).toContain('flex-direction: column;')
  })
})
