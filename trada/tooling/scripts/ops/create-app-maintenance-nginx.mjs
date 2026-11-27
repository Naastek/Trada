#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { maintenanceContentType, maintenanceResponse } from './trada-maintenance-page.mjs'

// Keep this list explicit so this standalone script can be staged on a server
// without requiring a repository checkout. Repository tests keep it aligned
// with the runtime-enabled business Apps in the manifest.
export const maintenanceApps = Object.freeze([
  'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta',
])

const businessApps = new Set(maintenanceApps)

function tokenize(source) {
  const tokens = []
  let index = 0
  while (index < source.length) {
    const character = source[index]
    if (/\s/.test(character)) { index += 1; continue }
    if (character === '#') { while (index < source.length && source[index] !== '\n') index += 1; continue }
    if (character === '"' || character === "'") {
      const start = index; const quote = character; let value = quote; let closed = false; index += 1
      while (index < source.length) {
        const next = source[index]; value += next; index += 1
        if (next === '\\' && index < source.length) { value += source[index]; index += 1 }
        else if (next === quote) { closed = true; break }
      }
      if (!closed) throw new Error('unterminated quoted string')
      tokens.push({ start, end: index, value }); continue
    }
    if (['{', '}', ';'].includes(character)) { tokens.push({ start: index, end: index + 1, value: character }); index += 1; continue }
    const start = index; let value = ''
    while (index < source.length) {
      const next = source[index]
      if (next === '\\' && index + 1 < source.length) { value += next + source[index + 1]; index += 2; continue }
      if (/\s/.test(next) || ['#', '{', '}', ';'].includes(next)) break
      value += next; index += 1
    }
    if (value) tokens.push({ start, end: index, value })
  }
  return tokens
}

function bracePairs(tokens) {
  const stack = []; const pairs = new Map()
  tokens.forEach((token, index) => {
    if (token.value === '{') stack.push(index)
    else if (token.value === '}') {
      const opening = stack.pop()
      if (opening === undefined) throw new Error('unexpected closing brace')
      pairs.set(opening, index)
    }
  })
  if (stack.length) throw new Error('unclosed Nginx block')
  return pairs
}

function locationBlocks(source) {
  const tokens = tokenize(source); const pairs = bracePairs(tokens); const blocks = []
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== 'location' || (index > 0 && !['{', '}', ';'].includes(tokens[index - 1].value))) continue
    let opening = index + 1
    while (opening < tokens.length && tokens[opening].value !== '{') {
      if (tokens[opening].value === ';' || tokens[opening].value === '}') throw new Error('location directive has no block')
      opening += 1
    }
    const closing = pairs.get(opening)
    if (closing === undefined) throw new Error('location directive has an unclosed block')
    blocks.push({
      header: tokens.slice(index + 1, opening).map((token) => token.value),
      openEnd: tokens[opening].end,
    })
  }
  return blocks
}

function unquote(value) {
  return value.length >= 2 && ['"', "'"].includes(value[0]) && value.at(-1) === value[0] ? value.slice(1, -1) : value
}

function hasTopLevelAlternative(pattern) {
  let depth = 0, characterClass = false
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '\\') { index += 1; continue }
    if (char === '[') characterClass = true
    if (char === ']') characterClass = false
    if (characterClass) continue
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === '|' && depth === 0) return true
  }
  return false
}

function targetKind(block, app) {
  const modifier = ['=', '^~', '~', '~*'].includes(block.header[0]) ? block.header[0] : ''
  const specification = unquote(block.header.slice(modifier ? 1 : 0).join(' '))
  const root = `/trada/${app}`
  if (modifier === '~' || modifier === '~*') {
    // Only a literal, case-correct App prefix is safe to alter. A generic
    // /trada regex can win over the normal prefix route, so fail closed.
    if (modifier === '~' && specification.startsWith(`^${root}/`) && !hasTopLevelAlternative(specification)) return 'regex'
    const prefix = specification.match(/^\^(\/[A-Za-z0-9_/-]+)/)?.[1]
    const target = modifier === '~*' ? root.toLowerCase() : root
    const literal = modifier === '~*' ? prefix?.toLowerCase() : prefix
    if (!literal || hasTopLevelAlternative(specification) || target.startsWith(literal) || literal.startsWith(target)) {
      throw new Error(`ambiguous regex location may match /trada/${app}`)
    }
    return null
  }
  if (specification === root) {
    if (modifier !== '=') throw new Error('App root must use an exact location')
    return 'exact'
  }
  if (specification === `${root}/` && modifier !== '=') return 'prefix'
  return specification.startsWith(`${root}/`) ? 'child' : null
}

/** Add a 503 ahead of every existing location belonging to selected business Apps. */
export function createAppMaintenanceNginx(source, requestedApps) {
  const selected = Array.isArray(requestedApps) ? requestedApps : [requestedApps]
  if (!selected.length || new Set(selected).size !== selected.length || selected.some((app) => !businessApps.has(app))) {
    throw new Error('unsupported App maintenance target')
  }
  const blocks = locationBlocks(source)
  const edits = []
  for (const app of selected) {
    const marker = `TRADA_APP_MAINTENANCE_GATE:${app}`
    if (source.includes(marker)) throw new Error('live Nginx config already contains this App maintenance gate')
    const selectedBlocks = blocks.map((block) => ({ block, kind: targetKind(block, app) })).filter(({ kind }) => kind)
    if (!selectedBlocks.some(({ kind }) => kind === 'exact') || !selectedBlocks.some(({ kind }) => kind === 'prefix')) {
      throw new Error(`live Nginx config must contain exact and prefix locations for /trada/${app}`)
    }
    for (const { block, kind } of selectedBlocks) {
      const page = kind === 'exact' || kind === 'prefix'
      const response = page ? `default_type ${maintenanceContentType};\n    ${maintenanceResponse}` : 'return 503'
      edits.push({ app, openEnd: block.openEnd, response })
    }
  }
  return edits.sort((left, right) => right.openEnd - left.openEnd).reduce(
    (candidate, { app, openEnd, response }) => candidate.slice(0, openEnd) + `\n    # TRADA_APP_MAINTENANCE_GATE:${app}\n    ${response};\n` + candidate.slice(openEnd),
    source,
  )
}

async function main() {
  const [livePath, candidatePath, ...apps] = process.argv.slice(2)
  if (!livePath || !candidatePath || !apps.length || livePath === candidatePath) {
    throw new Error('Usage: create-app-maintenance-nginx.mjs <live-config> <candidate-config> <app...>')
  }
  await writeFile(candidatePath, createAppMaintenanceNginx(await readFile(livePath, 'utf8'), apps), { mode: 0o600 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 })
}
