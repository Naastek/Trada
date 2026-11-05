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
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') json = true
  else if (args[i] === '--base') {
    // Accept both `verify.mjs --base <sha>` and `npm run verify:affected -- --base <sha>`,
    // where the script already contributes a leading `--base` token.
    const next = args[i + 1]
    if (next && !next.startsWith('--')) base = args[++i]
  } else throw new Error(`Unknown argument: ${args[i]}`)
}
if (args.includes('--base') && !base) throw new Error('--base requires a Git revision: npm run verify:affected -- --base <sha>')
const full = fullPlan()
let plan = { scope: 'full', workspaces: [], commands: full }
if (base) {
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const files = [...new Set([...git('diff', '--name-only', '--no-renames', '-z', base, '--'),
    ...git('ls-files', '--others', '--exclude-standard', '-z')])]
  // Markdown and docs/ stay inert. Tests belong to the workspace that owns them:
  // a broken fixture or test must still run that App's suite instead of skipping it.
  const documentationOnly = file => /(?:^|\/)docs?\//.test(file) || /\.(?:md|mdx)$/i.test(file)
  // Shared UI and shared runtime packages fan out to every consumer, so an
  // incremental plan cannot prove them from their own workspace alone.
  const isGlobal = file => /^(?:package(?:-lock)?\.json|trada\/foundation\/|trada\/tooling\/|trada\/design-system\/|packages\/|\.github\/)/.test(file) ||
    /^(?:tsconfig|eslint|vite)(?:[.\-/]|$)/.test(file)
  const mapped = files.map(file => ({ file, workspace: workspaces.find(dir => file.startsWith(`${dir}/`)) }))
  if (files.some(isGlobal) || mapped.some(({ file, workspace }) =>
    (!workspace && !/\.(?:md|mdx)$/i.test(file) && !/^(?:docs?\/)/.test(file)) ||
    (workspace && !existsSync(path.join(root, workspace, 'package.json')) && workspace !== 'frontend/integrations/themePreference'))) {
    plan = { scope: 'full', workspaces: [], commands: full }
  } else if (files.every(documentationOnly)) {
    plan = { scope: 'docs-only', workspaces: [], commands: [] }
  } else {
    const selected = [...new Set(mapped.filter(item => item.workspace).map(item => item.workspace))].sort()
    const commands = []
    // App tests commonly import built package exports, even when the package itself did not change.
    if (selected.length) commands.push(npm('run', 'build:packages'))
    // Cross-App imports are invisible from a single workspace, so the architecture
    // guard (which runs the same boundary evaluation) always runs incrementally too.
    commands.push(npm('run', 'check:architecture'))
    for (const dir of selected) {
      if (!existsSync(path.join(root, dir, 'package.json'))) {
        if (dir === 'frontend/integrations/themePreference') commands.push(npm('run', 'test:theme-integration'))
        else throw new Error(`No test entrypoint for ${dir}`)
        continue
      }
      const scripts = readJson(`${dir}/package.json`).scripts ?? {}
      if (scripts.lint) commands.push(npm('--workspace', `./${dir}`, 'run', 'lint'))
      const test = scripts['test:run'] ? 'test:run' : scripts.test ? 'test' : null
      if (test) commands.push(npm('--workspace', `./${dir}`, 'run', test))
      if (appWorkspaces.has(dir) && scripts['build:workspace']) commands.push(npm('--workspace', `./${dir}`, 'run', 'build:workspace'))
    }
    plan = { scope: 'affected', workspaces: selected, commands }
  }
}
if (json) console.log(JSON.stringify(plan, null, 2))
else {
  console.log(`Verification scope: ${plan.scope}`)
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
