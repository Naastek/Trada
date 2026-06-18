// @vitest-environment node
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

async function listRuntimeServerFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = await Promise.all(entries.map(async (entry) => {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) return listRuntimeServerFiles(fullPath)
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return []
    return [fullPath]
  }))
  return files.flat()
}

describe('Stoka compiled server imports', () => {
  it('uses Node ESM-compatible extensions for runtime relative imports', async () => {
    const files = await listRuntimeServerFiles(path.join(process.cwd(), 'server'))
    const offenders: string[] = []
    const relativeImportPattern = /(?:from\s+['"]|import\(\s*['"])(\.{1,2}\/[^'"]+)(?:['"])/g

    for (const file of files) {
      const source = await readFile(file, 'utf8')
      for (const match of source.matchAll(relativeImportPattern)) {
        const specifier = match[1]
        if (!specifier.endsWith('.js') && !specifier.endsWith('.json')) {
          offenders.push(`${path.relative(process.cwd(), file)} -> ${specifier}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })
})
