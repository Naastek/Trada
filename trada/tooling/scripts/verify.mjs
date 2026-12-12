#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { calculateDependencyImpact } from './verification-dependencies.mjs'
import { fullPlan, npm } from './verify-plan.mjs'
import { backendWorkspaceForAppKey, frontendWorkspaceForAppKey, matchFrontendIntegration, matchScopedSharedCompanionDist, matchScopedSharedModule } from './path-ownership.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../../..')

export function resolveVerifyConcurrency({ envValue = process.env.TRADA_VERIFY_CONCURRENCY, cpuCount = os.cpus().length } = {}) {
  const raw = envValue == null ? '' : String(envValue).trim()
  if (/^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10)
    if (parsed >= 1) return Math.min(16, parsed)
  }
  const safeCpuCount = Number.isFinite(cpuCount) && cpuCount > 0 ? cpuCount : 2
  return Math.max(1, Math.min(4, Math.floor(safeCpuCount / 2) || 1))
}

export async function runParallelPool(items, concurrency, worker, { shouldStop = () => false } = {}) {
  if (items.length === 0) return
  const queue = [...items]
  const workerCount = Math.max(1, Math.min(concurrency, queue.length))
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0 && !shouldStop()) {
      const item = queue.shift()
      if (item === undefined) break
      await worker(item)
    }
  })
  await Promise.all(workers)
}

function buildPlan({ root = DEFAULT_ROOT, args = process.argv.slice(2) } = {}) {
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
  let stages = { prereqCommands: full, workspaceGroups: [], tailCommands: [] }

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
        baseLock: JSON.parse(execFileSync('git', ['show', `${base}:package-lock.json`], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })),
        headLock: readJson('package-lock.json'),
        basePackage: JSON.parse(execFileSync('git', ['show', `${base}:package.json`], { cwd: root, encoding: 'utf8' })),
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
        const dependencies = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }
        if (!fanOutSelected.has(dir) && Object.keys(dependencies).some(name => names.has(name))) {
          fanOutSelected.add(dir); changed = true
        }
      }
    }
    const selected = new Set([...fanOutSelected, ...scopedOnlySelected])
    const prereqCommands = []
    // Build only prerequisites of selected workspaces, in topological dependency order.
    const built = new Set()
    const building = new Set()
    const buildDependencies = dir => {
      if (built.has(dir) || building.has(dir)) return
      building.add(dir)
      const pkg = packages.get(dir)
      for (const name of Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies })) {
        const dependency = [...packages].find(([, value]) => value.name === name)?.[0]
        if (dependency) buildDependencies(dependency)
      }
      building.delete(dir); built.add(dir)
      if (!appWorkspaces.has(dir) && pkg?.scripts?.build) prereqCommands.push(npm('--workspace', `./${dir}`, 'run', 'build'))
    }
    for (const dir of selected) buildDependencies(dir)

    const workspaceGroups = []
    for (const dir of [...selected].sort()) {
      const scripts = packages.get(dir)?.scripts ?? {}
      const groupCommands = []
      if (dir === 'frontend/integrations/themePreference') groupCommands.push(npm('run', 'test:theme-integration'))
      if (dir === 'frontend/integrations/tableViewPreference') groupCommands.push(npm('run', 'test:table-view-integration'))
      if (dir === 'frontend/integrations/tradeLineage') {
        groupCommands.push(['./node_modules/.bin/vitest', 'run', '--config', 'frontend/integrations/tradeLineage/vitest.config.ts'])
      }
      if (dir.startsWith('frontend/integrations/')) groupCommands.push(npm('run', 'lint:integrations'))
      // Prerequisites are already built in prereqCommands; prefer *:prepared scripts
      // when declared so parallel workspaces never rewrite shared package dist/ concurrently.
      const lintScript = scripts['lint:prepared'] ? 'lint:prepared' : scripts.lint ? 'lint' : null
      if (lintScript) groupCommands.push(npm('--workspace', `./${dir}`, 'run', lintScript))
      const testScript = scripts['test:prepared'] ? 'test:prepared' : scripts['test:run'] ? 'test:run' : scripts.test ? 'test' : null
      if (testScript) groupCommands.push(npm('--workspace', `./${dir}`, 'run', testScript))
      if (appWorkspaces.has(dir) && scripts['build:workspace']) groupCommands.push(npm('--workspace', `./${dir}`, 'run', 'build:workspace'))
      if (groupCommands.length > 0) {
        workspaceGroups.push({ workspace: dir, commands: groupCommands })
      }
    }

    const tailCommands = []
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
        if (file.endsWith('.conf')) {
          const test = file.replace(/\.conf$/, '.test.mjs')
          return existsSync(path.join(root, test)) ? [test] : []
        }
        return []
      }),
    ])
    if (tests.size) tailCommands.push(['node', '--test', ...tests])
    if (tooling.some(file => file.startsWith('trada/tooling/config-presets/') && /\.[cm]?[jt]s$/.test(file))) {
      tailCommands.push(npm('run', 'test:tooling'))
    }
    const pythonTests = new Set(tooling.flatMap(file => {
      if (!file.startsWith('trada/tooling/host-maintenance/') || !file.endsWith('.py')) return []
      const test = file.endsWith('.test.py') ? file : file.replace(/\.py$/, '.test.py')
      return existsSync(path.join(root, test)) ? [test] : []
    }))
    for (const pyTest of pythonTests) tailCommands.push(['python3', pyTest])

    const commands = [
      ...prereqCommands,
      ...workspaceGroups.flatMap(group => group.commands),
      ...tailCommands,
    ]
    const unmapped = files.filter(file => !documentationOnly(file)
      && !matchFrontendIntegration(file)
      && !workspaces.some(dir => file.startsWith(`${dir}/`))
      && !tooling.includes(file)
      && !docsOps.includes(file))
    plan = {
      scope: files.every(documentationOnly) ? 'docs-only' : 'affected',
      workspaces: [...selected].sort(),
      commands,
      unmapped: [...unmapped, ...dependencyUnmapped],
    }
    stages = { prereqCommands, workspaceGroups, tailCommands }
  }

  return { json, plan, stages }
}

