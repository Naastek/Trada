import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function readCssWithImports(filePath: string, visited = new Set<string>()): string {
  if (visited.has(filePath)) return ''
  visited.add(filePath)
  const css = readFileSync(filePath, 'utf8')
  return css.replace(/@import ['"](.+)['"];/g, (_statement, importPath: string) =>
    readCssWithImports(resolve(dirname(filePath), importPath), visited),
  )
}

const appStyles = readCssWithImports(resolve(__dirname, 'App.css'))
const formGridFieldRule = appStyles.match(/\.form-grid > \.field \{[^}]+\}/)?.[0] ?? ''
const modalBackdropRule = appStyles.match(/\.modal-backdrop \{[^}]+\}/)?.[0] ?? ''
const modalPanelRule = appStyles.match(/\.modal-panel \{[^}]+\}/)?.[0] ?? ''
const sessionExpiredActionsRule = appStyles.match(/\.session-expired-modal \.form-actions \{[^}]+\}/)?.[0] ?? ''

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
    expect(modalPanelRule).toContain('max-height: calc(100dvh - 40px);')
    expect(modalPanelRule).toContain('overflow: auto;')
    expect(sessionExpiredActionsRule).toContain('justify-content: center;')
  })
})
