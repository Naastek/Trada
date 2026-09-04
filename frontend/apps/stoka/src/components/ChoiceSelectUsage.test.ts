import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const filePath = path.join(dir, entry)
    const stat = statSync(filePath)
    if (stat.isDirectory()) return sourceFiles(filePath)
    if (!/\.(tsx|ts)$/.test(entry)) return []
    if (/\.test\.(tsx|ts)$/.test(entry)) return []
    return [filePath]
  })
}

describe('ChoiceSelect usage', () => {
  it('keeps Stoka dropdowns on the shared choice select instead of native select elements', () => {
    const nativeSelects = sourceFiles(sourceRoot)
      .flatMap((filePath) => {
        const source = readFileSync(filePath, 'utf8')
        return [...source.matchAll(/<select\b/g)].map((match) => ({
          file: path.relative(sourceRoot, filePath),
          index: match.index,
        }))
      })

    expect(nativeSelects).toEqual([])
  })

  it('does not narrow shared dropdown scroll areas with legacy table filter styles', () => {
    const css = readFileSync(path.join(sourceRoot, 'styles/tables.css'), 'utf8')
    expect(css).not.toMatch(/\.table-filter-options\s*\{[^}]*width:\s*max-content/s)
  })

  it('keeps the unified import template selector on the shared SelectField', () => {
    const importModalSource = readFileSync(path.join(sourceRoot, 'pages/entry/InventoryTransitImportModal.tsx'), 'utf8')

    expect(importModalSource).toMatch(/<SelectField ariaLabel="导入模板" label="导入模板"/)
    expect(importModalSource).toMatch(/required disabled=\{importFlow\.busy \|\| !templates\.length\}/)
  })
})
