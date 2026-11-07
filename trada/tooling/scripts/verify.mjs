#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fullPlan, npm } from './verify-plan.mjs'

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
  // Markdown and docs/ stay inert. Tests belong to the workspace that owns them:
  // a broken fixture or test must still run that App's suite instead of skipping it.
  const documentationOnly = file => /(?:^|\/)docs?\//.test(file) || /\.(?:md|mdx)$/i.test(file)
  const packages = new Map(workspaces.filter(dir => existsSync(path.join(root, dir, 'package.json')))
    .map(dir => [dir, readJson(`${dir}/package.json`)]))
  const dependencyFiles = []
  if (files.includes('package-lock.json')) {
    const before = JSON.parse(execFileSync('git', ['show', `${base}:package-lock.json`], {cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024})).packages
    const after = readJson('package-lock.json').packages
    const changedEntries = new Set([...Object.keys(before), ...Object.keys(after)].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])))
    const reachesChange = (lock, entry, seen = new Set()) => {
      if (seen.has(entry)) return false
      seen.add(entry)
      if (changedEntries.has(entry)) return true
      const value = lock[entry]
      return Object.keys({...value?.dependencies, ...value?.devDependencies, ...value?.optionalDependencies, ...value?.peerDependencies}).some(name => {
        let parent = entry
        while (true) {
          const target = `${parent ? parent + '/' : ''}node_modules/${name}`
          if (lock[target]) return reachesChange(lock, target, seen)
          if (!parent) return false
          parent = path.posix.dirname(parent)
          if (parent === '.') parent = ''
        }
      })
    }
    for (const dir of packages.keys()) if (reachesChange(before, dir) || reachesChange(after, dir)) dependencyFiles.push(`${dir}/package.json`)
  }
  const owners = [...files, ...dependencyFiles].filter(file => !documentationOnly(file)).map(file => workspaces.find(dir => file.startsWith(`${dir}/`))).filter(Boolean)
  const selected = new Set(owners)
  // Follow declared workspace dependencies, including transitive consumers.
  let changed = true
  while (changed) {
    changed = false
    const names = new Set([...selected].map(dir => packages.get(dir)?.name).filter(Boolean))
    for (const [dir, pkg] of packages) {
      const dependencies = {...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies}
      if (!selected.has(dir) && Object.keys(dependencies).some(name => names.has(name))) {
        selected.add(dir); changed = true
      }
    }
  }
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
    if (scripts.lint) commands.push(npm('--workspace', `./${dir}`, 'run', 'lint'))
    const test = scripts['test:run'] ? 'test:run' : scripts.test ? 'test' : null
    if (test) commands.push(npm('--workspace', `./${dir}`, 'run', test))
    if (appWorkspaces.has(dir) && scripts['build:workspace']) commands.push(npm('--workspace', `./${dir}`, 'run', 'build:workspace'))
  }
  const tooling = files.filter(file => file.startsWith('trada/tooling/') && !documentationOnly(file))
  // Tool changes run their owning tests rather than every deployment simulation.
  const tests = new Set(tooling.flatMap(file => {
    if (!/\.(?:mjs|sh)$/.test(file)) return []
    const test = file.replace(/\.(?:mjs|sh)$/, '.test.mjs')
    return file.endsWith('.test.mjs') ? (existsSync(path.join(root, file)) ? [file] : []) : existsSync(path.join(root, test)) ? [test] : []
  }))
  if (tests.size) commands.push(['node', '--test', ...tests])
  const unmapped = files.filter(file => !documentationOnly(file) && !workspaces.some(dir => file.startsWith(`${dir}/`)) && !tooling.includes(file))
  plan = { scope: files.every(documentationOnly) ? 'docs-only' : 'affected', workspaces: [...selected].sort(), commands, unmapped }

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
