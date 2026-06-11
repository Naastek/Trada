import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const allowedTableSystemFile = path.join(sourceRoot, 'components', 'TableSystem.tsx')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const filePath = path.join(dir, entry)
    const stat = statSync(filePath)
    if (stat.isDirectory()) return sourceFiles(filePath)
    if (!/\.(tsx|ts)$/.test(entry)) return []
    return [filePath]
  })
}

describe('TableSystem usage', () => {
  it('keeps raw table markup inside the table system component', () => {
    const rawTables = sourceFiles(sourceRoot)
      .filter((filePath) => filePath !== allowedTableSystemFile)
      .filter((filePath) => !filePath.endsWith('.test.ts') && !filePath.endsWith('.test.tsx'))
      .flatMap((filePath) => {
        const source = readFileSync(filePath, 'utf8')
        return [...source.matchAll(/<table\b/g)].map((match) => ({
          file: path.relative(sourceRoot, filePath),
          index: match.index,
        }))
      })

    expect(rawTables).toEqual([])
  })

  it('keeps bulk table action bars inside the table system component', () => {
    const pageOwnedBulkControls = sourceFiles(path.join(sourceRoot, 'pages'))
      .flatMap((filePath) => {
        const source = readFileSync(filePath, 'utf8')
        return [...source.matchAll(/className=["'][^"']*\bbulk-(?:select|actions)\b/g)].map((match) => ({
          file: path.relative(sourceRoot, filePath),
          index: match.index,
        }))
      })

    expect(pageOwnedBulkControls).toEqual([])
  })
})
