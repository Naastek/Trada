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

describe('Stoka form layout', () => {
  it('uses adaptive wrapping controls instead of fixed half-width columns', () => {
    expect(appStyles).toContain('.form-grid {\n  --form-field-min-width: 160px;')
    expect(appStyles).toContain('display: flex;\n  flex-wrap: wrap;')
    expect(formGridFieldRule).toContain('flex: 1 1 var(--form-field-width);')
    expect(formGridFieldRule).toContain('max-width: none;')
    expect(appStyles).toContain('.form-summary {\n  flex: 1 0 100%;')
    expect(appStyles).toContain('.form-actions {\n  flex: 1 0 100%;')
    expect(appStyles).not.toContain('.form-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));')
  })

  it('makes workspace page headers visually distinct', () => {
    expect(appStyles).toContain('.workspace-header {\n  position: relative;')
    expect(appStyles).toContain('background: var(--color-surface);')
    expect(appStyles).toContain('.workspace-header::before {')
    expect(appStyles).toContain('.workspace-header h1 {\n  margin: 0;\n  color: var(--color-heading);')
  })
})
