#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

function tokenizeNginx(source) {
  const tokens = []
  let index = 0
  while (index < source.length) {
    const character = source[index]
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    if (character === '#') {
      while (index < source.length && source[index] !== '\n') index += 1
      continue
    }
    if (character === '"' || character === "'") {
      const start = index
      const quote = character
      let value = quote
      let closed = false
      index += 1
      while (index < source.length) {
        const quotedCharacter = source[index]
        value += quotedCharacter
        index += 1
        if (quotedCharacter === '\\' && index < source.length) {
          value += source[index]
          index += 1
        } else if (quotedCharacter === quote) {
          closed = true
          break
        }
      }
      if (!closed) throw new Error('unterminated quoted string')
      tokens.push({ end: index, start, value })
      continue
    }
    if (['{', '}', ';'].includes(character)) {
      tokens.push({ end: index + 1, start: index, value: character })
      index += 1
      continue
    }

    const start = index
    let value = ''
    while (index < source.length) {
      const tokenCharacter = source[index]
      if (tokenCharacter === '\\' && index + 1 < source.length) {
        value += tokenCharacter + source[index + 1]
        index += 2
        continue
      }
      if (/\s/.test(tokenCharacter) || ['#', '{', '}', ';'].includes(tokenCharacter)) break
      value += tokenCharacter
      index += 1
    }
    if (value) tokens.push({ end: index, start, value })
  }
  return tokens
}

function pairBraces(tokens) {
  const stack = []
  const pairs = new Map()
  tokens.forEach((token, index) => {
    if (token.value === '{') stack.push(index)
    if (token.value !== '}') return
    const openingIndex = stack.pop()
    if (openingIndex === undefined) throw new Error(`unexpected closing brace at token ${index + 1}`)
    pairs.set(openingIndex, index)
  })
  if (stack.length > 0) throw new Error(`unclosed block at token ${stack.at(-1) + 1}`)
  return pairs
}

function stripMatchingQuotes(value) {
  if (value.length < 2) return value
  const first = value[0]
  return (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value
}

function isTradaLocation(headerValues) {
  const modifier = ['=', '^~', '~', '~*'].includes(headerValues[1]) ? headerValues[1] : ''
  const specification = stripMatchingQuotes(headerValues.slice(modifier ? 2 : 1).join(' ')).toLowerCase()
  if (!specification) return false
  if (modifier === '~' || modifier === '~*') {
    if (!specification.startsWith('^/trada')) return false
    const remainder = specification.slice('^/trada'.length)
    return remainder === '' || remainder.startsWith('/') || remainder.startsWith('$') ||
      /^\(\?(?:(?:<[^>]+>)|:)?\//.test(remainder) || /^\(\//.test(remainder)
  }
  return specification === '/trada' || specification.startsWith('/trada/')
}

function locationBlocks(source) {
  const tokens = tokenizeNginx(source)
  const pairs = pairBraces(tokens)
  const blocks = []
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== 'location') continue
    if (index > 0 && !['{', '}', ';'].includes(tokens[index - 1].value)) continue
    let openingIndex = index + 1
    while (openingIndex < tokens.length && tokens[openingIndex].value !== '{') {
      if ([';', '}'].includes(tokens[openingIndex].value)) {
        throw new Error(`location directive at token ${index + 1} has no block`)
      }
      openingIndex += 1
    }
    const closingIndex = pairs.get(openingIndex)
    if (closingIndex === undefined) throw new Error(`location directive at token ${index + 1} has an unclosed block`)
    const headerValues = tokens.slice(index, openingIndex).map((token) => token.value)
    blocks.push({
      closeEnd: tokens[closingIndex].end,
      closeStart: tokens[closingIndex].start,
      headerStart: tokens[index].start,
      headerValues,
      managed: isTradaLocation(headerValues),
      openEnd: tokens[openingIndex].end,
      openStart: tokens[openingIndex].start,
    })
  }
  return blocks
}

function namedBlocks(source, directiveName) {
  const tokens = tokenizeNginx(source)
  const pairs = pairBraces(tokens)
  const blocks = []
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== directiveName) continue
    if (index > 0 && !['{', '}', ';'].includes(tokens[index - 1].value)) continue
    let openingIndex = index + 1
    while (openingIndex < tokens.length && tokens[openingIndex].value !== '{') {
      if ([';', '}'].includes(tokens[openingIndex].value)) {
        throw new Error(`${directiveName} directive at token ${index + 1} has no block`)
      }
      openingIndex += 1
    }
    const closingIndex = pairs.get(openingIndex)
    if (closingIndex === undefined) {
      throw new Error(`${directiveName} directive at token ${index + 1} has an unclosed block`)
    }
    blocks.push({
      closeEnd: tokens[closingIndex].end,
      openEnd: tokens[openingIndex].end,
      openStart: tokens[openingIndex].start,
    })
  }
  return blocks
}

const universalMaintenanceHeader = ['location', '~', '^/trada(?:/|$)']

function isUniversalMaintenanceLocation(source) {
  const tokens = tokenizeNginx(source)
  const pairs = pairBraces(tokens)
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== 'location') continue
    let openingIndex = index + 1
    while (openingIndex < tokens.length && tokens[openingIndex].value !== '{') openingIndex += 1
    if (!pairs.has(openingIndex)) continue
    const header = tokens.slice(index, openingIndex).map((token) => token.value)
    if (header.length === universalMaintenanceHeader.length &&
      header.every((value, headerIndex) => value === universalMaintenanceHeader[headerIndex])) {
      return true
    }
  }
  return false
}

