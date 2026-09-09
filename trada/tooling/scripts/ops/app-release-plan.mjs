#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { planFrontendRelease, validateInventory } from './frontend-release-plan.mjs'

const BUSINESS_KIND = 'business-app'
const MARKDOWN = /\.(?:md|mdx)$/i
const ROOT_DOCUMENTS = new Set(['README.md', 'AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'SECURITY.md'])
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i
const TEST_FILE = /(?:\.(?:test|spec)|(?:^|\/)tests?\/).*[cm]?[jt]sx?$/i
const STARTUP_OR_SCHEMA_FILE = /(?:^|\/)(?:index|repository|runtimeConfig|bootstrap|seed|migrate|migration|schema|database|drizzle)(?:\.[cm]?[jt]sx?)?$/i

function full(reasons) {
  return { mode: 'full', apps: [], reasons: [...new Set(reasons)].sort() }
}

function ordinaryDocumentation(sourcePath) {
  if (MARKDOWN.test(sourcePath) && sourcePath.startsWith('trada/docs/')) return !sourcePath.startsWith('trada/docs/ops/')
  return MARKDOWN.test(sourcePath) && (sourcePath.startsWith('docs/')
    ? !sourcePath.startsWith('docs/ops/')
    : !sourcePath.includes('/') && ROOT_DOCUMENTS.has(sourcePath))
}

function changedPaths(baseline, candidate) {
  return [...new Set([...Object.keys(baseline.files), ...Object.keys(candidate.files)])]
    .filter((sourcePath) => baseline.files[sourcePath] !== candidate.files[sourcePath])
    .sort()
}

function manifestApps(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.apps)) throw new Error('invalid manifest')
  const keys = new Set()
  const prefixes = new Set()
  const apps = []
  for (const entry of manifest.apps) {
    if (!entry || typeof entry !== 'object' || entry.runtimeEnabled !== true) continue
    if (typeof entry.key !== 'string' || keys.has(entry.key) || !entry.frontend || !entry.backend) throw new Error('invalid manifest app')
    const frontendRoots = entry.frontend.sourceRoots
    const backendRoots = entry.backend.sourceRoots
    if (!Array.isArray(frontendRoots) || !Array.isArray(backendRoots)
      || typeof entry.frontend.workspace !== 'string' || typeof entry.backend.workspace !== 'string') throw new Error('invalid manifest source roots')
    const toPrefixes = (workspace, roots, side) => roots.map((root) => {
      if (typeof root !== 'string' || !root || root.includes('..') || root.startsWith('/')) throw new Error('invalid manifest source root')
      const prefix = `${workspace}/${root}/`
      const unique = `${side}:${prefix}`
      if (prefixes.has(unique)) throw new Error('overlapping manifest source roots')
      prefixes.add(unique)
      return prefix
    })
    keys.add(entry.key)
    apps.push({
      key: entry.key,
      kind: entry.kind,
      frontendPrefixes: toPrefixes(entry.frontend.workspace, frontendRoots, 'frontend'),
      backendPrefixes: toPrefixes(entry.backend.workspace, backendRoots, 'backend'),
    })
  }
  if (!apps.length) throw new Error('manifest has no runtime apps')
  return apps
}

function appForPath(sourcePath, apps, side) {
  const matches = apps.filter((app) => app[`${side}Prefixes`].some((prefix) => sourcePath.startsWith(prefix)))
  if (matches.length > 1) throw new Error('overlapping manifest source roots')
  return matches[0] ?? null
}

function backendPathKind(sourcePath, app) {
  if (!SOURCE_FILE.test(sourcePath)) return 'unsafe'
  const prefix = app.backendPrefixes.find((candidate) => sourcePath.startsWith(candidate))
  const relative = sourcePath.slice(prefix.length)
  // A release that changes startup, migration, seed, or schema code can alter
  // persistent data before ordinary request handling starts. SQLite Apps keep
  // some schema work in repository.ts; treating that filename uniformly as
  // startup code also protects future Apps that adopt the same pattern.
  if (relative.startsWith('scripts/') || relative.startsWith('db/') || STARTUP_OR_SCHEMA_FILE.test(relative)) return 'unsafe'
  if (TEST_FILE.test(relative)) return 'test'
  return 'runtime'
}

/**
 * Classify a release candidate for a business-App frontend/backend update.
 * The established frontend planner remains the source of truth whenever no
 * eligible backend runtime source changed, preserving its existing behaviour.
 */
export function planAppRelease(baselineValue, candidateValue, manifestValue) {
  let baseline
  let candidate
  let apps
  try {
    baseline = validateInventory(baselineValue)
    candidate = validateInventory(candidateValue)
    apps = manifestApps(manifestValue)
  } catch {
    return planFrontendRelease(baselineValue, candidateValue, manifestValue)
  }
  if (baseline.nginxHash !== candidate.nginxHash) return full(['nginx-config-changed'])

  const paths = changedPaths(baseline, candidate)
  const frontendApps = new Set()
  const backendApps = new Set()
  const reasons = new Set()
  let sharedUiSource = false
  for (const sourcePath of paths) {
    if (baseline.files[sourcePath]?.startsWith('120000:') || candidate.files[sourcePath]?.startsWith('120000:')) return full(['changed-symbolic-link'])
    if (sourcePath.startsWith('trada/design-system/src/')) {
      sharedUiSource = true
      continue
    }
    const frontend = appForPath(sourcePath, apps, 'frontend')
    if (frontend) {
      if (frontend.kind !== BUSINESS_KIND) return full(['changed-path-outside-eligible-app'])
      frontendApps.add(frontend.key)
      reasons.add('business-frontend-source')
      continue
    }
    const backend = appForPath(sourcePath, apps, 'backend')
    if (backend) {
      if (backend.kind !== BUSINESS_KIND) return full(['changed-path-outside-eligible-app'])
      const kind = backendPathKind(sourcePath, backend)
      if (kind === 'unsafe') return full(['changed-path-outside-eligible-backend'])
      if (kind === 'runtime') {
        backendApps.add(backend.key)
        reasons.add('business-backend-source')
      }
      continue
    }
    if (ordinaryDocumentation(sourcePath)) continue
    return full(['changed-path-outside-eligible-app'])
  }

  // Retain the original planner exactly for frontend-only (including test-only
  // backend) candidates. In particular, selector typography remains full.
  if (backendApps.size === 0) return planFrontendRelease(baselineValue, candidateValue, manifestValue)
  if (sharedUiSource) return full(['shared-ui-and-business-backend-source'])

  const selected = new Set([...frontendApps, ...backendApps])
  const orderedApps = apps.filter((app) => app.kind === BUSINESS_KIND && selected.has(app.key)).map((app) => app.key)
  return {
    mode: 'app',
    apps: orderedApps,
    frontendApps: apps.filter((app) => frontendApps.has(app.key)).map((app) => app.key),
    backendApps: apps.filter((app) => backendApps.has(app.key)).map((app) => app.key),
    reasons: [...reasons].sort(),
  }
}

function readJson(filename) {
  return JSON.parse(readFileSync(filename, 'utf8'))
}

function runCli(argv) {
  if (argv.length !== 3) throw new Error('usage: app-release-plan.mjs <baseline-inventory> <candidate-inventory> <manifest>')
  process.stdout.write(`${JSON.stringify(planAppRelease(readJson(argv[0]), readJson(argv[1]), readJson(argv[2])))}\n`)
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { runCli(process.argv.slice(2)) }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
