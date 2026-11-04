#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { validateInventory } from './frontend-release-plan.mjs'
import { analyzeDependencyChanges } from '../verification-dependencies.mjs'
import { isToolingPath } from './tooling-release-state.mjs'

const BUSINESS_KIND = 'business-app'
const MARKDOWN = /\.(?:md|mdx)$/i
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i
const TEST_FILE = /(?:\.(?:test|spec)|(?:^|\/)tests?\/).*[cm]?[jt]sx?$/i
const SHIPPED_DOCS_FILE = 'docs/ops/postgres-logging.override.yml'
// Only the commands the deployment actually executes stay gated: the remote
// release runs `npm run build` and npm installs run lifecycle hooks. Named
// aliases such as `build:web` are convenience entry points; adding or removing
// them does not change what `build` or an install produces.
const PRODUCTION_SCRIPT = /^(?:build|start|prepare|preinstall|install|postinstall|prepublish|prepublishOnly)$/

/** Production build and lifecycle commands must stay byte-identical. */
function productionScriptsChanged(before = {}, after = {}) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .some(key => PRODUCTION_SCRIPT.test(key) && before[key] !== after[key])
}
const SELECTOR_TYPOGRAPHY_PATH = 'trada/design-system/src/styles/typography.css'
const SELECTOR_FONT_PREFIX = 'trada/design-system/src/styles/fonts/'

function plan(mode, apps, reasons, surfaces = {}) {
  return { mode, apps, ...surfaces, reasons: [...new Set(reasons)].sort() }
}

function blocked(apps, reasons) {
  return plan('blocked', apps, reasons)
}

/**
 * Documentation never reaches App runtime. Markdown is inert wherever it lives.
 * Non-Markdown files under docs/ are inert only inside the directories listed
 * here; anything else (Nginx configs, deploy artifacts) stays gated, and the
 * Compose override the release ships keeps its own review rule. Removing a
 * documentation file is inert whatever its format, since nothing reads it.
 */
