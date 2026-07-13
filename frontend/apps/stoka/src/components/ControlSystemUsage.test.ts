import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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

function directControlClassTokenViolations(filePath: string) {
  const source = readFileSync(filePath, 'utf8')
  return [...FORBIDDEN_PAGE_CLASS_TOKENS]
    .filter((token) => (
      source.includes(`'${token}'`) ||
      source.includes(`"${token}"`) ||
      source.includes(`\`${token}\``)
    ))
    .map((token) => ({
      file: path.relative(sourceRoot, filePath),
      token,
    }))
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

  it('keeps shared utility components on shared control primitives', () => {
    const scannedFiles = [
      path.join(sourceRoot, 'components/DrillDrawer.tsx'),
      path.join(sourceRoot, 'components/TableSystem.tsx'),
    ]
    const violations = [
      ...scannedFiles.flatMap(literalClassNameViolations),
      ...scannedFiles.flatMap(directControlClassTokenViolations),
    ]

    expect(violations).toEqual([])
  })

  it('uses shared confirmation and state primitives without native confirm fallbacks', () => {
    const localUiWrappers = [
      path.join(sourceRoot, 'components/ConfirmDialog.tsx'),
      path.join(sourceRoot, 'hooks/useConfirmDialog.tsx'),
      path.join(sourceRoot, 'components/states'),
    ].filter(existsSync).map((filePath) => path.relative(sourceRoot, filePath))
    const nativeConfirmCalls = sourceFiles(sourceRoot).flatMap((filePath) => {
      const source = readFileSync(filePath, 'utf8')
      return source.includes('window.confirm(') ? [path.relative(sourceRoot, filePath)] : []
    })
    const localStateImports = sourceFiles(sourceRoot).flatMap((filePath) => {
      const source = readFileSync(filePath, 'utf8')
      return source.includes('components/states') ? [path.relative(sourceRoot, filePath)] : []
    })

    expect(localUiWrappers).toEqual([])
    expect(nativeConfirmCalls).toEqual([])
    expect(localStateImports).toEqual([])
  })
})
