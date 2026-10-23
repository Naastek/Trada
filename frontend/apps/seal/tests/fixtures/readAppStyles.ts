import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

type ReadSource = (path: string) => string

const defaultEntry = resolve(__dirname, '../../src/App.styles.css')
const localImport = /^[ \t]*@import[ \t]+(['"])([^'"]+)\1[ \t]*;[ \t]*(?:\r?\n)?$/

/** Preserve nonlocal imports while expanding each local import at its source position. */
export function readSealAppStyles(entryPath = defaultEntry, readSource: ReadSource = (path) => readFileSync(path, 'utf8')): string {
  const expand = (path: string, active: Set<string>): string => {
    const absolute = resolve(path)
    if (active.has(absolute)) throw new Error(`Seal CSS import cycle: ${absolute}`)
    const nextActive = new Set(active).add(absolute)
    const source = readSource(absolute)
    const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
    return lines.map((line) => {
      const match = localImport.exec(line)
      const specifier = match?.[2]
      return specifier?.startsWith('./') || specifier?.startsWith('../')
        ? expand(resolve(dirname(absolute), specifier), nextActive)
        : line
    }).join('')
  }

  const result = expand(entryPath, new Set())
  if (result.length === 0) throw new Error('Seal CSS entry closure is empty')
  return result
}