const INERT_DOCS_DIRECTORY = /^docs\/prototypes\//
function ordinaryDocumentation(sourcePath, deleted = false) {
  if (MARKDOWN.test(sourcePath)) return true
  if (sourcePath === SHIPPED_DOCS_FILE) return false
  if (!sourcePath.startsWith('docs/') && !sourcePath.startsWith('trada/docs/')) return false
  return deleted || INERT_DOCS_DIRECTORY.test(sourcePath)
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
    const toPrefixes = (workspace, roots, side) => {
      if (typeof workspace !== 'string' || !Array.isArray(roots) || roots.length === 0) throw new Error('invalid manifest source roots')
      return roots.map((root) => {
        if (typeof root !== 'string' || !root || root.includes('..') || root.startsWith('/')) throw new Error('invalid manifest source root')
        const prefix = `${workspace}/${root}/`
        const unique = `${side}:${prefix}`
        if (prefixes.has(unique)) throw new Error('overlapping manifest source roots')
        prefixes.add(unique)
        return prefix
      })
    }
    keys.add(entry.key)
    apps.push({
      key: entry.key,
      kind: entry.kind,
      frontendPrefixes: toPrefixes(entry.frontend.workspace, entry.frontend.sourceRoots, 'frontend'),
      backendPrefixes: toPrefixes(entry.backend.workspace, entry.backend.sourceRoots, 'backend'),
      backendWorkspace: entry.backend.workspace,
      frontendWorkspace: entry.frontend.workspace,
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

function appForBackendWorkspacePath(sourcePath, apps) {
  const matches = apps.filter((app) => sourcePath.startsWith(`${app.backendWorkspace}/`))
  if (matches.length > 1) throw new Error('overlapping manifest backend workspaces')
  return matches[0] ?? null
}

// Migration and seed review applies to the artefacts themselves, not to every
// file that happens to live in a database directory. Repositories, locks and
// connection helpers are ordinary runtime code and only need the normal review.
export function isMigrationOrSeedPath(sourcePath, app) {
  // Callers pass either a normalised plan app or a raw manifest entry.
  const workspace = app.backendWorkspace ?? app.backend?.workspace
  const relative = sourcePath.slice(workspace.length + 1)
  if (/(?:^|\/)(?:migrations?|seeds?)(?:\/|$)/.test(relative)) return true
  if (/\.sql$/i.test(relative)) return true
  return /^(?:migrate|schema|schemaSql|[A-Za-z]*[Ss]eed)(?:\.[a-z]+)+$/i.test(relative.split('/').pop() ?? '')
}

const NON_SOURCE_LINE = /^(?:import|export)\b|^from\s/
/** Source lines that carry behaviour; imports alone cannot hide a schema change. */
export function significantSourceLines(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !NON_SOURCE_LINE.test(line))
}

/**
 * A moved migration or seed counts as relocated only when every significant
 * line of it already exists in the baseline tree of the same App. New SQL or
 * seed rows cannot satisfy that, so a real change still needs review.
 */
export function isRelocatedSource(candidateText, baselineTexts) {
  const lines = significantSourceLines(candidateText)
  if (!lines.length) return false
  const known = new Set(baselineTexts.flatMap(significantSourceLines))
  return lines.every((line) => known.has(line))
}

function orderedApps(apps, selected) {
  return apps.filter((app) => selected.has(app.key)).map((app) => app.key)
}

/**
 * Decide the narrowest release action that the current executors can prove.
 * `blocked` is deliberately distinct from `full`: callers must make the
 * explicit full-release decision after handling the stated safety condition.
 */
export function planAppRelease(baselineValue, candidateValue, manifestValue, { dependencyContext, reviewedPassauthFull = false, reviewedPrimaryFull = false, reviewedNonruntimePaths = [], relocatedMigrationPaths = [] } = {}) {
  let baseline
  let candidate
  let apps
  try {
    baseline = validateInventory(baselineValue)
  } catch {
    return blocked([], ['baseline-inventory-invalid'])
  }
  try {
    candidate = validateInventory(candidateValue)
  } catch {
    return blocked([], ['candidate-inventory-invalid'])
  }
  try {
    apps = manifestApps(manifestValue)
  } catch {
    return blocked([], ['manifest-invalid'])
  }
  if (baseline.nginxHash !== candidate.nginxHash) return blocked([], ['nginx-config-changed'])

  const paths = changedPaths(baseline, candidate)
  const dependencyPaths = paths.some(sourcePath => sourcePath === 'package.json' || sourcePath === 'package-lock.json' || sourcePath.endsWith('/package.json'))
  let dependencyImpact = null
  // Root build and lifecycle commands determine the production artifacts, so
  // any edit to them stays blocked. Relocating or trimming developer commands is
  // not a runtime change.
  let buildScriptsChanged = false
  if (dependencyPaths && dependencyContext) {
    dependencyImpact = analyzeDependencyChanges({ ...dependencyContext, manifest: manifestValue })
    if (!dependencyImpact.safe) return blocked([], ['configuration-or-root-dependency-changed'])
    buildScriptsChanged = productionScriptsChanged(dependencyContext.basePackage.scripts, dependencyContext.headPackage.scripts)
    const lifecycleChanged = Object.keys({...dependencyContext.baseLock.packages,...dependencyContext.headLock.packages}).some(key => (dependencyContext.baseLock.packages[key]?.hasInstallScript || dependencyContext.headLock.packages[key]?.hasInstallScript) && JSON.stringify(dependencyContext.baseLock.packages[key]) !== JSON.stringify(dependencyContext.headLock.packages[key]))
    if (lifecycleChanged || buildScriptsChanged) return blocked([], ['configuration-or-root-dependency-changed'])
  }
  const effectivePaths = [...new Set([...paths, ...(dependencyImpact?.safe ? dependencyImpact.files : [])])].sort()
  if (paths.length === 0) return plan('noop', [], ['no-source-changes'])

  const frontendApps = new Set()
  const backendApps = new Set()
  const reasons = new Set()
  let sharedUiSource = false
  let toolingChanged = false
  let reviewedFull = false
  for (const sourcePath of effectivePaths) {
    if (dependencyImpact?.safe && (sourcePath === 'package.json' || sourcePath === 'package-lock.json')) continue
    if (baseline.files[sourcePath]?.startsWith('120000:') || candidate.files[sourcePath]?.startsWith('120000:')) {
      return blocked([], ['changed-symbolic-link'])
    }
    // Markdown is documentation wherever it lives; symlinks were rejected above.
    if (TEST_FILE.test(sourcePath) || ordinaryDocumentation(sourcePath, candidate.files[sourcePath] === undefined)
      || apps.some(app => sourcePath === `${app.frontendWorkspace}/README.md` || sourcePath === `${app.backendWorkspace}/README.md`)
      || /^trada\/tooling\/scripts\/ops\/host-patches\/[A-Za-z0-9][A-Za-z0-9._-]*\.patch$/.test(sourcePath)
      || sourcePath === 'trada/design-system/catalog.json'
      || sourcePath === 'trada/design-system/test/catalog-v2-audit.json'
      || sourcePath.startsWith('.github/')) continue
    const packagePath = sourcePath.endsWith('/package.json')
    if (packagePath) {
      const workspace = sourcePath.slice(0,-'/package.json'.length)
      const pair = dependencyContext?.workspacePackages?.[workspace]
      const withoutDependencies = value => {
        if (!value) return null
        const result = {...value}
        for (const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies','peerDependenciesMeta','version','description']) delete result[key]
        return JSON.stringify(Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b))))
      }
      if (!dependencyImpact?.safe || !pair?.before || !pair?.after || withoutDependencies(pair.before) !== withoutDependencies(pair.after)) return blocked([], ['configuration-or-root-dependency-changed'])
      if (workspace === 'trada/design-system') { sharedUiSource = true; reasons.add('shared-ui-dependency-changed'); continue }
      const frontendOwner = apps.find(app=>app.frontendWorkspace===workspace)
      const backendOwner = apps.find(app=>app.backendWorkspace===workspace)
      if (frontendOwner) { frontendApps.add(frontendOwner.key); reasons.add('app-workspace-dependency-changed'); continue }
      if (backendOwner) {
        if (backendOwner.kind !== BUSINESS_KIND) return blocked([backendOwner.key],['passauth-backend-changed'])
        backendApps.add(backendOwner.key); reasons.add('app-workspace-dependency-changed'); continue
      }
    }
    if (isToolingPath(sourcePath)) {
      toolingChanged = true
      continue
    }
    if (reviewedNonruntimePaths.includes(sourcePath) && (
      reviewedPassauthFull && (sourcePath === 'trada/README.md' || sourcePath === 'trada/tooling/file-size-baseline.json' || /^packages\/[^/]+\/README\.md$/.test(sourcePath))
      || reviewedPrimaryFull && ['backend/apps/folio/.env.example', 'trada/tooling/file-size-baseline.json'].includes(sourcePath)
    )) continue
    if (sourcePath === SELECTOR_TYPOGRAPHY_PATH || sourcePath.startsWith(SELECTOR_FONT_PREFIX)) {
      return blocked(orderedApps(apps, new Set(apps.map((app) => app.key))), ['shared-ui-selector-typography-changed'])
    }
    if (sourcePath.startsWith('frontend/integrations/themePreference/') || sourcePath.startsWith('frontend/integrations/feishuIdentity/')) {
      if (!SOURCE_FILE.test(sourcePath) && !TEST_FILE.test(sourcePath)) return blocked([], ['unknown-path-changed'])
      sharedUiSource = true
      reasons.add('shared-frontend-integration-source')
      continue
    }
    if (sourcePath.startsWith('trada/design-system/src/')) {
      sharedUiSource = true
      reasons.add('shared-ui-frontend-source')
      continue
    }

    const frontend = appForPath(sourcePath, apps, 'frontend')
    if (frontend) {
      frontendApps.add(frontend.key)
      reasons.add(frontend.kind === BUSINESS_KIND ? 'business-frontend-source' : 'passauth-frontend-source')
      continue
    }
    const backend = appForPath(sourcePath, apps, 'backend')
    if (backend) {
      if (!SOURCE_FILE.test(sourcePath)) return blocked([backend.key], ['unknown-backend-source-changed'])
      if (isMigrationOrSeedPath(sourcePath, backend)) {
        // A file assembled entirely from lines that already existed elsewhere in
        // the baseline tree is a relocation, not a schema or seed change.
        if (relocatedMigrationPaths.includes(sourcePath)) { reasons.add('migration-source-relocated'); backendApps.add(backend.key); continue }
        return blocked([backend.key], ['migration-review-required'])
      }
      if (backend.kind !== BUSINESS_KIND) {
        if (!reviewedPassauthFull) return blocked([backend.key], ['passauth-backend-changed'])
        reviewedFull = true
        backendApps.add(backend.key)
        reasons.add('passauth-backend-changed')
        continue
      }
      backendApps.add(backend.key)
      reasons.add('business-backend-source')
      continue
    }
    const backendWorkspace = appForBackendWorkspacePath(sourcePath, apps)
    if (backendWorkspace && isMigrationOrSeedPath(sourcePath, backendWorkspace)) {
      if (relocatedMigrationPaths.includes(sourcePath)) { reasons.add('migration-source-relocated'); continue }
      return blocked([backendWorkspace.key], ['migration-review-required'])
    }
    const localPackage = [
      ['packages/formdesk-domain/', ['formdesk'], ['formdesk']],
      ['packages/document-text/', [], ['expenses','buttercheck']],
    ].find(([prefix]) => sourcePath.startsWith(prefix) && (sourcePath.startsWith(prefix+'src/') || packagePath))
    if (localPackage) {
      if (!packagePath && !SOURCE_FILE.test(sourcePath)) return blocked([],['owned-runtime-input-review-required'])
      for (const key of localPackage[1]) if (apps.some(app=>app.key===key)) frontendApps.add(key)
      for (const key of localPackage[2]) if (apps.some(app=>app.key===key)) backendApps.add(key)
      reasons.add('owned-runtime-package-source')
      continue
    }
    if (sourcePath.startsWith('trada/foundation/') || sourcePath.startsWith('packages/')) {
      return blocked([], ['shared-runtime-changed'])
    }
    if (sourcePath === 'package.json' || sourcePath === 'package-lock.json'
      || /(?:^|\/)package\.json$/.test(sourcePath) || /(?:^|\/)(?:vite|tsconfig|eslint|vitest|docker-compose)[^/]*\.(?:[cm]?js|json|ya?ml)$/.test(sourcePath)) {
      return blocked([], ['configuration-or-root-dependency-changed'])
    }
    // Local development tooling outside the deployed overlay never reaches production.
    // Host patch files keep their own review rule above. Build config presets are
    // imported by every Vite/TypeScript/ESLint config and do reach the server build,
    // so they stay gated.
    if ((sourcePath.startsWith('trada/tooling/') || sourcePath.startsWith('scripts/'))
      && !sourcePath.startsWith('trada/tooling/config-presets/')
      && !sourcePath.startsWith('trada/tooling/scripts/ops/host-patches/')) continue
    return blocked([], ['unknown-path-changed'])
  }

  if (sharedUiSource) for (const app of apps) frontendApps.add(app.key)
  const selected = new Set([...frontendApps, ...backendApps])
  const ordered = orderedApps(apps, selected)
  if (toolingChanged && ordered.length > 0) return blocked(ordered, ['deployment-tools-update-required'])
  if (toolingChanged) return plan('tooling', [], ['deployment-tools-changed'])
  if (reviewedPrimaryFull) {
    if (!candidate.files['backend/apps/folio/server/primaryRuntime.ts']) return blocked(ordered, ['folio-primary-runtime-missing'])
    reasons.add('folio-primary-reviewed-cutover')
    return plan('full', ordered, reasons)
  }
  if (reviewedFull) return plan('full', ordered, reasons)
  if (ordered.length === 0) return plan('noop', [], ['documentation-or-test-only-changes'])
  if (backendApps.size === 0) return plan('frontend', ordered, reasons)
  return plan('app', ordered, reasons, {
    frontendApps: orderedApps(apps, frontendApps),
    backendApps: orderedApps(apps, backendApps),
  })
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
