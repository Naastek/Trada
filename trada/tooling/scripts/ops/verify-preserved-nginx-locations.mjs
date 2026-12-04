import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { maintenanceContentType, maintenanceResponse } from './trada-maintenance-page.mjs'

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
      const quote = character
      let token = quote
      let closed = false
      index += 1
      while (index < source.length) {
        const quotedCharacter = source[index]
        token += quotedCharacter
        index += 1
        if (quotedCharacter === '\\' && index < source.length) {
          token += source[index]
          index += 1
        } else if (quotedCharacter === quote) {
          closed = true
          break
        }
      }
      if (!closed) throw new Error('unterminated quoted string')
      tokens.push(token)
      continue
    }
    if (character === '{' || character === '}' || character === ';') {
      tokens.push(character)
      index += 1
      continue
    }

    let token = ''
    while (index < source.length) {
      const tokenCharacter = source[index]
      if (tokenCharacter === '\\' && index + 1 < source.length) {
        token += tokenCharacter + source[index + 1]
        index += 2
        continue
      }
      if (/\s/.test(tokenCharacter) || ['#', '{', '}', ';'].includes(tokenCharacter)) break
      token += tokenCharacter
      index += 1
    }
    if (token) tokens.push(token)
  }
  return tokens
}

function pairBraces(tokens) {
  const stack = []
  const pairs = new Map()
  tokens.forEach((token, index) => {
    if (token === '{') stack.push(index)
    if (token !== '}') return
    const openingIndex = stack.pop()
    if (openingIndex === undefined) throw new Error(`unexpected closing brace at token ${index + 1}`)
    pairs.set(openingIndex, index)
  })
  if (stack.length > 0) throw new Error(`unclosed block at token ${stack.at(-1) + 1}`)
  return pairs
}

function parseDirectiveRange(tokens, bracePairs, start, end) {
  const directives = []
  let index = start
  while (index < end) {
    if (tokens[index] === '}') throw new Error(`unexpected closing brace at token ${index + 1}`)
    const headerStart = index
    while (index < end && ![';', '{', '}'].includes(tokens[index])) index += 1
    if (index === headerStart) throw new Error(`empty directive at token ${index + 1}`)
    const headerTokens = tokens.slice(headerStart, index)
    if (tokens[index] === ';') {
      directives.push({ children: null, headerTokens })
      index += 1
      continue
    }
    if (tokens[index] !== '{') throw new Error(`directive ${headerTokens.join(' ')} has no terminator`)
    const closingIndex = bracePairs.get(index)
    if (closingIndex === undefined || closingIndex > end) {
      throw new Error(`directive ${headerTokens.join(' ')} has an unclosed block`)
    }
    directives.push({
      children: parseDirectiveRange(tokens, bracePairs, index + 1, closingIndex),
      headerTokens,
    })
    index = closingIndex + 1
  }
  return directives
}

function parseNginx(source) {
  const tokens = tokenizeNginx(source)
  return parseDirectiveRange(tokens, pairBraces(tokens), 0, tokens.length)
}

function stripMatchingQuotes(value) {
  if (value.length < 2) return value
  const first = value[0]
  return (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1, -1)
    : value
}

function managedLiteralPath(specification) {
  const normalized = stripMatchingQuotes(specification).toLowerCase()
  return ['/trada', '/internal/passauth'].some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}

