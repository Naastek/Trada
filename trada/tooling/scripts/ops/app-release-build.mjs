#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { importRequestedAppBundle } from './app-release-bundle.mjs'
import { buildCapacity, buildConcurrency, commandRunner, runBuilds } from './release-build-runner.mjs'

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const SUPPORT_WORKSPACES = [
  'trada/foundation/shared',
  'trada/foundation/contracts',
  'trada/foundation/backend-kit',
  'packages/formdesk-domain',
  'packages/logistics-pdf-renderer',
  'packages/document-text',
  'packages/feishu-identity',
  'packages/trada-core-db',
  'trada/design-system',
]

function fail(message) {
  throw new Error(`App release build: ${message}`)
}

function validWorkspace(value) {
  return typeof value === 'string' && /^(?:(?:frontend|backend|packages)\/[a-z0-9-]+(?:\/[a-z0-9-]+)*|trada\/foundation\/(?:shared|contracts|backend-kit)|trada\/design-system)$/.test(value)
}

function readPackage(workspace, root) {
  if (!validWorkspace(workspace)) fail(`unsafe workspace ${String(workspace)}`)
  try {
    const pkg = JSON.parse(readFileSync(resolve(root, workspace, 'package.json'), 'utf8'))
    if (!pkg || typeof pkg.name !== 'string') fail(`package metadata is invalid for ${workspace}`)
    return pkg
  } catch (error) {
    fail(`cannot read package metadata for ${workspace}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function appEntries(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.apps)) fail('manifest is invalid')
  const frontends = new Map()
  const backends = new Map()
  for (const entry of manifest.apps) {
    if (!entry || entry.runtimeEnabled !== true) continue
    if (typeof entry.key !== 'string' || frontends.has(entry.key)
      || !validWorkspace(entry.frontend?.workspace) || !validWorkspace(entry.backend?.workspace)) fail('business app manifest entry is invalid')
    const app = {
      key: entry.key,
      frontendWorkspace: entry.frontend.workspace,
      backendWorkspace: entry.backend.workspace,
    }
    frontends.set(entry.key, app)
    if (entry.kind === 'business-app') backends.set(entry.key, app)
  }
  if (!frontends.size || !backends.size) fail('manifest has no runtime frontend or business backend')
  return { frontends, backends }
}

function validateKeys(entries, frontendApps, backendApps) {
  if (!Array.isArray(frontendApps) || !Array.isArray(backendApps)) fail('frontendApps and backendApps must be arrays')
  const check = (keys, label, allowed) => {
    if (new Set(keys).size !== keys.length) fail(`${label} contains duplicate app keys`)
    for (const key of keys) if (typeof key !== 'string' || !allowed.has(key)) fail(`unsupported ${label} app ${String(key)}`)
  }
  check(frontendApps, 'frontend', entries.frontends)
  check(backendApps, 'backend', entries.backends)
  if (frontendApps.length + backendApps.length === 0) fail('at least one app surface is required')
}

function workspaceGraph(entries, root) {
  const workspaces = new Set(SUPPORT_WORKSPACES)
  for (const entry of entries.frontends.values()) workspaces.add(entry.frontendWorkspace)
  for (const entry of entries.backends.values()) {
    workspaces.add(entry.backendWorkspace)
  }
  const byName = new Map()
  for (const workspace of workspaces) {
    if (!existsSync(resolve(root, workspace, 'package.json'))) continue
    const pkg = readPackage(workspace, root)
    if (byName.has(pkg.name)) fail(`duplicate workspace package ${pkg.name}`)
    byName.set(pkg.name, { workspace, pkg })
  }
  return byName
}

function dependencyOrder(byName, targets) {
  const ordered = []
  const visiting = new Set()
  const visited = new Set()
  const visit = (workspace) => {
    if (visited.has(workspace)) return
    if (visiting.has(workspace)) fail(`workspace dependency cycle at ${workspace}`)
    const node = [...byName.values()].find((candidate) => candidate.workspace === workspace)
    if (!node) fail(`missing package metadata for ${workspace}`)
    visiting.add(workspace)
    for (const [name, version] of Object.entries(node.pkg.dependencies ?? {})) {
      if (typeof version === 'string' && version.startsWith('file:')) {
        const dependency = byName.get(name)
        if (!dependency) fail(`${workspace} has an unrecognised local dependency ${name}`)
        visit(dependency.workspace)
      }
    }
    visiting.delete(workspace)
    visited.add(workspace)
    ordered.push(workspace)
  }
  for (const workspace of targets) visit(workspace)
  return ordered
}

/**
 * Produce an isolated build plan. Only selected app workspaces and the local
 * workspaces they declare as runtime dependencies are installed or built.
 */
export function createAppBuildPlan(manifest, frontendApps, backendApps, root = REPOSITORY_ROOT) {
  const entries = appEntries(manifest)
  validateKeys(entries, frontendApps, backendApps)
  const frontend = frontendApps.map((key) => ({ key, workspace: entries.frontends.get(key).frontendWorkspace, surface: 'frontend' }))
  const backend = backendApps.map((key) => ({ key, workspace: entries.backends.get(key).backendWorkspace, surface: 'backend' }))
  const targets = [...frontend, ...backend]
  const byName = workspaceGraph(entries, root)
  const installWorkspaces = dependencyOrder(byName, targets.map((target) => target.workspace))
  const targetWorkspaces = new Set(targets.map((target) => target.workspace))
  const packageWorkspaces = installWorkspaces.filter((workspace) => !targetWorkspaces.has(workspace) && typeof [...byName.values()].find((node) => node.workspace === workspace)?.pkg.scripts?.build === 'string')
  return {
    frontendApps: frontend,
    backendApps: backend,
    installWorkspaces,
    installArgs: [
      'ci', '--include=dev', '--include-workspace-root=false', '--prefer-offline', '--no-audit', '--no-fund',
      ...installWorkspaces.flatMap((workspace) => ['--workspace', `./${workspace}`]),
    ],
    packageBuilds: [...new Set(packageWorkspaces.map(workspace=>workspace==='trada/foundation/contracts'?'trada/foundation/shared':workspace))],
    appBuilds: targets,
  }
}

function readJson(filename, label) {
  try { return JSON.parse(readFileSync(filename, 'utf8')) }
  catch (error) { fail(`cannot read ${label}: ${error instanceof Error ? error.message : String(error)}`) }
}

export async function buildApps(root, releasePlan, { productionEnvironment = null } = {}) {
  const cwd = realpathSync(root)
  const manifest = readJson(resolve(cwd, 'trada/foundation/shared/src/app-manifest.json'), 'app manifest')
  if (!releasePlan || !['app', 'frontend'].includes(releasePlan.mode)) fail('plan must select app or frontend mode')
  const prebuilt=importRequestedAppBundle(cwd,releasePlan)
  if (prebuilt && !releasePlan.backendApps.length) return
  const plan = createAppBuildPlan(manifest, prebuilt?[]:releasePlan.frontendApps, releasePlan.backendApps, cwd)
  const runner = commandRunner(cwd)
  const started = Date.now()
  try {
    await runner.run('install', 'npm', plan.installArgs)
    for (const workspace of plan.packageBuilds) {
      await runner.run(`package:${workspace}`, 'npm', ['--workspace', `./${workspace}`, 'run', 'build'])
    }
    const capacity = buildCapacity()
    const concurrency = Math.min(plan.appBuilds.length, buildConcurrency(capacity))
    console.log(`[app-build] jobs=${concurrency}, cpu=${capacity.cpuCount}, availableMiB=${Math.floor(capacity.memoryBytes / 1024 ** 2)}`)
    await runBuilds(plan.appBuilds, concurrency, (app) => runner.run(`${app.surface}:${app.key}`, 'npm', ['--workspace', `./${app.workspace}`, 'run', 'build:workspace', ...(app.surface === 'frontend' && productionEnvironment ? ['--', '--mode', 'production'] : [])], { env: app.surface === 'frontend' ? productionEnvironment?.(app.key) : undefined }), runner.isCancelled)
  } catch (error) {
    process.exitCode = runner.exitCode() || 1
    throw error
  } finally {
    await runner.dispose()
    if (!runner.isCancelled()) console.log(`[app-build] total ${Date.now() - started}ms`)
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [root, planPath] = process.argv.slice(2)
  try {
    if (!root || !planPath || process.argv.length !== 4) fail('usage: app-release-build.mjs <root> <plan-json-path>')
    await buildApps(root, readJson(planPath, 'release plan'))
  } catch (error) {
    if (!(process.exitCode >= 128)) console.error(error instanceof Error ? error.message : String(error))
    process.exitCode ||= 1
  }
}
