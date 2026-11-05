import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const entryPath = resolve(__dirname, '../../src/App.styles.css')

/** Expand relative imports in place, including nested and repeated imports. */
function expandCss(filePath: string, stack: string[]): string {
  const absolutePath = resolve(filePath)
  if (stack.includes(absolutePath)) throw new Error(`FormDesk CSS import cycle: ${[...stack, absolutePath].join(' -> ')}`)
  const source = readFileSync(absolutePath, 'utf8')
  const nextStack = [...stack, absolutePath]
  const expanded = source.replace(/^[ \t]*@import[ \t]+(['"])(\.[^'"\r\n]+)\1;[ \t]*(?:\r?\n|$)/gm, (_statement, _quote: string, relativePath: string) =>
    expandCss(resolve(dirname(absolutePath), relativePath), nextStack))
  if (stack.length === 0 && (!source.trim() || !expanded.trim())) throw new Error('FormDesk CSS entry or closure is empty')
  return expanded
}

export function readFormDeskAppStyles(): string {
  return expandCss(entryPath, [])
}

export function readFormDeskSharedInputStyles(): string {
  return expandCss(resolve(__dirname, '../../../../../trada/design-system/src/styles/inputs.css'), [])
}

export function readFormDeskSharedComponentStyles(): string {
  return expandCss(resolve(__dirname, '../../../../../trada/design-system/src/styles/components.css'), [])
}