export function summarizeRealPostgresSuiteResults(outputText, workspace = '') {
  const plain = String(outputText || '').replace(/\x1b\[[0-9;]*m/g, '')
  const byFile = new Map()
  // Matches Vitest summary lines for real PostgreSQL suites (e.g. arApPostgres.test.ts):
  //   ✓ server/arApPostgres.test.ts (12 tests) 3.4s
  //   ↓ server/arApPostgres.test.ts (12 tests | 12 skipped)
  //   ❯ server/arApPostgres.test.ts (12 tests | 1 failed | 2 skipped) 1.2s
  const linePattern = /^\s*[✓×❯↓]\s+([^\s()]*Postgres\.test\.[cm]?[jt]sx?)\s+\(([^)]+)\)/gim
  for (const match of plain.matchAll(linePattern)) {
    const file = match[1]
    const details = match[2]
    const totalMatch = /(\d+)\s+tests?/i.exec(details)
    if (!totalMatch) continue
    const total = Number.parseInt(totalMatch[1], 10)
    const failedMatch = /(\d+)\s+failed/i.exec(details)
    const skippedMatch = /(\d+)\s+skipped/i.exec(details)
    const failed = failedMatch ? Number.parseInt(failedMatch[1], 10) : 0
    const skipped = skippedMatch ? Number.parseInt(skippedMatch[1], 10) : 0
    const executed = Math.max(0, total - skipped)
    const passed = Math.max(0, executed - failed)
    byFile.set(`${workspace}::${file}`, { workspace, file, total, executed, passed, failed, skipped })
  }
  const suites = [...byFile.values()]
  return {
    suites,
    totalExecuted: suites.reduce((acc, s) => acc + s.executed, 0),
    totalPassed: suites.reduce((acc, s) => acc + s.passed, 0),
    totalFailed: suites.reduce((acc, s) => acc + s.failed, 0),
    totalSkipped: suites.reduce((acc, s) => acc + s.skipped, 0),
  }
}

function mergeRealPostgresSummaries(summaries) {
  const byKey = new Map()
  for (const summary of summaries) {
    for (const suite of summary.suites ?? []) {
      byKey.set(`${suite.workspace}::${suite.file}`, suite)
    }
  }
  const suites = [...byKey.values()]
  return {
    suites,
    totalExecuted: suites.reduce((acc, s) => acc + s.executed, 0),
    totalPassed: suites.reduce((acc, s) => acc + s.passed, 0),
    totalFailed: suites.reduce((acc, s) => acc + s.failed, 0),
    totalSkipped: suites.reduce((acc, s) => acc + s.skipped, 0),
  }
}

function printRealPostgresSummary(merged) {
  if (!merged.suites.length) return
  console.log(
    `\n[Real PostgreSQL Suites] executed=${merged.totalExecuted}, passed=${merged.totalPassed}, failed=${merged.totalFailed}, skipped=${merged.totalSkipped}`,
  )
  for (const suite of merged.suites) {
    const prefix = suite.workspace ? `${suite.workspace} :: ` : ''
    console.log(
      `  - ${prefix}${suite.file}: executed=${suite.executed}, passed=${suite.passed}, failed=${suite.failed}, skipped=${suite.skipped}`,
    )
  }
  if (merged.totalSkipped > 0) {
    console.log(
      `[Real PostgreSQL Suites] WARNING: ${merged.totalSkipped} real PostgreSQL test(s) were SKIPPED (ensure RICHER_TEST_DATABASE_URL points to a dedicated *richer_test* database before treating PG concurrency/lock suites as verified).`,
    )
  }
}