function managedRegexPath(specification) {
  const normalized = stripMatchingQuotes(specification).toLowerCase()
  return ['/trada', '/internal/passauth'].some((prefix) => {
    const anchoredPrefix = `^${prefix}`
    if (!normalized.startsWith(anchoredPrefix)) return false
    const remainder = normalized.slice(anchoredPrefix.length)
    return remainder === '' || remainder.startsWith('/') || remainder.startsWith('$') ||
      /^\(\?(?:(?:<[^>]+>)|:)?\//.test(remainder) || /^\(\//.test(remainder)
  })
}

function isTradaManagedLocation(headerTokens) {
  if (headerTokens[0] !== 'location') return false
  const modifier = ['=', '^~', '~', '~*'].includes(headerTokens[1]) ? headerTokens[1] : ''
  const specification = headerTokens.slice(modifier ? 2 : 1).join(' ')
  if (!specification) return false
  return modifier === '~' || modifier === '~*'
    ? managedRegexPath(specification)
    : managedLiteralPath(specification)
}

function isTradaPublicLocation(headerTokens) {
  if (headerTokens[0] !== 'location') return false
  const modifier = ['=', '^~', '~', '~*'].includes(headerTokens[1]) ? headerTokens[1] : ''
  const specification = stripMatchingQuotes(headerTokens.slice(modifier ? 2 : 1).join(' ')).toLowerCase()
  if (!specification) return false
  if (modifier === '~' || modifier === '~*') {
    if (!specification.startsWith('^/trada')) return false
    const remainder = specification.slice('^/trada'.length)
    return remainder === '' || remainder.startsWith('/') || remainder.startsWith('$') ||
      /^\(\?(?:(?:<[^>]+>)|:)?\//.test(remainder) || /^\(\//.test(remainder)
  }
  return specification === '/trada' || specification.startsWith('/trada/')
}

function headerKey(node) {
  return node.headerTokens.join('\u001f')
}

function projectedManagedDescendant(node) {
  if (node.headerTokens[0] === 'location') {
    if (!isTradaManagedLocation(node.headerTokens)) return projectedNonManagedLocation(node)
    const descendants = (node.children ?? []).map(projectedManagedDescendant).filter(Boolean)
    if (descendants.length === 0) return null
    return `managed-ancestor\u001d${headerKey(node)}\u001d{${descendants.join('\u001e')}}`
  }
  if (!node.children) return null
  const descendants = node.children.map(projectedManagedDescendant).filter(Boolean)
  if (descendants.length === 0) return null
  return `ancestor\u001d${headerKey(node)}\u001d{${descendants.join('\u001e')}}`
}

function projectedPreservedNode(node) {
  if (node.headerTokens[0] === 'location') {
    return isTradaManagedLocation(node.headerTokens)
      ? projectedManagedLocation(node)
      : projectedNonManagedLocation(node)
  }
  if (!node.children) return `directive\u001d${headerKey(node)}`
  const children = node.children.map(projectedPreservedNode).filter(Boolean)
  return `block\u001d${headerKey(node)}\u001d{${children.join('\u001e')}}`
}

function projectedNonManagedLocation(node) {
  const children = (node.children ?? []).map(projectedPreservedNode).filter(Boolean)
  return `preserved-location\u001d${headerKey(node)}\u001d{${children.join('\u001e')}}`
}

function projectedManagedLocation(node) {
  const preservedDescendants = (node.children ?? []).map(projectedManagedDescendant).filter(Boolean)
  return `managed-location\u001d${headerKey(node)}\u001d{${preservedDescendants.join('\u001e')}}`
}

function collectDirectives(nodes, name, result = []) {
  for (const node of nodes) {
    if (node.headerTokens[0] === name) result.push(node)
    if (node.children) collectDirectives(node.children, name, result)
  }
  return result
}

const maintenanceGateHeader = ['location', '~', '^/trada(?:/|$)']
const maintenanceGateBody = [
  ['add_header', 'Retry-After', '"60"', 'always'],
  ['add_header', 'Cache-Control', '"no-store"', 'always'],
  ['add_header', 'X-Content-Type-Options', '"nosniff"', 'always'],
  ['add_header', 'X-Frame-Options', '"SAMEORIGIN"', 'always'],
  ['add_header', 'Referrer-Policy', '"strict-origin-when-cross-origin"', 'always'],
  ['add_header', 'Strict-Transport-Security', '"max-age=31536000"', 'always'],
  ['add_header', 'Content-Security-Policy', '"default-src \'self\'; base-uri \'self\'; object-src \'none\'; frame-ancestors \'self\'; form-action \'self\'; img-src \'self\' data: blob:; font-src \'self\' data:; style-src \'self\' \'unsafe-inline\'; script-src \'self\' \'sha256-OTbS8xcmKKeen0Zm1XogLn0KUfHc1wdBnNYDbw0GGhY=\'; connect-src \'self\'; worker-src \'self\' blob:; frame-src \'self\' blob:"', 'always'],
  ['add_header', 'Permissions-Policy', '"camera=(), microphone=(), geolocation=(), payment=(), usb=()"', 'always'],
  ['return', '503'],
]

const brandedMaintenanceGateBody = [
  ...maintenanceGateBody.slice(0, -1),
  ['default_type', maintenanceContentType],
  ['return', '503', maintenanceResponse.slice('return 503 '.length)],
]

function arraysEqual(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function isMaintenanceGateHeader(node) {
  return arraysEqual(node.headerTokens, maintenanceGateHeader) || arraysEqual(node.headerTokens, ['location', '~', '^/trada(?:/|$)(?!folio/internal/consumers/)'])
}

function isExactMaintenanceGate(node) {
  return isMaintenanceGateHeader(node) && [maintenanceGateBody, brandedMaintenanceGateBody].some(
    (body) => node.children?.length === body.length && node.children.every(
      (child, index) => child.children === null && arraysEqual(child.headerTokens, body[index]),
    ),
  )
}

function containsTradaPublicLocation(nodes) {
  return nodes.some((node) => (
    (node.headerTokens[0] === 'location' && isTradaPublicLocation(node.headerTokens)) ||
    (node.children && containsTradaPublicLocation(node.children))
  ))
}

function removeVerifiedMaintenanceGates(root) {
  const servers = collectDirectives(root, 'server')
  for (const server of servers) {
    const children = server.children ?? []
    const gateIndexes = children.flatMap((node, index) => isMaintenanceGateHeader(node) ? [index] : [])
    const nonGateChildren = children.filter((_, index) => !gateIndexes.includes(index))
    const managesTrada = containsTradaPublicLocation(nonGateChildren)
    if (!managesTrada && gateIndexes.length > 0) {
      throw new Error('maintenance gate appears in a server that has no Trada location')
    }
    if (managesTrada && (gateIndexes.length !== 1 || gateIndexes[0] !== 0)) {
      throw new Error('each Trada server must have exactly one maintenance gate as its first directive')
    }
    if (gateIndexes.length === 1 && !isExactMaintenanceGate(children[gateIndexes[0]])) {
      throw new Error('maintenance gate body is not the exact fail-closed 503 policy')
    }
    server.children = nonGateChildren
  }
  return root
}

function configurationPreservationKey(source, { allowMaintenanceGate = false } = {}) {
  const parsedRoot = parseNginx(source)
  const root = allowMaintenanceGate ? removeVerifiedMaintenanceGates(parsedRoot) : parsedRoot
  const servers = collectDirectives(root, 'server')
  if (servers.length === 0) throw new Error('configuration has no server block')
  return root.map(projectedPreservedNode).join('\u001c')
}

function isManagedLocationNode(node) {
  return node.headerTokens[0] === 'location' && isTradaManagedLocation(node.headerTokens)
}

function assertManagedLocationAdditionIsSafe(node) {
  const preservedDescendants = (node.children ?? []).map(projectedManagedDescendant).filter(Boolean)
  if (preservedDescendants.length > 0) {
    throw new Error('new Trada-managed location contains preserved nested structure')
  }
}

function isAllowedHttp2ListenUpgrade(liveNode, candidateNode) {
  if (liveNode.children !== null || candidateNode.children !== null) return false
  if (liveNode.headerTokens[0] !== 'listen' || candidateNode.headerTokens[0] !== 'listen') return false
  if (!liveNode.headerTokens.includes('ssl') || liveNode.headerTokens.includes('http2')) return false
  const candidateWithoutHttp2 = candidateNode.headerTokens.filter((token) => token !== 'http2')
  return candidateNode.headerTokens.length === candidateWithoutHttp2.length + 1 &&
    arraysEqual(liveNode.headerTokens, candidateWithoutHttp2)
}

// Temporary allowlist strictly scoped to retiring the 6 ButterCheck routes (TRADA-6).
// Retirement condition: remove this allowlist after ButterCheck routes are removed from production Nginx.
const RETIRED_TRADA_LOCATION_HEADERS = new Set([
  ['location', '=', '/trada/buttercheck'].join('\u001f'),
  ['location', '/trada/buttercheck/api/'].join('\u001f'),
  ['location', '~', '^/trada/buttercheck/assets/.*\\.mjs$'].join('\u001f'),
  ['location', '/trada/buttercheck/assets/'].join('\u001f'),
  ['location', '=', '/trada/buttercheck/release-metadata.json'].join('\u001f'),
  ['location', '/trada/buttercheck/'].join('\u001f'),
])

function isTerminal404Leaf(node) {
  return node.children?.length === 1 &&
    node.children[0].children === null &&
    node.children[0].headerTokens.join(' ') === 'return 404'
}

function hasTerminalTrada404Fallback(nodes) {
  return nodes.some((node) => (
    node.headerTokens.join(' ') === 'location /trada/' &&
    isTerminal404Leaf(node)
  ))
}

function isAllowedRetiredTradaLeaf(liveNode, candidateNodes) {
  if (!isTradaPublicLocation(liveNode.headerTokens)) return false
  if (projectedManagedDescendant(liveNode) !== null) return false
  if (!hasTerminalTrada404Fallback(candidateNodes)) return false
  if (candidateNodes.some((node) => headerKey(node) === headerKey(liveNode))) return false
  if (isTerminal404Leaf(liveNode) && liveNode.headerTokens.some((token) => token.includes('/trada/'))) {
    return true
  }
  return RETIRED_TRADA_LOCATION_HEADERS.has(headerKey(liveNode))
}

function assertOnlyManagedLocationAdditions(liveNodes, candidateNodes, { allowAdditionsHere = false, preserveExisting = false } = {}) {
  let candidateIndex = 0

  for (const liveNode of liveNodes) {
    const liveManaged = isManagedLocationNode(liveNode)
    // Only terminal 404 public leaves or the explicitly retired ButterCheck routes
    // may be removed, and only when the terminal /trada/ 404 fallback remains intact.
    if (!preserveExisting && allowAdditionsHere && liveManaged &&
      isAllowedRetiredTradaLeaf(liveNode, candidateNodes)) continue
    while (candidateIndex < candidateNodes.length && isManagedLocationNode(candidateNodes[candidateIndex]) &&
      (!liveManaged || headerKey(candidateNodes[candidateIndex]) !== headerKey(liveNode))) {
      if (!allowAdditionsHere) {
        throw new Error('new Trada-managed locations are allowed only as direct children of an existing Trada server')
      }
      assertManagedLocationAdditionIsSafe(candidateNodes[candidateIndex])
      candidateIndex += 1
    }

    const candidateNode = candidateNodes[candidateIndex]
    const allowedListenUpgrade = !preserveExisting && allowAdditionsHere && !liveManaged &&
      Boolean(candidateNode) && isAllowedHttp2ListenUpgrade(liveNode, candidateNode)
    if (!candidateNode || (!allowedListenUpgrade && headerKey(candidateNode) !== headerKey(liveNode)) ||
      isManagedLocationNode(candidateNode) !== liveManaged) {
      throw new Error('candidate removed, moved, or reordered an existing directive or location')
    }

    if (liveManaged) {
      if (preserveExisting && JSON.stringify(liveNode) !== JSON.stringify(candidateNode)) {
        throw new Error('candidate edited an existing Trada-managed location')
      }
      if (projectedManagedLocation(liveNode) !== projectedManagedLocation(candidateNode)) {
        throw new Error('candidate changed preserved nested structure inside an existing Trada-managed location')
      }
    } else if (Boolean(liveNode.children) !== Boolean(candidateNode.children)) {
      throw new Error('candidate changed a preserved directive between block and leaf form')
    } else if (liveNode.children) {
      const childScopeAllowsAdditions = liveNode.headerTokens[0] === 'server' &&
        liveNode.children.some(isManagedLocationNode)
      assertOnlyManagedLocationAdditions(liveNode.children, candidateNode.children, {
        allowAdditionsHere: childScopeAllowsAdditions,
        preserveExisting,
      })
    }
    candidateIndex += 1
  }

  while (candidateIndex < candidateNodes.length) {
    const candidateNode = candidateNodes[candidateIndex]
    if (!isManagedLocationNode(candidateNode)) {
      throw new Error('candidate added a non-Trada directive or location')
    }
    if (!allowAdditionsHere) {
      throw new Error('new Trada-managed locations are allowed only as direct children of an existing Trada server')
    }
    assertManagedLocationAdditionIsSafe(candidateNode)
    candidateIndex += 1
  }
}

function parsedConfiguration(source, { allowMaintenanceGate = false } = {}) {
  const parsedRoot = parseNginx(source)
  const root = allowMaintenanceGate ? removeVerifiedMaintenanceGates(parsedRoot) : parsedRoot
  if (collectDirectives(root, 'server').length === 0) throw new Error('configuration has no server block')
  return root
}

export function verifyPreservedNonTradaLocations(
  liveSource,
  candidateSource,
  {
    allowLiveMaintenanceGate = false,
    allowMaintenanceGate = false,
    allowManagedLocationAdditions = false,
  } = {},
) {
  if (allowManagedLocationAdditions) {
    const liveRoot = parsedConfiguration(liveSource, { allowMaintenanceGate: allowLiveMaintenanceGate })
    const candidateRoot = parsedConfiguration(candidateSource, { allowMaintenanceGate })
    assertOnlyManagedLocationAdditions(liveRoot, candidateRoot)
    return
  }
  if (configurationPreservationKey(liveSource, { allowMaintenanceGate: allowLiveMaintenanceGate }) !==
    configurationPreservationKey(candidateSource, { allowMaintenanceGate })) {
    throw new Error(
      'candidate does not exactly preserve non-Trada content, the full Nginx root tree, top-level directive/server order, or location structure outside Trada-managed location bodies',
    )
  }
}

export function verifyManagedNginxRelease(live, candidate, liveHash, candidateHash) {
  const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (hash(live) !== liveHash || hash(candidate) !== candidateHash) {
    throw new Error('Nginx configuration does not match the release inventories')
  }
  assertOnlyManagedLocationAdditions(
    parsedConfiguration(live.toString('utf8')),
    parsedConfiguration(candidate.toString('utf8')),
    { preserveExisting: true },
  )
}

async function main() {
  const [livePath, candidatePath, ...options] = process.argv.slice(2)
  const allowedOptions = new Set([
    '--allow-live-maintenance-gate',
    '--allow-maintenance-gate',
    '--allow-managed-location-additions',
  ])
  if (!livePath || !candidatePath || options.some((option) => !allowedOptions.has(option)) ||
    options.length !== new Set(options).size) {
    throw new Error(
      'Usage: verify-preserved-nginx-locations.mjs <live-config> <candidate-config> [--allow-live-maintenance-gate] [--allow-maintenance-gate] [--allow-managed-location-additions]',
    )
  }
  const [liveSource, candidateSource] = await Promise.all([
    readFile(livePath, 'utf8'),
    readFile(candidatePath, 'utf8'),
  ])
  verifyPreservedNonTradaLocations(liveSource, candidateSource, {
    allowLiveMaintenanceGate: options.includes('--allow-live-maintenance-gate'),
    allowMaintenanceGate: options.includes('--allow-maintenance-gate'),
    allowManagedLocationAdditions: options.includes('--allow-managed-location-additions'),
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`Nginx non-Trada location preservation check failed: ${message}`)
    process.exitCode = 1
  })
}
