import path from 'node:path'

import { readNoFollow } from './scaffold-trada-fs.mjs'

const manifestRelativePath = 'trada/foundation/shared/src/app-manifest.json'

const reservedPublicRoutePaths = new Set(['/trada/login', '/trada/account-center'])

const aggregateScripts = [
  { names: ['build:web:apps', 'build:web'], layer: 'frontend', commandFor: (workspace, scriptName) => `npm --workspace ./${workspace} run ${scriptName.endsWith(':apps') ? 'build:workspace' : 'build'}` },
  { names: ['build:api:apps', 'build:api'], layer: 'backend', commandFor: (workspace, scriptName) => `npm --workspace ./${workspace} run ${scriptName.endsWith(':apps') ? 'build:workspace' : 'build'}` },
  { names: ['lint:web:prepared','lint:web'], layer: 'frontend', commandFor: (workspace) => `npm --workspace ./${workspace} run lint --if-present` },
  { names: ['lint:api:prepared','lint:api'], layer: 'backend', commandFor: (workspace) => `npm --workspace ./${workspace} run lint --if-present` },
  { names: ['test:web:prepared','test:web'], layer: 'frontend', commandFor: (workspace) => `npm --workspace ./${workspace} run test:run --if-present` },
  { names: ['test:api:prepared','test:api'], layer: 'backend', commandFor: (workspace) => `npm --workspace ./${workspace} run test:run --if-present` },
]

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required`)
  }
  return value.trim()
}

function validateKey(value) {
  const key = requiredText(value, 'key')
  if (!/^[a-z][a-z0-9-]*$/.test(key)) {
    throw new Error('key must be lowercase kebab-case and may not contain traversal characters')
  }
  if (key.length > 48) {
    throw new Error('key must be 48 characters or fewer')
  }
  return key
}

function validateLabel(value) {
  const label = requiredText(value, 'label')
  if (label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) {
    throw new Error('label must be 100 characters or fewer and contain no control characters')
  }
  return label
}

function validatePort(value) {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('port must be an integer between 1 and 65535')
  }
  return port
}

function validateRoutePath(value, field, trailingSlash) {
  const routePath = requiredText(value, field)
  if (!routePath.startsWith('/') || routePath.includes('\\') || routePath.includes('?') || routePath.includes('#')) {
    throw new Error(`${field} must be an absolute URL path without query, hash, or backslash characters`)
  }
  if (routePath.includes('%')) {
    throw new Error(`${field} may not contain encoded path characters`)
  }
  if (routePath.includes('//') || routePath.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`${field} may not contain traversal or empty path segments`)
  }
  if (trailingSlash !== routePath.endsWith('/')) {
    throw new Error(`${field} must ${trailingSlash ? '' : 'not '}end with a slash`)
  }
  if (path.posix.normalize(routePath) !== routePath) {
    throw new Error(`${field} must be a normalized path without traversal`)
  }
  return routePath
}

function pathsOverlap(left, right) {
  const leftSegments = left.replace(/^\//, '').replace(/\/$/, '').split('/')
  const rightSegments = right.replace(/^\//, '').replace(/\/$/, '').split('/')
  const sharedLength = Math.min(leftSegments.length, rightSegments.length)
  return leftSegments.slice(0, sharedLength).every((segment, index) => segment === rightSegments[index])
}

function validateCurrentManifest(manifest) {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.apps)) {
    throw new Error('Current app manifest must contain schemaVersion 1 and an apps array')
  }
  const identities = {
    key: new Set(),
    technicalKey: new Set(),
    localPort: new Set(),
    packageName: new Set(),
    workspace: new Set(),
    publicBasePath: new Set(),
    apiBasePath: new Set(),
  }
  for (const [index, app] of manifest.apps.entries()) {
    if (!isRecord(app) || !isRecord(app.frontend) || !isRecord(app.backend)) {
      throw new Error(`Current app manifest apps[${index}] is invalid`)
    }
    for (const field of ['key', 'technicalKey', 'publicBasePath', 'apiBasePath']) {
      requiredText(app[field], `Current app manifest apps[${index}].${field}`)
    }
    validateKey(app.key)
    validateKey(app.technicalKey)
    validateRoutePath(app.publicBasePath, `Current app manifest apps[${index}].publicBasePath`, true)
    validateRoutePath(app.apiBasePath, `Current app manifest apps[${index}].apiBasePath`, false)
    if (app.apiBasePath !== `${app.publicBasePath.slice(0, -1)}/api`) {
      throw new Error(`Current app manifest apps[${index}] has a non-canonical API path`)
    }
    for (const [layer, workspace] of [['frontend', app.frontend], ['backend', app.backend]]) {
      requiredText(workspace.workspace, `Current app manifest apps[${index}].${layer}.workspace`)
      requiredText(workspace.packageName, `Current app manifest apps[${index}].${layer}.packageName`)
      if (!workspace.workspace.startsWith(`${layer}/apps/`) || workspace.workspace.includes('..')) {
        throw new Error(`Current app manifest apps[${index}].${layer}.workspace is unsafe`)
      }
    }
    const port = validatePort(app.localPort)
    for (const [field, value] of [
      ['key', app.key],
      ['technicalKey', app.technicalKey],
      ['localPort', port],
      ['publicBasePath', app.publicBasePath],
      ['apiBasePath', app.apiBasePath],
      ['packageName', app.frontend.packageName],
      ['packageName', app.backend.packageName],
      ['workspace', app.frontend.workspace],
      ['workspace', app.backend.workspace],
    ]) {
      if (identities[field].has(value)) {
        throw new Error(`Current app manifest has duplicate ${field}: ${value}`)
      }
      identities[field].add(value)
    }
  }
  return manifest
}

function assertNoManifestCollision(manifest, entry) {
  for (const current of manifest.apps) {
    if (current.key === entry.key) throw new Error(`key is already registered: ${entry.key}`)
    if (current.technicalKey === entry.technicalKey) {
      throw new Error(`technicalKey is already registered: ${entry.technicalKey}`)
    }
    if (current.localPort === entry.localPort) throw new Error(`port is already registered: ${entry.localPort}`)
    if (
      current.frontend.packageName === entry.frontend.packageName ||
      current.backend.packageName === entry.frontend.packageName ||
      current.frontend.packageName === entry.backend.packageName ||
      current.backend.packageName === entry.backend.packageName
    ) {
      throw new Error('packageName is already registered')
    }
    if (
      current.frontend.workspace === entry.frontend.workspace ||
      current.backend.workspace === entry.frontend.workspace ||
      current.frontend.workspace === entry.backend.workspace ||
      current.backend.workspace === entry.backend.workspace
    ) {
      throw new Error('workspace is already registered')
    }
    if (pathsOverlap(current.apiBasePath, entry.apiBasePath)) {
      throw new Error(`API path overlaps an existing App: ${current.apiBasePath}`)
    }
    if (pathsOverlap(current.publicBasePath, entry.publicBasePath)) {
      throw new Error(`public path overlaps an existing App: ${current.publicBasePath}`)
    }
  }
}

function workspacePatternCovers(workspaces, workspace) {
  return workspaces.some((pattern) => {
    if (pattern === workspace) return true
    if (!pattern.endsWith('/*')) return false
    const base = pattern.slice(0, -2)
    return path.posix.dirname(workspace) === base
  })
}

function appendAggregateScript(scripts, name, command) {
  const current = scripts[name]
  if (typeof current !== 'string' || !current.trim()) {
    throw new Error(`Root package script ${name} is missing; refusing to invent an aggregate workflow`)
  }
  if (current.includes(command)) {
    throw new Error(`Root package script ${name} already includes the new workspace`)
  }
  scripts[name] = `${current} && ${command}`
}

async function readJsonFile(file, label) {
  let source
  try {
    source = (await readNoFollow(file)).source
  } catch (error) {
    throw new Error(`${label} is unreadable: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return { source, value: JSON.parse(source) }
  } catch (error) {
    throw new Error(`${label} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export { aggregateScripts, appendAggregateScript, assertNoManifestCollision, isRecord, json, manifestRelativePath, readJsonFile, reservedPublicRoutePaths, validateCurrentManifest, validateKey, validateLabel, validatePort, validateRoutePath, workspacePatternCovers }
