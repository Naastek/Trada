#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const fullVerificationRoots = [
  '.github/',
  'backend/apps/platform/',
  'docs/ops/',
  'packages/backend-kit/',
  'packages/document-text/',
  'packages/contracts/',
  'packages/shared/',
  'scripts/ops/',
  'tooling/',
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
  return documentationFiles.has(file) || file.startsWith('docs/') || file.endsWith('.md')
}

function isRootConfiguration(file) {
  return fullVerificationFiles.has(file) || /^(?:tsconfig|eslint\.config|vite\.config)/.test(file)
}

export function loadAppManifest(root = repoRoot) {
  return JSON.parse(readFileSync(path.join(root, 'packages/shared/src/app-manifest.json'), 'utf8'))
}

export function classifyChangedFiles(inputFiles, manifest) {
  const files = [...new Set(inputFiles.map(normalizeFile).filter(Boolean))].sort()
  const apps = new Set()
  const reasons = new Set()
  let hasSharedUi = false
  let requiresFull = false

  const workspaceOwners = manifest.apps.flatMap((app) => [
    { key: app.key, workspace: `${app.frontend.workspace}/` },
    { key: app.key, workspace: `${app.backend.workspace}/` },
  ])

  for (const file of files) {
    if (isRootConfiguration(file) || fullVerificationRoots.some((root) => file.startsWith(root))) {
      requiresFull = true
      reasons.add(`shared-or-root:${file}`)
      continue
    }

    if (isDocumentation(file)) continue

    if (file.startsWith('frontend/packages/ui/')) {
      hasSharedUi = true
      reasons.add('shared-ui')
      continue
    }

    if (file.startsWith('packages/formdesk-domain/')) {
      apps.add('formdesk')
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
        : 'docs'

  return {
    scope,
    apps: [...apps].sort(),
    files,
    reasons: [...reasons].sort(),
  }
}

function npmRun(script, ...args) {
  return ['npm', ['run', script, ...args]]
}

function npmWorkspace(workspace, script) {
  return ['npm', ['--workspace', `./${workspace}`, 'run', script, '--if-present']]
}

export function createVerificationPlan(classification, manifest, { base = 'HEAD' } = {}) {
  const commands = [['git', ['diff', '--check', base]]]

  if (classification.scope === 'docs') return commands

  if (classification.scope === 'full') {
    commands.push(npmRun('verify:full'))
    return commands
  }

  commands.push(npmRun('build:packages'))

  if (classification.scope === 'frontend') {
    commands.push(
      npmRun('test:web'),
      npmRun('lint:web'),
      npmRun('build:web'),
      npmRun('verify:architecture'),
      npmRun('check:boundaries'),
    )
    return commands
  }

  commands.push(npmRun('check:boundaries'))
  for (const key of classification.apps) {
    const app = manifest.apps.find((candidate) => candidate.key === key)
    if (!app) throw new Error(`Unknown app key in verification plan: ${key}`)

    if (key === 'formdesk') {
      commands.push(
        npmWorkspace('packages/formdesk-domain', 'test:run'),
        npmWorkspace('packages/formdesk-domain', 'lint'),
        npmWorkspace('packages/formdesk-domain', 'build'),
      )
    }

    for (const workspace of [app.frontend.workspace, app.backend.workspace]) {
      commands.push(
        npmWorkspace(workspace, 'test:run'),
        npmWorkspace(workspace, 'lint'),
        npmWorkspace(workspace, 'build'),
      )
    }
  }
  return commands
}

function gitLines(args, root = repoRoot) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
}

export function collectChangedFiles(base = 'HEAD', root = repoRoot) {
  return [...new Set([
    ...gitLines(['diff', '--no-renames', '--name-only', '--diff-filter=ACDMR', base], root),
    ...gitLines(['ls-files', '--others', '--exclude-standard'], root),
  ])]
}

function parseArguments(argv, manifest) {
  const options = { app: null, base: 'HEAD', dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--dry-run') {
      options.dryRun = true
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
  return options
}

function displayCommand([command, args]) {
  return [command, ...args].join(' ')
}

function executePlan(plan) {
  for (const [command, args] of plan) {
    console.log(`\n> ${displayCommand([command, args])}`)
    const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', env: process.env })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}

function main() {
  const manifest = loadAppManifest()
  const options = parseArguments(process.argv.slice(2), manifest)
  const classification = options.app
    ? { scope: 'apps', apps: [options.app], files: [], reasons: [`explicit-app:${options.app}`] }
    : classifyChangedFiles(collectChangedFiles(options.base), manifest)

  console.log(`Verification scope: ${classification.scope}`)
  if (classification.apps.length > 0) console.log(`Apps: ${classification.apps.join(', ')}`)
  if (classification.reasons.length > 0) console.log(`Reasons: ${classification.reasons.join(', ')}`)

  if (!options.app && classification.files.length === 0) {
    console.log('No changed files found; nothing to verify.')
    return
  }

  const plan = createVerificationPlan(classification, manifest, { base: options.base })
  if (options.dryRun) {
    console.log('\nPlanned commands:')
    for (const command of plan) console.log(`- ${displayCommand(command)}`)
    return
  }
  executePlan(plan)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) main()