function runCommandStreaming([command, ...argv], { cwd, env, label = '' }) {
  const prefix = label ? `[${label}] ` : ''
  const cmdLine = [command, ...argv].join(' ')
  console.log(`\n${prefix}$ ${cmdLine}`)
  const startedAt = Date.now()
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, argv, { cwd, env, stdio: ['inherit', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => {
      const text = chunk.toString()
      stdout += text
      process.stdout.write(text)
    })
    child.stderr.on('data', chunk => {
      const text = chunk.toString()
      stderr += text
      process.stderr.write(text)
    })
    child.on('error', rejectPromise)
    child.on('close', code => {
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
      if (code !== 0) {
        const exitCode = code ?? 1
        console.error(`\n${prefix}Failed after ${seconds}s (exit ${exitCode}): ${cmdLine}`)
        resolvePromise({ ok: false, exitCode, cmdLine, seconds, label, stdout, stderr })
        return
      }
      console.log(`${prefix}Completed in ${seconds}s`)
      resolvePromise({ ok: true, exitCode: 0, cmdLine, seconds, label, stdout, stderr })
    })
  })
}

function runCommandBuffered([command, ...argv], { cwd, env }) {
  const startedAt = Date.now()
  const cmdLine = [command, ...argv].join(' ')
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk.toString() })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.on('error', rejectPromise)
    child.on('close', code => {
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
      resolvePromise({
        ok: code === 0,
        exitCode: code ?? 1,
        cmdLine,
        seconds,
        stdout,
        stderr,
      })
    })
  })
}

async function runStages({ root, stages, env, concurrency }) {
  const pgSummaries = []
  const recordOutput = (output, workspace = '') => {
    const parsed = summarizeRealPostgresSuiteResults(output, workspace)
    if (parsed.suites.length > 0) pgSummaries.push(parsed)
  }

  for (const command of stages.prereqCommands) {
    const res = await runCommandStreaming(command, { cwd: root, env })
    recordOutput(`${res.stdout}\n${res.stderr}`)
    if (!res.ok) {
      printRealPostgresSummary(mergeRealPostgresSummaries(pgSummaries))
      return res.exitCode
    }
  }

  const { workspaceGroups } = stages
  if (workspaceGroups.length === 1 || concurrency <= 1) {
    for (const group of workspaceGroups) {
      for (const command of group.commands) {
        const res = await runCommandStreaming(command, { cwd: root, env, label: group.workspace })
        recordOutput(`${res.stdout}\n${res.stderr}`, group.workspace)
        if (!res.ok) {
          printRealPostgresSummary(mergeRealPostgresSummaries(pgSummaries))
          return res.exitCode
        }
      }
    }
  } else if (workspaceGroups.length > 1) {
    const poolSize = Math.min(concurrency, workspaceGroups.length)
    console.log(`\nRunning ${workspaceGroups.length} workspace verification groups in parallel (concurrency=${poolSize})`)
    const failures = []
    await runParallelPool(
      workspaceGroups,
      poolSize,
      async group => {
        for (const command of group.commands) {
          const res = await runCommandBuffered(command, { cwd: root, env })
          recordOutput(`${res.stdout}\n${res.stderr}`, group.workspace)
          if (res.ok) {
            console.log(`\n[${group.workspace}] $ ${res.cmdLine}`)
            if (res.stdout) process.stdout.write(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`)
            if (res.stderr) process.stderr.write(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`)
            console.log(`[${group.workspace}] Completed in ${res.seconds}s`)
          } else {
            console.error(`\n[${group.workspace}] FAILED after ${res.seconds}s (exit ${res.exitCode}): ${res.cmdLine}`)
            if (res.stdout) process.stderr.write(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`)
            if (res.stderr) process.stderr.write(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`)
            failures.push({ workspace: group.workspace, cmdLine: res.cmdLine, exitCode: res.exitCode, seconds: res.seconds })
            break
          }
        }
      },
      { shouldStop: () => failures.length > 0 },
    )
    if (failures.length > 0) {
      printRealPostgresSummary(mergeRealPostgresSummaries(pgSummaries))
      console.error('\nWorkspace verification failed:')
      for (const failure of failures) {
        console.error(`  - [${failure.workspace}] exit ${failure.exitCode} after ${failure.seconds}s: ${failure.cmdLine}`)
      }
      return failures[0].exitCode
    }
  }

  for (const command of stages.tailCommands) {
    const res = await runCommandStreaming(command, { cwd: root, env })
    recordOutput(`${res.stdout}\n${res.stderr}`)
    if (!res.ok) {
      printRealPostgresSummary(mergeRealPostgresSummaries(pgSummaries))
      return res.exitCode
    }
  }
  printRealPostgresSummary(mergeRealPostgresSummaries(pgSummaries))
  return 0
}

async function runCli() {
  const { json, plan, stages } = buildPlan({ root: DEFAULT_ROOT, args: process.argv.slice(2) })
  if (json) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  console.log(`Verification scope: ${plan.scope}`)
  if (plan.unmapped?.length) console.log(`未映射检查入口，请按实际用途核对：${plan.unmapped.join(', ')}`)
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --no-experimental-webstorage`.trim() }
  const concurrency = resolveVerifyConcurrency()
  const exitCode = await runStages({ root: DEFAULT_ROOT, stages, env, concurrency })
  if (exitCode !== 0) process.exit(exitCode)
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH)) {
  runCli().catch(error => {
    console.error(error instanceof Error ? error.stack || error.message : String(error))
    process.exit(1)
  })
}
