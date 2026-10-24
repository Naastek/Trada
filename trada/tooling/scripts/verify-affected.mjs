#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { analyzeDependencyChanges } from './verification-dependencies.mjs'
import { groupForFile, analyzeRootScripts, prototypeForFile, prototypes } from './verification-groups.mjs'
import { resolveVerificationScope } from './verification-runtime-impact.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const fullVerificationRoots = [
  '.github/',
  'backend/apps/platform/',
  'docs/ops/',
  'trada/foundation/backend-kit/',
  'packages/document-text/',
  'trada/foundation/contracts/',
  'trada/foundation/shared/',
  'trada/tooling/scripts/ops/',
  'tooling/',
  'trada/tooling/',
  'trada/docs/ops/',
  'packages/shared/',
  'packages/contracts/',
  'packages/backend-kit/',
  'scripts/ops/',
]

const fullVerificationFiles = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
])

const documentationFiles = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
])

function normalizeFile(file) {
  return file.replaceAll('\\', '/').replace(/^\.\//, '')
}

function isDocumentation(file) {
  return documentationFiles.has(file) || file.endsWith('.md')
}

// Formal verification currently has two scopes. Ownership and dependency
// analysis remain available for diagnostics, but cannot narrow the gate until
// the runtime dependency closure has been reviewed.
export function classifyRequiredVerification(inputFiles) {
  const files = [...new Set(inputFiles.map(normalizeFile).filter(Boolean))].sort()
  const scope = files.every(isDocumentation) ? 'docs' : 'full'
  return {
    scope,
    files,
    apps: [],
    reasons: files.length ? [scope === 'docs' ? 'documentation-only' : 'full-runtime-coverage'] : [],
  }
}

function isRootConfiguration(file) {
  return fullVerificationFiles.has(file) || /^(?:tsconfig|eslint\.config|vite\.config)/.test(file)
}

export function loadAppManifest(root = repoRoot) {
  return JSON.parse(readFileSync(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
}

export function classifyChangedFiles(inputFiles, manifest, { dependencyContext } = {}) {
  const files = [...new Set(inputFiles.map(normalizeFile).filter(Boolean))].sort()
  const apps = new Set()
  const frontendApps = new Set()
  const backendApps = new Set()
  const reasons = new Set()
  const groups = new Set()
  const affectedPrototypes = new Set()
  const expandedFiles = new Set(files)
  const classifiedRootFiles = new Set()
  let hasSharedUi = false
  let hasFormdeskDomain = false
  let requiresFull = false

  const workspaceOwners = manifest.apps.flatMap((app) => [
    { key: app.key, side: 'frontend', workspace: `${app.frontend.workspace}/` },
    { key: app.key, side: 'backend', workspace: `${app.backend.workspace}/` },
  ])

  if (files.some((file) => file === 'package.json' || file === 'package-lock.json') && dependencyContext) {
    const dependencyResult = analyzeDependencyChanges({ ...dependencyContext, manifest })
    const scriptAnalysis = analyzeRootScripts(dependencyContext.basePackage, dependencyContext.headPackage)
    if (dependencyResult.safe && scriptAnalysis.unsafe.length === 0) {
      for (const file of dependencyResult.files) expandedFiles.add(file)
      for (const group of scriptAnalysis.groups) groups.add(group)
      for (const reason of dependencyResult.reasons) reasons.add(reason)
      // Dependency changes keep the dependency policy and graph gates even
      // when there are no business consumers, e.g. metadata-only changes.
      groups.add('tooling')
      classifiedRootFiles.add('package.json')
      classifiedRootFiles.add('package-lock.json')
      reasons.add('root-config:dependency-and-script-analysis')
    } else {
      for (const reason of dependencyResult.reasons) reasons.add(reason)
      for (const name of scriptAnalysis.unsafe) reasons.add(`root-script:requires-full:${name}`)
    }
  }

  for (const file of [...expandedFiles].sort()) {
    if (classifiedRootFiles.has(file)) continue
    const group = groupForFile(file)
    if (group) {
      groups.add(group)
      reasons.add(`group:${group}:${file}`)
      continue
    }
    const prototype = prototypeForFile(file)
    if (prototype) {
      affectedPrototypes.add(prototype)
      reasons.add(`prototype:${prototype}`)
      continue
    }
    if (isRootConfiguration(file) || fullVerificationRoots.some((root) => file.startsWith(root))) {
      // The ops directory also contains runbooks. Only its Markdown records
      // are lightweight; executable configs and tests remain full-scope.
      if ((file.startsWith('docs/ops/') || file.startsWith('trada/docs/ops/')) && file.endsWith('.md')) continue
      requiresFull = true
      reasons.add(`shared-or-root:${file}`)
      continue
    }

    if (isDocumentation(file)) continue

    if (file.startsWith('trada/design-system/') || file.startsWith('frontend/packages/ui/')) {
      hasSharedUi = true
      reasons.add('shared-ui')
      continue
    }

    if (file.startsWith('packages/formdesk-domain/')) {
      apps.add('formdesk')
      frontendApps.add('formdesk')
      backendApps.add('formdesk')
      hasFormdeskDomain = true
      reasons.add('formdesk-owned-domain')
      continue
    }

    if (file.startsWith('frontend/apps/platform/') || file.startsWith('backend/apps/platform/')) {
      requiresFull = true
      reasons.add(`shared-or-root:${file}`)
      continue
    }

    const owner = workspaceOwners.find(({ workspace }) => file.startsWith(workspace))
    if (owner) {
      apps.add(owner.key)
      if (owner.side === 'frontend') frontendApps.add(owner.key)
      else backendApps.add(owner.key)
      reasons.add(`app:${owner.key}`)
      continue
    }

    requiresFull = true
    reasons.add(`unknown:${file}`)
  }

  const scope = requiresFull
    ? 'full'
    : hasSharedUi
      ? 'frontend'
      : apps.size > 0
        ? 'apps'
        : groups.size > 0 || affectedPrototypes.size > 0
          ? 'checks'
          : 'docs'

  return {
    scope,
    apps: [...apps].sort(),
    frontendApps: [...frontendApps].sort(),
    backendApps: [...backendApps].sort(),
    hasSharedUi,
    hasFormdeskDomain,
    groups: [...groups].sort(),
    prototypes: [...affectedPrototypes].sort(),
    files,
    reasons: [...reasons].sort(),
  }
}

export function createExplicitAppClassification(app) {
  return {
    verificationPurpose: 'explicit-app-checkpoint',
    releaseCoverageEstablished: false,
    scope: 'apps',
    apps: [app],
    frontendApps: [app],
    backendApps: [app],
    hasSharedUi: false,
    hasFormdeskDomain: app === 'formdesk',
    files: [],
    reasons: [`explicit-app:${app}`],
  }
}

function npmRun(script, ...args) {
  return ['npm', ['run', script, ...args]]
}

function npmWorkspace(workspace, script) {
  return ['npm', ['--workspace', `./${workspace}`, 'run', script, '--if-present']]
}

function workspaceBuild(workspace) {
  // Root-level aggregate builds prepare shared packages once, then deliberately
  // call this entry point. Do the same here: an App's public `build` command
  // rebuilds its shared dependencies and turns one affected verification into
  // several identical builds.
  return npmWorkspace(workspace, 'build:workspace')
}

function packageVerificationCommands() {
  // This is the work performed by `verify:architecture` after its initial
  // `build:packages`. The affected verifier already performed that build, so
  // spell out the remaining checks instead of building the same packages again.
  return [npmRun('verify:architecture:prepared')]
}

function selectedAppKeys(classification, field) {
  // Keep the exported plan API safe for callers still providing the previous
  // { apps } shape: absent side metadata means both workspaces must be checked.
  return classification[field] === undefined ? classification.apps : classification[field]
}

function appWorkspaceVerificationCommands(app, { frontend, backend }) {
  const commands = []
  if (frontend) {
    commands.push(
      npmWorkspace(app.frontend.workspace, 'test:run'),
      npmWorkspace(app.frontend.workspace, 'lint'),
      workspaceBuild(app.frontend.workspace),
    )
  }
  if (backend) {
    commands.push(
      npmWorkspace(app.backend.workspace, 'test:run'),
      npmWorkspace(app.backend.workspace, 'lint'),
      workspaceBuild(app.backend.workspace),
    )
  }
  return commands
}

export function createVerificationPlan(classification, manifest, { base = 'HEAD', availablePrototypes = [] } = {}) {
  const commands = [['git', ['diff', '--check', base]]]
  const copyGuard = ['node', ['--test', 'trada/design-system/test/progressive-help.test.mjs']]
  const groups = new Set(classification.groups ?? [])
  const needsArchitecture = groups.has('tooling') || groups.has('ops')
  const prototypeNames = selectedPrototypes(classification, availablePrototypes)
  const appendAdditionalChecks = () => {
    if (groups.has('ops') && classification.scope !== 'full') commands.push(npmRun('test:ops:core'))
    // Preserve the existing environment switches and visible skips for Docker
    // acceptance tests outside test:ops:core. Skips are not runtime proof.
    const extraOpsTests = classification.files.filter((file) => [
      'trada/tooling/scripts/ops/app-release-containers.test.mjs',
      'trada/tooling/scripts/ops/app-release-maintenance.test.mjs',
    ].includes(file))
    if (extraOpsTests.length) commands.push(['node', ['--test', '--test-concurrency=1', ...extraOpsTests]])
    for (const name of prototypeNames) commands.push(['node', ['trada/tooling/scripts/verification-prototypes.mjs', name]])
    return commands
  }

  if (classification.scope === 'docs') {
    if (classification.files.some((file) => file === 'AGENTS.md'
      || file === 'trada/docs/ui/trada-ui-design-system.md' || file.startsWith('docs/checklists/') || file.startsWith('trada/docs/checklists/'))) commands.push(copyGuard)
    return commands
  }

  if (classification.scope === 'full') {
    commands.push(npmRun('verify:full'))
    return appendAdditionalChecks()
  }

  commands.push(npmRun('build:packages'))
  if (needsArchitecture && classification.scope !== 'frontend') commands.push(...packageVerificationCommands())

  if (classification.scope === 'frontend') {
    const hasFormdeskDomain = classification.hasFormdeskDomain
      ?? classification.reasons?.includes('formdesk-owned-domain')
    commands.push(
      ...packageVerificationCommands(),
      npmRun('test:web'),
      npmRun('lint:web'),
      npmWorkspace('trada/design-system', 'build'),
      ...manifest.apps.map((app) => workspaceBuild(app.frontend.workspace)),
      npmRun('check:boundaries'),
    )
    // verify:architecture:prepared already includes this package's tests.
    // Keep its lint gate when the shared-UI plan also changes the domain code.
    if (hasFormdeskDomain) commands.push(npmWorkspace('packages/formdesk-domain', 'lint'))
    const backendApps = selectedAppKeys(classification, 'backendApps')
    for (const key of backendApps) {
      const app = manifest.apps.find((candidate) => candidate.key === key)
      if (!app) throw new Error(`Unknown app key in verification plan: ${key}`)
      commands.push(...appWorkspaceVerificationCommands(app, { frontend: false, backend: true }))
    }
    return appendAdditionalChecks()
  }

  commands.push(npmRun('check:boundaries'))
  // App-only plans skip test:web, which otherwise owns the cross-app copy guard.
  commands.push(copyGuard)
  const frontendApps = new Set(selectedAppKeys(classification, 'frontendApps'))
  const backendApps = new Set(selectedAppKeys(classification, 'backendApps'))
  const appKeys = [...new Set([...frontendApps, ...backendApps])].sort()
  const hasFormdeskDomain = classification.hasFormdeskDomain
    ?? (classification.reasons?.includes('formdesk-owned-domain') || appKeys.includes('formdesk'))
  for (const key of appKeys) {
    const app = manifest.apps.find((candidate) => candidate.key === key)
    if (!app) throw new Error(`Unknown app key in verification plan: ${key}`)

    if (key === 'formdesk' && hasFormdeskDomain) {
      commands.push(
        npmWorkspace('packages/formdesk-domain', 'test:run'),
        npmWorkspace('packages/formdesk-domain', 'lint'),
      )
    }
    commands.push(...appWorkspaceVerificationCommands(app, {
      // App-local responses, permissions and error codes can change consumers
      // without touching trada/foundation/contracts. Preserve bilateral verification
      // for backend changes; only frontend-only edits omit the backend suite.
      frontend: frontendApps.has(key) || backendApps.has(key),
      backend: backendApps.has(key),
    }))
  }
  return appendAdditionalChecks()
}

// The CI matrix owns verify:full and its prerequisite whitespace check. Keep
// every additional command from the formal plan in the supplemental job.
export function createSupplementalPlan(plan) {
  return plan.filter(([command, args]) =>
    !(command === 'git' && args[0] === 'diff' && args[1] === '--check')
    && !(command === 'npm' && args[0] === 'run' && args[1] === 'verify:full'))
}

function selectedPrototypes(classification, availablePrototypes) {
  return [...new Set([
    ...(classification.prototypes ?? []),
    ...(classification.scope === 'full' || classification.hasSharedUi || classification.groups?.includes('tooling') ? availablePrototypes : []),
  ])].sort()
}

export function loadDependencyContext(base = 'HEAD', root = repoRoot) {
  try {
    const readBase = (file) => {
      const result = spawnSync('git', ['show', `${base}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
      if (result.status !== 0) throw new Error(`Cannot read base ${file}`)
      return JSON.parse(result.stdout)
    }
    return {
      baseLock: readBase('package-lock.json'),
      headLock: JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')),
      basePackage: readBase('package.json'),
      headPackage: JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')),
    }
  } catch {
    // Missing history, removed files, or malformed JSON cannot prove a narrow
    // dependency scope. Retain the full path-based fallback.
    return null
  }
}

function gitPaths(args, root = repoRoot) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
  return result.stdout.split('\0').filter(Boolean)
}

export function collectChangedFiles(base = 'HEAD', root = repoRoot) {
  return [...new Set([
    ...gitPaths(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACDMRTUXB', base], root),
    ...gitPaths(['ls-files', '--others', '--exclude-standard', '-z'], root),
  ])]
}

function parseArguments(argv, manifest) {
  const options = { app: null, base: 'HEAD', dryRun: false, json: false, explain: false, supplemental: false, supplementalJson: false }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--dry-run') {
      options.dryRun = true
    } else if (argument === '--json') {
      options.json = true
      options.dryRun = true
    } else if (argument === '--supplemental-json') {
      options.supplementalJson = true
      options.dryRun = true
    } else if (argument === '--supplemental') {
      options.supplemental = true
    } else if (argument === '--explain') {
      options.explain = true
    } else if (argument === '--base') {
      options.base = argv[++index]
      if (!options.base) throw new Error('--base requires a Git revision')
      if (options.base.startsWith('-')) throw new Error('--base must be a Git revision, not an option')
    } else if (argument === '--app') {
      options.app = argv[++index]
      if (!options.app) throw new Error('--app requires an app key')
    } else {
      throw new Error(`Unknown argument: ${argument}`)
    }
  }

  if (options.app === 'platform') options.app = 'passauth'
  if (options.app && !manifest.apps.some((app) => app.key === options.app)) {
    throw new Error(`Unknown app: ${options.app}. Expected one of: ${manifest.apps.map((app) => app.key).join(', ')}`)
  }
  if ((options.supplemental || options.supplementalJson)
    && (options.json || options.app || options.explain || (options.supplemental && options.supplementalJson))) {
    throw new Error('Supplemental mode cannot be combined with --json, --app, --explain, or another supplemental mode')
  }
  if (options.app && options.explain) {
    throw new Error('--explain applies only to affected verification')
  }
  return options
}

function displayCommand([command, args]) {
  return [command, ...args].join(' ')
}

export function formatDuration(durationMs) {
  return `${(durationMs / 1000).toFixed(1)}s`
}

export function executePlan(plan, {
  spawnCommand = spawnSync,
  now = () => performance.now(),
  log = console.log,
} = {}) {
  const startedAt = now()
  const commands = []

  for (const [command, args] of plan) {
    const startedCommandAt = now()
    log(`\n> ${displayCommand([command, args])}`)
    const result = spawnCommand(command, args, { cwd: repoRoot, stdio: 'inherit', env: process.env })
    const durationMs = now() - startedCommandAt
    const entry = {
      command: displayCommand([command, args]),
      durationMs,
      status: result.status,
      signal: result.signal ?? null,
    }
    commands.push(entry)

    if (result.status === 0) {
      log(`✓ completed in ${formatDuration(durationMs)}`)
      continue
    }

    const totalDurationMs = now() - startedAt
    const detail = result.signal ? `signal ${result.signal}` : `exit ${result.status ?? 1}`
    log(`✗ failed after ${formatDuration(durationMs)} (${detail})`)
    log(`Verification failed: ${commands.length - 1}/${plan.length} commands passed in ${formatDuration(totalDurationMs)}.`)
    return { ok: false, commands, totalDurationMs, failedCommand: entry }
  }

  const totalDurationMs = now() - startedAt
  log(`Verification completed: ${commands.length} commands in ${formatDuration(totalDurationMs)}.`)
  return { ok: true, commands, totalDurationMs, failedCommand: null }
}

function main() {
  const manifest = loadAppManifest()
  const options = parseArguments(process.argv.slice(2), manifest)
  const baseResult = spawnSync('git', ['rev-parse', '--verify', `${options.base}^{commit}`], { cwd: repoRoot, encoding: 'utf8' })
  if (baseResult.status !== 0) throw new Error(`Invalid verification base: ${options.base}`)
  // Resolve once: the diff, whitespace check, and optional diagnostics use
  // the same base even when another session advances HEAD.
  options.base = baseResult.stdout.trim()
  const classification = options.app
    ? createExplicitAppClassification(options.app)
    : classifyRequiredVerification(collectChangedFiles(options.base))
  const diagnostic = options.explain && !options.app
    ? resolveVerificationScope(classifyChangedFiles(classification.files, manifest, {
      dependencyContext: loadDependencyContext(options.base),
    }), manifest)
    : null
  const availablePrototypes = Object.entries(prototypes)
    .filter(([, project]) => existsSync(path.join(repoRoot, project.config)))
    .map(([name]) => name)
  const plan = createVerificationPlan(classification, manifest, { base: options.base, availablePrototypes })
  const supplementalPlan = classification.files.length ? createSupplementalPlan(plan) : []
  if (options.supplementalJson) {
    console.log(JSON.stringify({
      base: options.base,
      scope: classification.scope,
      files: classification.files,
      commands: supplementalPlan,
    }, null, 2))
    return
  }
  if (options.json) {
    console.log(JSON.stringify({
      base: options.base,
      ...classification,
      ...(diagnostic ? {
        candidateScope: diagnostic.candidateScope,
        candidateReasons: diagnostic.candidateReasons,
        impact: diagnostic.impact,
        diagnosticGroups: diagnostic.groups,
        diagnosticApps: diagnostic.apps,
      } : {}),
      commands: plan,
    }, null, 2))
    return
  }

  console.log(`Verification scope: ${classification.scope}`)
  if (diagnostic) console.log(`Candidate ownership scope: ${diagnostic.candidateScope}; runtime closure: ${diagnostic.impact.dependencyClosure}`)
  if (options.app) console.log('Explicit App checkpoint only; this does not establish affected or release coverage.')
  console.log(`Base: ${options.base}`)
  if (classification.apps.length > 0) console.log(`Apps: ${classification.apps.join(', ')}`)
  if (classification.groups?.length) console.log(`Check groups: ${classification.groups.join(', ')}`)
  const prototypeNames = selectedPrototypes(classification, availablePrototypes)
  if (prototypeNames.length) console.log(`Prototypes: ${prototypeNames.join(', ')}`)
  if (classification.reasons.length > 0) console.log(`Reasons: ${classification.reasons.join(', ')}`)
  if (diagnostic?.reasons.length) console.log(`Diagnostic reasons: ${diagnostic.reasons.join(', ')}`)

  if (!options.app && classification.files.length === 0) {
    console.log('No changed files found; nothing to verify.')
    return
  }

  const selectedPlan = options.supplemental ? supplementalPlan : plan
  if (options.supplemental && selectedPlan.length === 0) {
    console.log('No supplemental checks for this change.')
    return
  }

  if (options.dryRun) {
    console.log('\nPlanned commands:')
    for (const command of selectedPlan) console.log(`- ${displayCommand(command)}`)
    return
  }
  const report = executePlan(selectedPlan)
  if (!report.ok) process.exitCode = report.failedCommand.status ?? 1
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) main()
