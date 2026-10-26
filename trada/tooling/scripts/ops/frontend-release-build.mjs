#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { availableParallelism, freemem } from 'node:os'
import path from 'node:path'
import { importRequestedAppBundle } from './app-release-bundle.mjs'
import { pathToFileURL } from 'node:url'

const GiB = 1024 ** 3
export const frontendBuildApps = Object.freeze(['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'])
const supportedApps = new Set(frontendBuildApps)

export function createBuildPlan(manifest, keys) {
  if (!keys.length || new Set(keys).size !== keys.length) throw new Error('Expected unique frontend App keys')
  const apps = keys.map((key) => {
    const entry = manifest.apps?.find((app) => app.key === key && app.runtimeEnabled === true)
    const workspace = entry?.frontend?.workspace
    if (!supportedApps.has(key) || !/^frontend\/apps\/[a-z]+$/.test(workspace ?? '')) throw new Error(`Unsupported frontend: ${key}`)
    return { key, workspace }
  })
  const workspaces = ['trada/foundation/shared', 'trada/foundation/contracts', 'trada/design-system', ...apps.map((app) => app.workspace)]
  if (keys.includes('formdesk')) workspaces.push('packages/formdesk-domain')
  return {
    apps,
    installArgs: ['ci', '--include=dev', '--include-workspace-root=false', '--prefer-offline', '--no-audit', '--no-fund', ...workspaces.flatMap((workspace) => ['--workspace', `./${workspace}`])],
  }
}

export function buildConcurrency({ cpuCount, memoryBytes }) {
  // At most two builds, with 2 GiB per build and 1 GiB left for other work.
  // Unknown or scarce capacity keeps the previous serial behavior.
  if (!Number.isFinite(cpuCount) || !Number.isFinite(memoryBytes)) return 1
  return Math.max(1, Math.min(2, Math.floor(cpuCount), Math.floor((memoryBytes - GiB) / (2 * GiB))))
}

export function buildCapacity() {
  let cpuCount = availableParallelism()
  // availableParallelism considers affinity; also respect a Linux cgroup quota.
  try {
    const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/)
    if (quota !== 'max' && Number(quota) > 0 && Number(period) > 0) cpuCount = Math.min(cpuCount, Number(quota) / Number(period))
  } catch { /* Non-Linux or unrestricted host. */ }
  const constrainedFree = typeof process.availableMemory === 'function' ? process.availableMemory() : freemem()
  return { cpuCount, memoryBytes: Math.min(freemem(), constrainedFree) }
}

export async function runBuilds(tasks, concurrency, run, isCancelled = () => false) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 2) throw new Error('Build concurrency must be 1 or 2')
  let next = 0
  let failed = false
  const errors = new Map()
  const worker = async () => {
    while (!failed && !isCancelled() && next < tasks.length) {
      const index = next++
      try { await run(tasks[index]) }
      catch (error) { failed = true; errors.set(index, error) }
    }
  }
  // Drain in-flight builds before returning any failure to the cutover controller.
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker))
  if (errors.size) throw errors.get(Math.min(...errors.keys()))
  if (isCancelled()) throw new Error('Frontend build cancelled')
}

export function commandRunner(cwd) {
  const children = new Set()
  let cancelled = false
  let signalExitCode = 0
  let termination
  const signalCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }
  const signalGroup = (child, signal) => {
    if (!child.pid) return
    try { process.kill(-child.pid, signal) }
    catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  const cancel = (signal) => {
    if (cancelled) return
    cancelled = true
    signalExitCode = signalCodes[signal]
    const terminating = [...children]
    for (const child of terminating) signalGroup(child, 'SIGTERM')
    // Retain process-group ownership even if npm exits before a grandchild.
    termination = new Promise((resolve) => setTimeout(() => {
      for (const child of terminating) signalGroup(child, 'SIGKILL')
      resolve()
    }, 5000))
  }
  const handlers = Object.keys(signalCodes).map((signal) => {
    const handler = () => cancel(signal)
    process.on(signal, handler)
    return [signal, handler]
  })
  const outputError = () => cancel('SIGTERM')
  process.stdout.on('error', outputError)
  process.stderr.on('error', outputError)
  return {
    isCancelled: () => cancelled,
    exitCode: () => signalExitCode,
    async run(label, command, args, options = {}) {
      if (cancelled) throw new Error('Frontend build cancelled')
      const started = Date.now()
      console.log(`[frontend-build:${label}] start`)
      await new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: options.env ?? process.env })
        children.add(child)
        // Keep per-App prefixes without buffering complete build output in memory.
        for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
          stream.on('data', (chunk) => { if (!cancelled) output.write(`[frontend-build:${label}] ${chunk}`) })
        }
        child.once('error', (error) => { children.delete(child); reject(error) })
        child.once('close', (code, signal) => {
          children.delete(child)
          if (!cancelled) console.log(`[frontend-build:${label}] ${code === 0 ? 'ok' : 'failed'} ${Date.now() - started}ms`)
          if (code === 0 && !cancelled) resolve()
          else reject(new Error(`${label} failed (${signal ?? code})`))
        })
      })
    },
    async dispose() {
      await termination
      for (const [signal, handler] of handlers) process.off(signal, handler)
      process.stdout.off('error', outputError)
      process.stderr.off('error', outputError)
    },
  }
}

export async function buildFrontends(root, keys, {productionEnvironment=null}={}) {
  const cwd = realpathSync(root)
  const plan = createBuildPlan(JSON.parse(readFileSync(path.join(cwd, 'trada/foundation/shared/src/app-manifest.json'), 'utf8')), keys)
  const runner = commandRunner(cwd)
  const started = Date.now()
  try {
    await runner.run('install', 'npm', plan.installArgs)
    await runner.run('shared', 'npm', ['--workspace', './trada/foundation/shared', 'run', 'build'])
    await runner.run('architecture', process.execPath, ['trada/tooling/scripts/verify-architecture.mjs'])
    if(importRequestedAppBundle(cwd,{mode:'frontend',apps:keys})) {console.log('[frontend-build] imported verified prebuilt frontends');return}
    if (keys.includes('formdesk')) await runner.run('formdesk-domain', 'npm', ['--workspace', './packages/formdesk-domain', 'run', 'build'])
    await runner.run('ui', 'npm', ['--workspace', './trada/design-system', 'run', 'build'])
    const capacity = buildCapacity()
    const concurrency = Math.min(plan.apps.length, buildConcurrency(capacity))
    console.log(`[frontend-build] jobs=${concurrency}, cpu=${capacity.cpuCount}, availableMiB=${Math.floor(capacity.memoryBytes / 1024 ** 2)}`)
    await runBuilds(plan.apps, concurrency, (app) => runner.run(app.key, 'npm', ['--workspace', `./${app.workspace}`, 'run', 'build:workspace', ...(productionEnvironment?['--','--mode','production']:[])], {env:productionEnvironment?.(app.key)}), runner.isCancelled)
  } catch (error) {
    process.exitCode = runner.exitCode() || 1
    throw error
  } finally {
    await runner.dispose()
    if (!runner.isCancelled()) console.log(`[frontend-build] total ${Date.now() - started}ms`)
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const [root, ...keys] = process.argv.slice(2)
  try { await buildFrontends(root, keys) }
  catch (error) { if (!(process.exitCode >= 128)) console.error(error.message); process.exitCode ||= 1 }
}
