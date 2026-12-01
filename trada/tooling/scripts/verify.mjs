#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { calculateDependencyImpact } from './verification-dependencies.mjs'
import { fullPlan, npm } from './verify-plan.mjs'
import { backendWorkspaceForAppKey, frontendWorkspaceForAppKey, matchFrontendIntegration, matchScopedSharedCompanionDist, matchScopedSharedModule } from './path-ownership.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const readJson = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'))
const rootPackage = readJson('package.json')
const manifest = readJson('trada/foundation/shared/src/app-manifest.json')
const appWorkspaces = new Set(manifest.apps.flatMap(app => [app.frontend.workspace, app.backend.workspace]))
const workspaces = rootPackage.workspaces.flatMap(pattern => {
  if (!pattern.endsWith('/*')) return [pattern]
  const parent = pattern.slice(0, -2)
  if (!existsSync(path.join(root, parent))) return []
  return readdirSync(path.join(root, parent), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(path.join(root, parent, entry.name, 'package.json')))
    .map(entry => `${parent}/${entry.name}`)
})
// Integrations outside npm's workspace list can still contain standalone packages.
const integrationRoot = path.join(root, 'frontend/integrations')
if (existsSync(integrationRoot)) {
  for (const entry of readdirSync(integrationRoot, { withFileTypes: true })) {
    const dir = `frontend/integrations/${entry.name}`
    if (entry.isDirectory()) workspaces.push(dir)
  }
}
const args = process.argv.slice(2)
let base
let json = false
let explicitFull = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') json = true
  else if (args[i] === '--full') explicitFull = true
  else if (args[i] === '--base') {
    // Accept both `verify.mjs --base <sha>` and `npm run verify:affected -- --base <sha>`,
    // where the script already contributes a leading `--base` token.
    const next = args[i + 1]
    if (next && !next.startsWith('--')) base = args[++i]
  } else throw new Error(`Unknown argument: ${args[i]}`)
}
if (args.includes('--base') && !base) throw new Error('--base requires a Git revision: npm run verify:affected -- --base <sha>')
if (explicitFull && base) throw new Error('--full and --base cannot be combined')
if (!explicitFull && !base) base = 'HEAD'
const full = fullPlan()
let plan = { scope: 'full', workspaces: [], commands: full }
if (base) {
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const files = [...new Set([...git('diff', '--name-only', '--no-renames', '-z', base, '--'),
    ...git('ls-files', '--others', '--exclude-standard', '-z')])]
  // Markdown and ordinary docs/ stay inert. Deployment contract files and tests
  // under docs/ops/ are executable verification inputs, not inert documentation.
  const isDocsOpsExecutable = file => file.startsWith('docs/ops/') && /\.(?:mjs|conf|ya?ml)$/i.test(file)
  const documentationOnly = file => !isDocsOpsExecutable(file) && (/(?:^|\/)docs?\//.test(file) || /\.(?:md|mdx)$/i.test(file))
  const packages = new Map(workspaces.filter(dir => existsSync(path.join(root, dir, 'package.json')))
    .map(dir => [dir, readJson(`${dir}/package.json`)]))
  const dependencyFiles = []
  const dependencyUnmapped = []
  if (files.includes('package-lock.json')) {
    const analysis = calculateDependencyImpact({
      baseLock: JSON.parse(execFileSync('git', ['show', `${base}:package-lock.json`], {cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024})),
      headLock: readJson('package-lock.json'),
      basePackage: JSON.parse(execFileSync('git', ['show', `${base}:package.json`], {cwd: root, encoding: 'utf8'})),
      headPackage: rootPackage,
      manifest,
    })
    dependencyFiles.push(...analysis.files)
    dependencyUnmapped.push(...analysis.unmapped)
  }
  const allFrontendWorkspaces = manifest.apps.map(app => app.frontend.workspace).filter(dir => existsSync(path.join(root, dir, 'package.json')))
  const allChangedRuntimeFiles = [...files, ...dependencyFiles].filter(file => !documentationOnly(file))
  const fanOutSelected = new Set()
  const scopedOnlySelected = new Set()
  for (const file of allChangedRuntimeFiles) {
    if (file === 'trada/foundation/shared/releaseVersionPolicy.json') {
      scopedOnlySelected.add('trada/foundation/shared')
      continue
    }
    const integration = matchFrontendIntegration(file)
    if (integration) {
      if (integration.kind === 'dir') scopedOnlySelected.add(integration.path)
      const consumers = integration.scope === 'all-frontends'
        ? allFrontendWorkspaces
        : integration.frontendApps.map(key => frontendWorkspaceForAppKey(key, manifest)).filter(dir => dir && existsSync(path.join(root, dir, 'package.json')))
      for (const dir of consumers) fanOutSelected.add(dir)
      continue
    }
    const scopedModule = matchScopedSharedModule(file) ?? matchScopedSharedCompanionDist(file)
    if (scopedModule) {
      const ownerWorkspace = workspaces.find(dir => file.startsWith(`${dir}/`))
      if (ownerWorkspace) scopedOnlySelected.add(ownerWorkspace)
      const frontends = scopedModule.scope === 'all-frontends'
        ? allFrontendWorkspaces
        : scopedModule.frontendApps.map(key => frontendWorkspaceForAppKey(key, manifest)).filter(dir => dir && existsSync(path.join(root, dir, 'package.json')))
      const backends = scopedModule.backendApps.map(key => backendWorkspaceForAppKey(key, manifest)).filter(dir => dir && existsSync(path.join(root, dir, 'package.json')))
      for (const dir of [...frontends, ...backends]) fanOutSelected.add(dir)
      continue
    }
    const workspace = workspaces.find(dir => file.startsWith(`${dir}/`))
    if (workspace) fanOutSelected.add(workspace)
  }
  // Follow declared workspace dependencies only for non-scoped workspace changes.
  let changed = true
  while (changed) {
    changed = false
    const names = new Set([...fanOutSelected].map(dir => packages.get(dir)?.name).filter(Boolean))
    for (const [dir, pkg] of packages) {
      const dependencies = {...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies}
      if (!fanOutSelected.has(dir) && Object.keys(dependencies).some(name => names.has(name))) {
        fanOutSelected.add(dir); changed = true
      }
    }
  }
  const selected = new Set([...fanOutSelected, ...scopedOnlySelected])
  const commands = []
  // Build only prerequisites of selected workspaces, in dependency order.
  const built = new Set()
  const building = new Set()
  const buildDependencies = dir => {
    if (built.has(dir) || building.has(dir)) return
    building.add(dir)
    const pkg = packages.get(dir)
    for (const name of Object.keys({...pkg?.dependencies, ...pkg?.devDependencies})) {
      const dependency = [...packages].find(([, value]) => value.name === name)?.[0]
      if (dependency) buildDependencies(dependency)
    }
    building.delete(dir); built.add(dir)
    if (!appWorkspaces.has(dir) && pkg?.scripts?.build) commands.push(npm('--workspace', `./${dir}`, 'run', 'build'))
  }
  for (const dir of selected) buildDependencies(dir)
  for (const dir of [...selected].sort()) {
    const scripts = packages.get(dir)?.scripts ?? {}
    if (dir === 'frontend/integrations/themePreference') commands.push(npm('run', 'test:theme-integration'))
    if (dir === 'frontend/integrations/tableViewPreference') commands.push(npm('run', 'test:table-view-integration'))
    if (scripts.lint) commands.push(npm('--workspace', `./${dir}`, 'run', 'lint'))
    const test = scripts['test:run'] ? 'test:run' : scripts.test ? 'test' : null
    if (test) commands.push(npm('--workspace', `./${dir}`, 'run', test))
    if (appWorkspaces.has(dir) && scripts['build:workspace']) commands.push(npm('--workspace', `./${dir}`, 'run', 'build:workspace'))
  }
  const tooling = files.filter(file => file.startsWith('trada/tooling/') && !documentationOnly(file))
  const docsOps = files.filter(isDocsOpsExecutable)
  // Tool changes run their owning tests rather than every deployment simulation.
  const tests = new Set([
    ...tooling.flatMap(file => {
      if (!/\.(?:mjs|sh)$/.test(file)) return []
      const test = file.replace(/\.(?:mjs|sh)$/, '.test.mjs')
      return file.endsWith('.test.mjs') ? (existsSync(path.join(root, file)) ? [file] : []) : existsSync(path.join(root, test)) ? [test] : []
    }),
    ...docsOps.flatMap(file => {
      if (file.endsWith('.test.mjs')) return existsSync(path.join(root, file)) ? [file] : []
      if (file === 'docs/ops/postgres-logging.override.yml') {
        return existsSync(path.join(root, 'docs/ops/postgres-logging.test.mjs')) ? ['docs/ops/postgres-logging.test.mjs'] : []
      }
      if (file.endsWith('.conf')) {
        const test = file.replace(/\.conf$/, '.test.mjs')
        return existsSync(path.join(root, test)) ? [test] : []
      }
      return []
    }),
  ])
  if (tests.size) commands.push(['node', '--test', ...tests])
  if (tooling.some(file => file.startsWith('trada/tooling/config-presets/') && /\.[cm]?[jt]s$/.test(file))) {
    commands.push(npm('run', 'test:tooling'))
  }
  const pythonTests = new Set(tooling.flatMap(file => {
    if (!file.startsWith('trada/tooling/host-maintenance/') || !file.endsWith('.py')) return []
    const test = file.endsWith('.test.py') ? file : file.replace(/\.py$/, '.test.py')
    return existsSync(path.join(root, test)) ? [test] : []
  }))
  for (const pyTest of pythonTests) commands.push(['python3', pyTest])
  const unmapped = files.filter(file => !documentationOnly(file)
    && !matchFrontendIntegration(file)
    && !workspaces.some(dir => file.startsWith(`${dir}/`))
    && !tooling.includes(file)
    && !docsOps.includes(file))
  plan = { scope: files.every(documentationOnly) ? 'docs-only' : 'affected', workspaces: [...selected].sort(), commands, unmapped: [...unmapped, ...dependencyUnmapped] }

}
if (json) console.log(JSON.stringify(plan, null, 2))
else {
  console.log(`Verification scope: ${plan.scope}`)
  if (plan.unmapped?.length) console.log(`未映射检查入口，请按实际用途核对：${plan.unmapped.join(", ")}`)
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --no-experimental-webstorage`.trim() }
  for (const [command, ...argv] of plan.commands) {
    console.log(`\n$ ${[command, ...argv].join(' ')}`)
    const startedAt = Date.now()
    const result = spawnSync(command, argv, { cwd: root, stdio: 'inherit', env })
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    if (result.error) throw result.error
    if (result.status !== 0) {
      console.error(`\nFailed after ${seconds}s: ${[command, ...argv].join(' ')}`)
      process.exit(result.status ?? 1)
    }
    console.log(`Completed in ${seconds}s`)
  }
}
