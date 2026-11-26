import path from 'node:path'

const dependencySections = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]

const ignoredRootPackageFields = new Set([
  'name',
  'version',
  'description',
  'private',
  'license',
  'author',
  'repository',
  'bugs',
  'homepage',
  'keywords',
  'scripts',
])

const supportedLockfileFields = new Set([
  'name',
  'version',
  'lockfileVersion',
  'requires',
  'packages',
])

const posix = path.posix

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
}

function normalizePackagePath(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  const normalized = posix.normalize(value.replaceAll('\\', '/')).replace(/^\.\//, '')
  return normalized === '.' || normalized.startsWith('../../../') ? null : normalized
}

function validateLock(lock, side) {
  if (!isRecord(lock) || lock.lockfileVersion !== 3 || !isRecord(lock.packages)) {
    throw new Error(`unsupported-lockfile:${side}`)
  }
  if (!isRecord(lock.packages[''])) throw new Error(`missing-root-lock-entry:${side}`)
  return lock.packages
}

function lockMetadataChanges(baseLock, headLock) {
  const fields = new Set([...Object.keys(baseLock), ...Object.keys(headLock)])
  return [...fields]
    .filter((field) => field !== 'packages')
    .filter((field) => !supportedLockfileFields.has(field)
      || stableJson(baseLock[field]) !== stableJson(headLock[field]))
    .map((field) => `lock-metadata:${field}`)
    .sort()
}

function dependencyEdges(entry, sourcePath) {
  if (!isRecord(entry)) throw new Error(`invalid-package-entry:${sourcePath}`)
  const edges = new Map()
  for (const section of dependencySections) {
    if (entry[section] === undefined) continue
    if (!isRecord(entry[section])) throw new Error(`invalid-${section}:${sourcePath}`)
    for (const name of Object.keys(entry[section])) {
      if (!name) throw new Error(`invalid-dependency-name:${sourcePath}`)
      const peerOptional = section === 'peerDependencies' && entry.peerDependenciesMeta?.[name]?.optional === true
      const optional = entry.optional === true || section === 'optionalDependencies' || peerOptional
      const previous = edges.get(name)
      edges.set(name, { name, optional: previous ? previous.optional && optional : optional })
    }
  }
  return [...edges.values()]
}

function workspacePaths(packages) {
  return Object.entries(packages)
    .filter(([packagePath, entry]) => packagePath !== ''
      && !packagePath.startsWith('node_modules/')
      && !packagePath.includes('/node_modules/')
      && isRecord(entry))
    .map(([packagePath]) => packagePath)
    .sort()
}

function rootPackageChanges(basePackage, headPackage) {
  if (!isRecord(basePackage) || !isRecord(headPackage)) {
    throw new Error('invalid-root-package')
  }
  const fields = new Set([...Object.keys(basePackage), ...Object.keys(headPackage)])
  return [...fields]
    .filter((field) => !ignoredRootPackageFields.has(field) && stableJson(basePackage[field]) !== stableJson(headPackage[field]))
    .sort()
}

function resolveDependency(packages, fromPath, dependencyName) {
  let directory = fromPath
  while (true) {
    const candidate = directory
      ? `${directory}/node_modules/${dependencyName}`
      : `node_modules/${dependencyName}`
    if (Object.hasOwn(packages, candidate)) {
      const entry = packages[candidate]
      if (!isRecord(entry)) throw new Error(`invalid-package-entry:${candidate}`)
      if (!entry.link) return [candidate]
      const target = normalizePackagePath(entry.resolved)
      if (!target || !Object.hasOwn(packages, target)) {
        throw new Error(`invalid-workspace-link:${candidate}`)
      }
      return [candidate, target]
    }
    if (!directory) break
    directory = posix.dirname(directory)
    if (directory === '.') directory = ''
  }
  throw new Error(`unresolved-dependency:${fromPath || '<root>'}->${dependencyName}`)
}

function reachesChangedPackage(packages, startPath, changedPaths) {
  const queue = [startPath]
  const visited = new Set()
  while (queue.length > 0) {
    const current = queue.shift()
    if (visited.has(current)) continue
    visited.add(current)
    if (changedPaths.has(current)) return true

    const entry = packages[current]
    for (const { name, optional } of dependencyEdges(entry, current)) {
      try {
        queue.push(...resolveDependency(packages, current, name))
      } catch (error) {
        if (optional && error instanceof Error && error.message.startsWith('unresolved-dependency:')) continue
        throw error
      }
    }
  }
  return false
}

function collectChangedPaths(basePackages, headPackages) {
  const paths = new Set([...Object.keys(basePackages), ...Object.keys(headPackages)])
  return [...paths].filter((packagePath) => stableJson(basePackages[packagePath]) !== stableJson(headPackages[packagePath]))
}

function workspaceLinkTarget(packages, packagePath, workspaces) {
  if (!Object.hasOwn(packages, packagePath)) return null
  const entry = packages[packagePath]
  if (!isRecord(entry) || !entry.link) return null
  const target = normalizePackagePath(entry.resolved)
  return target && workspaces.has(target) ? target : null
}

/**
 * Compute known workspace consumers independently of release classification.
 * Unmapped changes remain visible without discarding the known impact.
 * Invalid lockfile structures or dependency edges throw.
 */
export function calculateDependencyImpact({
  baseLock, headLock, basePackage, headPackage, manifest,
} = {}) {
  if (manifest !== undefined && !isRecord(manifest)) throw new Error('invalid-manifest')
  const basePackages = validateLock(baseLock, 'base')
  const headPackages = validateLock(headLock, 'head')
  const files = new Set()
  const unmapped = new Set(lockMetadataChanges(baseLock, headLock))
  const reasons = new Set()
  for (const field of rootPackageChanges(basePackage, headPackage)) unmapped.add(`root-config:${field}`)
  const changedPaths = new Set(collectChangedPaths(basePackages, headPackages))
  if (changedPaths.has('')) unmapped.add('root-lock-entry')
  const workspaces = new Set([...workspacePaths(basePackages), ...workspacePaths(headPackages)])
  for (const changedPath of changedPaths) {
    if (!changedPath) continue
    const individualChange = new Set([changedPath])
    const reachesRoot = reachesChangedPackage(basePackages, '', individualChange)
      || reachesChangedPackage(headPackages, '', individualChange)
    if (reachesRoot) unmapped.add(`root-dependency:${changedPath}`)
    let owned = false
    for (const workspace of workspaces) {
      const reachesBase = Object.hasOwn(basePackages, workspace) && reachesChangedPackage(basePackages, workspace, individualChange)
      const reachesHead = Object.hasOwn(headPackages, workspace) && reachesChangedPackage(headPackages, workspace, individualChange)
      if (!reachesBase && !reachesHead) continue
      owned = true
      files.add(`${workspace}/package.json`)
    }
    for (const target of [
      workspaceLinkTarget(basePackages, changedPath, workspaces),
      workspaceLinkTarget(headPackages, changedPath, workspaces),
    ]) {
      if (!target) continue
      owned = true
      files.add(`${target}/package.json`)
    }
    if (!owned && !reachesRoot) unmapped.add(`unowned-dependency:${changedPath}`)
    reasons.add(`dependency:${changedPath}`)
  }
  return { files: [...files].sort(), unmapped: [...unmapped].sort(), reasons: [...reasons].sort() }
}

/** Release policy: only fully workspace-owned changes return to path classification. */
export function analyzeDependencyChanges(input = {}) {
  try {
    const impact = calculateDependencyImpact(input)
    if (impact.unmapped.length) return { safe: false, files: [], reasons: impact.unmapped }
    return { safe: true, files: impact.files, reasons: impact.reasons }
  } catch (error) {
    return { safe: false, files: [], reasons: [error instanceof Error ? error.message : 'dependency-analysis-failed'] }
  }
}
