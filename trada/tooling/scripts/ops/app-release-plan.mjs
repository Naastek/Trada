#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { validateInventory } from './frontend-release-plan.mjs'
import { analyzeDependencyChanges } from '../verification-dependencies.mjs'
import { isToolingPath } from './tooling-release-state.mjs'
import { isSharedMigrationOrSchemaPath, matchAppOwnedPackage, matchFrontendIntegration, matchScopedSharedCompanionDist, matchScopedSharedModule } from '../path-ownership.mjs'

const BUSINESS_KIND = 'business-app'
const MARKDOWN = /\.(?:md|mdx)$/i
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i
const FRONTEND_INTEGRATION_FILE = /\.(?:[cm]?[jt]sx?|css)$/i
const TEST_FILE = /(?:\.(?:test|spec)|(?:^|\/)tests?\/).*(?:[cm]?[jt]sx?|html)$/i
const SHIPPED_DOCS_FILE = 'docs/ops/postgres-logging.override.yml'
// Repository files that never reach an App runtime or the production build.
const INERT_REPOSITORY_FILE = /^(?:\.github\/|trada\/design-system\/(?:catalog\.json|llms\.txt)$|trada\/tooling\/scripts\/ops\/host-patches\/[A-Za-z0-9][A-Za-z0-9._-]*\.patch$)/

function isSafeDesignSystemExportTarget(target) {
  if (typeof target === 'string') return /^\.\/src\/(?:(?!\.\.)[^\0\\])+$/.test(target)
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false
  const entries = Object.entries(target)
  return entries.length > 0 && entries.every(([, value]) => isSafeDesignSystemExportTarget(value))
}

function isSafeDesignSystemExports(exportsMap) {
  if (exportsMap === undefined) return true
  if (!exportsMap || typeof exportsMap !== 'object' || Array.isArray(exportsMap)) return false
  return Object.entries(exportsMap).every(([subpath, target]) => subpath.startsWith('./') && isSafeDesignSystemExportTarget(target))
}
// Only the commands the deployment actually executes stay gated: the remote
// release runs `npm run build` and npm installs run lifecycle hooks. Named
// aliases such as `build:web` are convenience entry points; adding or removing
// them does not change what `build` or an install produces.
const PRODUCTION_SCRIPT = /^(?:build|start|prepare|preinstall|install|postinstall|prepublish|prepublishOnly)$/

