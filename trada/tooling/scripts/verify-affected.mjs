#!/usr/bin/env node

import { existsSync, readFileSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { analyzeDependencyChanges } from './verification-dependencies.mjs'
import { groupForFile, analyzeRootScripts, prototypeForFile, prototypes } from './verification-groups.mjs'
import { resolveVerificationScope } from './verification-runtime-impact.mjs'
import { workspacePreparation } from './verification-workspaces.mjs'
import { createVerificationReceipt, readVerificationReceipt, reserveVerificationReport, assertVerificationReportPath } from './verification-receipt.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const fullVerificationRoots = [
  '.github/',
  'backend/apps/platform/',
  'docs/ops/',
  'trada/foundation/backend-kit/',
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

// The formal gate uses the reviewed ownership and runtime consumer rules.
export function classifyRequiredVerification(inputFiles, manifest = loadAppManifest(), options = {}) {
  return resolveVerificationScope(classifyChangedFiles(inputFiles, manifest, options), manifest)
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
  const packageWorkspaces = new Set()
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
    if (classifiedRootFiles.has(file) || isDocumentation(file)) continue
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

    const ownedPackage = [
      ['packages/document-text/', 'packages/document-text', ['expenses', 'buttercheck']],
      ['packages/feishu-identity/', 'packages/feishu-identity', ['passauth', 'seal', 'expenses']],
      ['backend/integrations/feishu-ingress/', 'backend/integrations/feishu-ingress', ['passauth', 'seal', 'expenses']],
    ].find(([prefix]) => file.startsWith(prefix))
    if (ownedPackage) {
      packageWorkspaces.add(ownedPackage[1])
      for (const key of ownedPackage[2]) if (manifest.apps.some(app => app.key === key)) { apps.add(key); backendApps.add(key) }
      reasons.add(`owned-package:${ownedPackage[1]}`)
      continue
    }
    if (file.startsWith('frontend/integrations/themePreference/') || file.startsWith('frontend/integrations/feishuIdentity/')) {
      hasSharedUi = true
      reasons.add(`frontend-integration:${file.split('/')[2]}`)
      if (file.startsWith('frontend/integrations/feishuIdentity/')) {
        for (const key of ['passauth', 'seal', 'expenses']) if (manifest.apps.some(app => app.key === key)) { apps.add(key); backendApps.add(key) }
      }
      continue
    }

    if (file.startsWith('packages/formdesk-domain/')) {
      apps.add('formdesk')
      frontendApps.add('formdesk')
      backendApps.add('formdesk')
      hasFormdeskDomain = true
      packageWorkspaces.add('packages/formdesk-domain')
      reasons.add('formdesk-owned-domain')
      continue
    }

    if (file.startsWith('backend/apps/platform/')) {
      requiresFull = true
      reasons.add(`shared-or-root:${file}`)
      continue
    }

    const owner = workspaceOwners.find(({ workspace }) => file.startsWith(workspace))
    if (owner) {
      const app = manifest.apps.find(app => app.key === owner.key)
      const relative = file.slice(owner.workspace.length)
      const roots = app[owner.side].sourceRoots ?? [owner.side === 'frontend' ? 'src' : 'server']
      const source = roots.some(root => relative.startsWith(`${root}/`))
      const testRoot = /^(?:tests?|__tests__|fixtures)\//.test(relative)
      const config = /^(?:package\.json|(?:tsconfig[^/]*|vite\.config|vitest[^/]*|eslint\.config)\.[cm]?[jt]s(?:on)?|index\.html|\.env\.example)$/.test(relative)
      const assets = owner.side === 'frontend' && relative.startsWith('public/')
      const migration = owner.side === 'backend' && /^(?:drizzle|migrations?|seeds?)\//.test(relative)
      if ((!source && !testRoot && !config && !assets && !migration) || /(?:^|\/)(?:Dockerfile|docker-compose[^/]*)$|\.sh$/.test(relative)) {
        requiresFull = true
        reasons.add(`unregistered-workspace-input:${file}`)
        continue
      }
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
    packageWorkspaces: [...packageWorkspaces].sort(),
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
  return ['npm', ['--workspace', `./${workspace}`, 'run', script]]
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
      npmWorkspace(app.frontend.workspace, app.key==='formdesk'?'test:prepared':'test:run'),
      npmWorkspace(app.frontend.workspace, app.key==='formdesk'?'lint:prepared':'lint'),
      workspaceBuild(app.frontend.workspace),
    )
  }
  if (backend) {
    commands.push(
      npmWorkspace(app.backend.workspace, app.key==='formdesk'?'test:prepared':'test:run'),
      npmWorkspace(app.backend.workspace, app.key==='formdesk'?'lint:prepared':'lint'),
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
    if (groups.has('ops') && classification.scope !== 'full') commands.push(npmRun('test:ops:prepared'))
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

  commands.push(npmRun('check:file-size'))
  if (needsArchitecture) commands.push(npmRun('build:packages'), ...packageVerificationCommands())
  const frontendApps = new Set(classification.scope === 'frontend'
    ? manifest.apps.filter(app => app.runtimeEnabled !== false).map(app => app.key)
    : selectedAppKeys(classification, 'frontendApps'))
  const backendApps = new Set(selectedAppKeys(classification, 'backendApps'))
  for (const key of backendApps) frontendApps.add(key)
  const appKeys = [...new Set([...frontendApps, ...backendApps])].sort()
  if (frontendApps.has('passauth') && classification.scope !== 'frontend') commands.push(['node', ['frontend/apps/platform/static/index.test.mjs']])
  const targets = appKeys.flatMap(key => {
    const app = manifest.apps.find(candidate => candidate.key === key)
    if (!app) throw new Error(`Unknown app key in verification plan: ${key}`)
    return [...(frontendApps.has(key) ? [app.frontend.workspace] : []), ...(backendApps.has(key) ? [app.backend.workspace] : [])]
  })
  if (!needsArchitecture) commands.push(...workspacePreparation(targets))
  commands.push(npmRun('check:boundaries'), copyGuard)
  if (targets.length) commands.push(['node', ['trada/tooling/scripts/verify-architecture.mjs']])
  const packages = new Set(classification.packageWorkspaces ?? [])
  if (classification.hasFormdeskDomain ?? (appKeys.includes('formdesk') && !classification.frontendApps)) packages.add('packages/formdesk-domain')
  if (classification.scope === 'frontend') {
    packages.add('trada/design-system')
    commands.push(['node', ['frontend/apps/platform/static/index.test.mjs']])
  }
  if (!targets.length && packages.size) {
    commands.push(...workspacePreparation([...packages]))
    for (const workspace of packages) commands.push(npmWorkspace(workspace, 'build'))
  }
  if (classification.files.some(file => file.startsWith('frontend/integrations/themePreference/'))) commands.push(npmRun('test:theme-integration'))
  for (const workspace of packages) {
    commands.push(npmWorkspace(workspace, workspace === 'trada/design-system' ? 'test' : workspace==='packages/document-text'?'test:prepared':'test:run'), npmWorkspace(workspace, 'lint'))
  }
  for (const key of appKeys) {
    const app = manifest.apps.find(candidate => candidate.key === key)
    commands.push(...appWorkspaceVerificationCommands(app, { frontend: frontendApps.has(key), backend: backendApps.has(key) }))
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

export function assertVerificationPaths(files, root = repoRoot) {
  for (const file of files) {
    if (path.isAbsolute(file) || file.split('/').some(part => part === '..')) throw new Error(`Unsafe verification path: ${file}`)
    let current = root
    for (const part of file.split('/')) {
      current = path.join(current, part)
      let stat
      try { stat = lstatSync(current) } catch (error) { if (error.code === 'ENOENT') break; throw error }
      if (stat.isSymbolicLink()) throw new Error(`Verification input is a symbolic link: ${file}`)
    }
  }
}

function parseArguments(argv, manifest) {
  const options = { app: null, base: 'HEAD', dryRun: false, json: false, explain: false, supplemental: false, supplementalJson: false, reportFile: null, reuseFile: null }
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
    } else if (argument === '--report' || argument === '--reuse-report') {
      const value=argv[++index]
      if(!value || value.startsWith('-')) throw new Error(`${argument} requires a file path`)
      options[argument==='--report'?'reportFile':'reuseFile']=value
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
  receipt = null,
} = {}) {
  const startedAt = now()
  const commands = []

  for (const [index,[command,args]] of plan.entries()) {
    const task=receipt?.before([command,args],index)
    const startedCommandAt = now()
    log(`\n> ${displayCommand([command, args])}`)
    const result = task?.reused ? {status:0,signal:null} : spawnCommand(command, args, { cwd: repoRoot, stdio: 'inherit', env: process.env })
    const durationMs = now() - startedCommandAt
    const entry = {
      command: displayCommand([command, args]),
      durationMs,
      status: result.status,
      signal: result.signal ?? null,
    }
    if(task?.reused) entry.reused=true
    receipt?.after(task,entry)
    commands.push(entry)

    if (result.status === 0) {
      log(`✓ ${task?.reused?'reused matching explicit report':'completed'} in ${formatDuration(durationMs)}`)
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
  for(const file of [options.reportFile,options.reuseFile].filter(Boolean)) assertVerificationReportPath(repoRoot,file)
  const baseResult = spawnSync('git', ['rev-parse', '--verify', `${options.base}^{commit}`], { cwd: repoRoot, encoding: 'utf8' })
  if (baseResult.status !== 0) throw new Error(`Invalid verification base: ${options.base}`)
  // Resolve once: the diff, whitespace check, and optional diagnostics use
  // the same base even when another session advances HEAD.
  options.base = baseResult.stdout.trim()
  const changedFiles = collectChangedFiles(options.base)
  assertVerificationPaths(changedFiles)
  const classification = options.app
    ? createExplicitAppClassification(options.app)
    : classifyRequiredVerification(changedFiles, manifest, { dependencyContext: loadDependencyContext(options.base) })
  const diagnostic = options.explain && !options.app
    ? resolveVerificationScope(classifyChangedFiles(classification.files, manifest, {
      dependencyContext: loadDependencyContext(options.base),
    }), manifest)
    : null
  const availablePrototypes = Object.entries(prototypes)
    .filter(([, project]) => existsSync(path.join(repoRoot, project.config)))
    .map(([name]) => name)
  const plan = createVerificationPlan(classification, manifest, { base: options.base, availablePrototypes })
  const supplementalPlan = classification.files.length ? createSupplementalPlan(classification.scope === 'docs' ? plan
    : createVerificationPlan({ ...classification, scope: 'full' }, manifest, { base: options.base, availablePrototypes })) : []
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
  const writeReport=options.reportFile?reserveVerificationReport(options.reportFile):null
  const receipt=(options.reportFile||options.reuseFile)?createVerificationReceipt(repoRoot,{base:options.base,reuse:options.reuseFile?readVerificationReceipt(options.reuseFile):null}):null
  let report
  try {report=executePlan(selectedPlan,{receipt})} finally {if(writeReport) writeReport(receipt.finish(Boolean(report?.ok)))}
  if (!report.ok) process.exitCode = report.failedCommand.status ?? 1
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) main()
