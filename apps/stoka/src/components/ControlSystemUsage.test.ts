import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const FORBIDDEN_PAGE_CLASS_TOKENS = new Set([
  'primary-button',
  'secondary-button',
  'danger-button',
  'black-button',
  'icon-button',
  'text-action',
  'form-grid',
  'form-actions',
  'form-summary',
  'row-actions',
  'table-actions',
  'split-detail-list',
  'split-detail-chip',
  'stack',
])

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

function literalClassNameViolations(filePath: string) {
  const source = readFileSync(filePath, 'utf8')
  return [...source.matchAll(/className=["']([^"']*)["']/g)].flatMap((match) => {
    const tokens = (match[1] ?? '').split(/\s+/).filter(Boolean)
    const forbidden = tokens.filter((token) => FORBIDDEN_PAGE_CLASS_TOKENS.has(token))
    if (forbidden.length === 0) return []
    return [{
      file: path.relative(sourceRoot, filePath),
      className: match[1],
      forbidden,
    }]
  })
}

describe('Control system usage', () => {
  it('keeps button, form scaffolding and action containers on shared components in pages and the app shell', () => {
    const scannedFiles = [
      ...sourceFiles(path.join(sourceRoot, 'pages')),
      path.join(sourceRoot, 'App.tsx'),
    ]
    const violations = scannedFiles.flatMap(literalClassNameViolations)

    expect(violations).toEqual([])
  })
})