/** Detect inputs requiring the coordinated installer. */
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
const INERT_DOCS_DIRECTORY = /^docs\/(?:prototypes|previews)\//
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
export function isMigrationOrSeedPath(sourcePath, app, { removed = false } = {}) {
  // The completed PassAuth cutover left a planning-only module in migration/.
  // Drop this exception once supported production baselines no longer ship it.
  if (removed && sourcePath === 'backend/apps/platform/server/migration/requiredCutover.ts') return false
  // Callers pass either a normalised plan app or a raw manifest entry.
  const workspace = app.backendWorkspace ?? app.backend?.workspace
  const relative = sourcePath.slice(workspace.length + 1)
  if (/(?:^|\/)(?:migrations?|seeds?)(?:\/|$)/.test(relative)) return true
  if (/\.sql$/i.test(relative)) return true
  // Drizzle's journal and per-migration snapshots are schema artefacts: they
  // describe the migration that ships beside them, so they need the same review.
  if (/^drizzle\/meta\/[^/]+\.json$/i.test(relative)) return true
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
 * seed rows cannot satisfy that, so a real change still needs one human confirmation.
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
export function planAppRelease(baselineValue, candidateValue, manifestValue, { dependencyContext, relocatedMigrationPaths = [], verifiedNginxAdditions = false } = {}) {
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
  const paths = changedPaths(baseline, candidate)
  const blockers = new Map()
  const addBlocker = (reason, appKeys = []) => {
    if (!blockers.has(reason)) blockers.set(reason, new Set())
    for (const key of appKeys) blockers.get(reason).add(key)
  }
  if (baseline.nginxHash !== candidate.nginxHash) {
    addBlocker(verifiedNginxAdditions ? 'nginx-managed-locations-added' : 'nginx-config-changed')
  }
  const dependencyPaths = paths.some(sourcePath => sourcePath === 'package.json' || sourcePath === 'package-lock.json' || sourcePath.endsWith('/package.json'))
  let dependencyImpact = null
  // Root build and lifecycle commands determine the production artifacts, so
  // edits require the coordinated installer. Trimming developer commands is
  // not a runtime change.
  let buildScriptsChanged = false
  if (dependencyPaths && dependencyContext) {
    dependencyImpact = analyzeDependencyChanges({ ...dependencyContext, manifest: manifestValue })
    if (!dependencyImpact.safe) addBlocker('configuration-or-root-dependency-changed')
    buildScriptsChanged = productionScriptsChanged(dependencyContext.basePackage.scripts, dependencyContext.headPackage.scripts)
    const lifecycleChanged = Object.keys({...dependencyContext.baseLock.packages,...dependencyContext.headLock.packages}).some(key => (dependencyContext.baseLock.packages[key]?.hasInstallScript || dependencyContext.headLock.packages[key]?.hasInstallScript) && JSON.stringify(dependencyContext.baseLock.packages[key]) !== JSON.stringify(dependencyContext.headLock.packages[key]))
    if (lifecycleChanged || buildScriptsChanged) addBlocker('configuration-or-root-dependency-changed')
  }
  const effectivePaths = [...new Set([...paths, ...(dependencyImpact?.safe ? dependencyImpact.files : [])])].sort()
  const effectivePathSet = new Set(effectivePaths)
  if (paths.length === 0 && blockers.size === 0) return plan('noop', [], ['no-source-changes'])

  const frontendApps = new Set()
  const backendApps = new Set()
  const reasons = new Set()
  let sharedUiSource = false
  let toolingChanged = false
  for (const sourcePath of effectivePaths) {
    if (dependencyImpact?.safe && (sourcePath === 'package.json' || sourcePath === 'package-lock.json')) continue
    if (baseline.files[sourcePath]?.startsWith('120000:') || candidate.files[sourcePath]?.startsWith('120000:')) {
      addBlocker('changed-symbolic-link'); continue
    }
    // Markdown is documentation wherever it lives; symlinks were rejected above.
    if (INERT_REPOSITORY_FILE.test(sourcePath) || TEST_FILE.test(sourcePath)
      || ordinaryDocumentation(sourcePath, candidate.files[sourcePath] === undefined)) continue
    // This retired audit fixture had only test consumers. Do not generalize to
    // other JSON files or to a future addition or modification of this path.
    // Remove this exception once all production baselines no longer contain it.
    if (sourcePath === 'trada/design-system/test/catalog-v2-audit.json' && candidate.files[sourcePath] === undefined) continue
    const packagePath = sourcePath.endsWith('/package.json')
    if (packagePath) {
      const workspace = sourcePath.slice(0,-'/package.json'.length)
      const pair = dependencyContext?.workspacePackages?.[workspace]
      const withoutDependencies = value => {
        if (!value) return null
        const result = {...value}
        for (const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies','peerDependenciesMeta','version','description']) delete result[key]
        if (workspace === 'trada/design-system') delete result.exports
        return JSON.stringify(Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b))))
      }
      const designSystemExportsSafe = workspace !== 'trada/design-system' || isSafeDesignSystemExports(pair?.after?.exports)
      if (!dependencyImpact?.safe || !pair?.before || !pair?.after || !designSystemExportsSafe || withoutDependencies(pair.before) !== withoutDependencies(pair.after)) { addBlocker('configuration-or-root-dependency-changed'); continue }
      if (workspace === 'trada/design-system') { sharedUiSource = true; reasons.add('shared-ui-dependency-changed'); continue }
      const frontendOwner = apps.find(app=>app.frontendWorkspace===workspace)
      const backendOwner = apps.find(app=>app.backendWorkspace===workspace)
      if (frontendOwner) { frontendApps.add(frontendOwner.key); reasons.add('app-workspace-dependency-changed'); continue }
      if (backendOwner) {
        if (backendOwner.kind !== BUSINESS_KIND) { addBlocker('passauth-backend-changed', [backendOwner.key]); continue }
        backendApps.add(backendOwner.key); reasons.add('app-workspace-dependency-changed'); continue
      }
    }
    if (isToolingPath(sourcePath)) {
      toolingChanged = true
      continue
    }
    if (sourcePath === SELECTOR_TYPOGRAPHY_PATH || sourcePath.startsWith(SELECTOR_FONT_PREFIX)) {
      addBlocker('shared-ui-selector-typography-changed', apps.map((app) => app.key)); continue
    }
    const frontendIntegration = matchFrontendIntegration(sourcePath)
    if (frontendIntegration) {
      if (!FRONTEND_INTEGRATION_FILE.test(sourcePath) && !TEST_FILE.test(sourcePath)) { addBlocker('unknown-path-changed'); continue }
      if (frontendIntegration.scope === 'all-frontends') {
        sharedUiSource = true
      } else {
        for (const key of frontendIntegration.frontendApps) if (apps.some((app) => app.key === key)) frontendApps.add(key)
      }
      reasons.add('shared-frontend-integration-source')
      continue
    }
    if (sourcePath.startsWith('trada/design-system/src/')) {
      const scopedUi = matchScopedSharedModule(sourcePath)
      if (scopedUi) {
        for (const key of scopedUi.frontendApps) if (apps.some((app) => app.key === key)) frontendApps.add(key)
        reasons.add(scopedUi.reason)
        continue
      }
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
      if (isMigrationOrSeedPath(sourcePath, backend, { removed: candidate.files[sourcePath] === undefined })) {
        // A file assembled entirely from lines that already existed elsewhere in
        // the baseline tree is a relocation, not a schema or seed change.
        if (!/\.json$/i.test(sourcePath) && relocatedMigrationPaths.includes(sourcePath)) { reasons.add('migration-source-relocated'); backendApps.add(backend.key); continue }
        addBlocker('migration-review-required', [backend.key]); continue
      }
      if (!SOURCE_FILE.test(sourcePath)) { addBlocker('unknown-path-changed', [backend.key]); continue }
      if (backend.kind !== BUSINESS_KIND) { addBlocker('passauth-backend-changed', [backend.key]); continue }
      backendApps.add(backend.key)
      reasons.add('business-backend-source')
      continue
    }
    // Workspace-local compiler/bundler inputs are consumed by the same scoped
    // build as source files. Root presets still require the coordinated installer.
    const frontendConfig = apps.find(app => sourcePath.startsWith(`${app.frontendWorkspace}/`)
      && /^(?:vite\.config\.[cm]?[jt]s|tsconfig[^/]*\.json)$/.test(sourcePath.slice(app.frontendWorkspace.length + 1)))
    if (frontendConfig) { frontendApps.add(frontendConfig.key); reasons.add('app-build-configuration-changed'); continue }
    const backendConfig = apps.find(app => app.kind === BUSINESS_KIND && sourcePath.startsWith(`${app.backendWorkspace}/`)
      && /^tsconfig[^/]*\.json$/.test(sourcePath.slice(app.backendWorkspace.length + 1)))
    if (backendConfig) { backendApps.add(backendConfig.key); reasons.add('app-build-configuration-changed'); continue }
    const backendWorkspace = appForBackendWorkspacePath(sourcePath, apps)
    if (backendWorkspace && isMigrationOrSeedPath(sourcePath, backendWorkspace)) {
      if (!/\.json$/i.test(sourcePath) && relocatedMigrationPaths.includes(sourcePath)) { reasons.add('migration-source-relocated'); continue }
      addBlocker('migration-review-required', [backendWorkspace.key]); continue
    }
    const sharedMigrationPkg = isSharedMigrationOrSchemaPath(sourcePath)
    if (sharedMigrationPkg) {
      addBlocker('migration-review-required', sharedMigrationPkg.backendApps.filter((key) => apps.some((app) => app.key === key)))
      continue
    }
    const companionDist = matchScopedSharedCompanionDist(sourcePath)
    const scopedSharedModule = matchScopedSharedModule(sourcePath)
      ?? (companionDist && effectivePathSet.has(companionDist.path) ? companionDist : null)
    if (scopedSharedModule) {
      const nonBusinessBackends = scopedSharedModule.backendApps.filter((key) => {
        const entry = apps.find((app) => app.key === key)
        return entry && entry.kind !== BUSINESS_KIND
      })
      if (nonBusinessBackends.length) {
        addBlocker('passauth-backend-changed', nonBusinessBackends)
        continue
      }
      if (scopedSharedModule.scope === 'all-frontends') {
        sharedUiSource = true
      } else {
        for (const key of scopedSharedModule.frontendApps) if (apps.some((app) => app.key === key)) frontendApps.add(key)
      }
      for (const key of scopedSharedModule.backendApps) if (apps.some((app) => app.key === key)) backendApps.add(key)
      reasons.add(scopedSharedModule.reason)
      continue
    }
    const ownedPackage = matchAppOwnedPackage(sourcePath)
    if (ownedPackage && (sourcePath.startsWith(`${ownedPackage.root}/src/`) || packagePath)) {
      const nonBusinessBackends = ownedPackage.backendApps.filter((key) => {
        const entry = apps.find((app) => app.key === key)
        return entry && entry.kind !== BUSINESS_KIND
      })
      if (nonBusinessBackends.length) {
        addBlocker('passauth-backend-changed', nonBusinessBackends)
        continue
      }
      if (!packagePath && !SOURCE_FILE.test(sourcePath)) { addBlocker('owned-runtime-input-review-required'); continue }
      for (const key of ownedPackage.frontendApps) if (apps.some(app=>app.key===key)) frontendApps.add(key)
      for (const key of ownedPackage.backendApps) if (apps.some(app=>app.key===key)) backendApps.add(key)
      reasons.add('owned-runtime-package-source')
      continue
    }
    if (sourcePath.startsWith('trada/foundation/') || sourcePath.startsWith('packages/')) {
      addBlocker('shared-runtime-changed'); continue
    }
    if (sourcePath === 'package.json' || sourcePath === 'package-lock.json'
      || /(?:^|\/)package\.json$/.test(sourcePath) || /(?:^|\/)(?:vite|tsconfig|eslint|vitest|docker-compose)[^/]*\.(?:[cm]?js|json|ya?ml)$/.test(sourcePath)) {
      addBlocker('configuration-or-root-dependency-changed'); continue
    }
    // Local development tooling outside the deployed overlay never reaches production.
    // Host patch files keep their own review rule above. Build config presets are
    // imported by every Vite/TypeScript/ESLint config and do reach the server build,
    // so they stay gated.
    if ((sourcePath.startsWith('trada/tooling/') || sourcePath.startsWith('scripts/'))
      && !sourcePath.startsWith('trada/tooling/config-presets/')
      && !sourcePath.startsWith('trada/tooling/scripts/ops/host-patches/')) continue
    addBlocker('unknown-path-changed')
  }

  if (sharedUiSource) for (const app of apps) frontendApps.add(app.key)
  const selected = new Set([...frontendApps, ...backendApps])
  const ordered = orderedApps(apps, selected)
  const touched = new Set([...selected, ...[...blockers.values()].flatMap((keys) => [...keys])])
  // These categories describe executor requirements, not an approval workflow.
  // The full executor is needed when a shared runtime/build input cannot be
  // installed by the App overlay executor. Verification remains affected-only.
  const fullReasons = new Set(['shared-runtime-changed', 'configuration-or-root-dependency-changed',
    'passauth-backend-changed', 'shared-ui-selector-typography-changed', 'unknown-path-changed',
    'owned-runtime-input-review-required', 'migration-review-required', 'nginx-managed-locations-added'])
  const remaining = [...blockers.keys()].filter(reason => !fullReasons.has(reason))
  if (remaining.length) return blocked(orderedApps(apps, touched), remaining)
  if (blockers.size) return plan('full', orderedApps(apps, touched), [...reasons, ...blockers.keys()], {
    ...(blockers.has('migration-review-required') ? { requiresConfirmation: true } : {}),
  })
  if (toolingChanged && ordered.length === 0) return plan('tooling', [], ['deployment-tools-changed'])
  if (toolingChanged) reasons.add('deployment-tools-changed')
  if (ordered.length === 0) return plan('noop', [], reasons.size ? [...reasons] : ['documentation-or-test-only-changes'])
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