export function createTradaMaintenanceNginx(source) {
  const locations = locationBlocks(source)
  const internalPath = '/trada/folio/internal/consumers/'
  // Preserve the existing authenticated consumer transport, never a public route.
  // ^~ keeps the universal maintenance regex from shadowing its original ACL.
  const internal = locations.filter(block => {
    if (!['location ' + internalPath, 'location ^~ ' + internalPath].includes(block.headerValues.join(' '))) return false
    const directives = tokenizeNginx(source.slice(block.openEnd, block.closeStart)).map(token => token.value).join(' ')
    const allowed = [...directives.matchAll(/(?:^|; )allow ([^;]+) ;/g)].map(match => match[1].trim())
    return allowed.length > 0 && allowed.every(value => ['127.0.0.1', '::1', '172.16.0.0/12'].includes(value))
      && /(?:^|; )deny all ;/.test(directives)
      && !/satisfy|auth_request|if|\{|\}/.test(directives)
      && (directives.match(/proxy_pass /g) ?? []).length === 1
      && directives.includes('proxy_pass http://127.0.0.1:8797/internal/consumers/ ;')
  })
  const managed = locations.filter(block => block.managed && !internal.includes(block))
  if (managed.length === 0) throw new Error('live Nginx config has no /trada location to gate')
  if (isUniversalMaintenanceLocation(source)) {
    throw new Error('live Nginx config already contains the reserved universal Trada maintenance location')
  }
  const servers = namedBlocks(source, 'server')
  const managedServers = servers.filter((server) => managed.some((block) => (
    server.openStart < block.openStart && block.closeEnd < server.closeEnd
  )))
  if (managedServers.length === 0) {
    throw new Error('live Nginx config has no server block containing a /trada location')
  }
  const outermost = managed.filter((candidate) => !managed.some((ancestor) => (
    ancestor !== candidate &&
    ancestor.openStart < candidate.openStart &&
    candidate.closeEnd < ancestor.closeEnd
  )))
  const replacement = [
    '',
    '    # TRADA_MAINTENANCE_GATE',
    '    add_header Retry-After "60" always;',
    '    add_header Cache-Control "no-store" always;',
    '    add_header X-Content-Type-Options "nosniff" always;',
    '    add_header X-Frame-Options "SAMEORIGIN" always;',
    '    add_header Referrer-Policy "strict-origin-when-cross-origin" always;',
    '    add_header Strict-Transport-Security "max-age=31536000" always;',
    '    add_header Content-Security-Policy "default-src \'self\'; base-uri \'self\'; object-src \'none\'; frame-ancestors \'self\'; form-action \'self\'; img-src \'self\' data: blob:; font-src \'self\' data:; style-src \'self\' \'unsafe-inline\'; script-src \'self\' \'sha256-OTbS8xcmKKeen0Zm1XogLn0KUfHc1wdBnNYDbw0GGhY=\'; connect-src \'self\'; worker-src \'self\' blob:; frame-src \'self\' blob:" always;',
    '    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;',
    '    return 503;',
    '  ',
  ].join('\n')

  const universalGate = [
    '',
    '  # TRADA_MAINTENANCE_UNIVERSAL_GATE',
    '  location ~ ^/trada(?:/|$) {',
    '    # TRADA_MAINTENANCE_GATE',
    '    add_header Retry-After "60" always;',
    '    add_header Cache-Control "no-store" always;',
    '    add_header X-Content-Type-Options "nosniff" always;',
    '    add_header X-Frame-Options "SAMEORIGIN" always;',
    '    add_header Referrer-Policy "strict-origin-when-cross-origin" always;',
    '    add_header Strict-Transport-Security "max-age=31536000" always;',
    '    add_header Content-Security-Policy "default-src \'self\'; base-uri \'self\'; object-src \'none\'; frame-ancestors \'self\'; form-action \'self\'; img-src \'self\' data: blob:; font-src \'self\' data:; style-src \'self\' \'unsafe-inline\'; script-src \'self\' \'sha256-OTbS8xcmKKeen0Zm1XogLn0KUfHc1wdBnNYDbw0GGhY=\'; connect-src \'self\'; worker-src \'self\' blob:; frame-src \'self\' blob:" always;',
    '    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;',
    '    return 503;',
    '  }',
    '',
  ].join('\n')

  const edits = [
    ...internal.map(block => ({ start: block.headerStart, end: block.openStart, replacement: `location ^~ ${internalPath} ` })),
    ...outermost.map((block) => ({ end: block.closeStart, replacement, start: block.openEnd })),
    ...managedServers.map((server) => ({ end: server.openEnd, replacement: universalGate, start: server.openEnd })),
  ].sort((left, right) => right.start - left.start)

  let candidate = source
  for (const edit of edits) {
    candidate = candidate.slice(0, edit.start) + edit.replacement + candidate.slice(edit.end)
  }
  return candidate
}

async function main() {
  const [livePath, candidatePath, ...extra] = process.argv.slice(2)
  if (!livePath || !candidatePath || extra.length > 0 || livePath === candidatePath) {
    throw new Error('Usage: create-trada-maintenance-nginx.mjs <live-config> <candidate-config>')
  }
  const source = await readFile(livePath, 'utf8')
  await writeFile(candidatePath, createTradaMaintenanceNginx(source), { mode: 0o600 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
