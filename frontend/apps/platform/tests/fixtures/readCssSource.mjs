import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'

const importPattern = /@import\s+['"]([^'"]+)['"]\s*;/g

export async function readCssSource(entryUrl, include = () => true) {
  async function visit(url, stack) {
    if (stack.has(url.href)) throw new Error(`CSS import cycle: ${url.href}`)
    const nextStack = new Set(stack).add(url.href)
    const source = await readFile(url, 'utf8')
    const retain = include(url)
    let result = ''
    let cursor = 0
    for (const match of source.matchAll(importPattern)) {
      if (retain) result += source.slice(cursor, match.index)
      const specifier = match[1]
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        result += await visit(new URL(specifier, url), nextStack)
      } else if (retain) {
        result += match[0]
      }
      cursor = match.index + match[0].length
    }
    if (retain) result += source.slice(cursor)
    return result
  }

  const url = entryUrl instanceof URL ? entryUrl : new URL(entryUrl)
  return visit(url, new Set())
}
