#!/usr/bin/env node
/**
 * Slim Trada production deployer (replaces deploy-production.sh).
 * Flow:
 *  1. Verify clean Git HEAD + compute incremental plan + enforce --confirm-risky-change
 *  2. Local multi-core parallel prebuild (shared packages + target frontends/backends)
 *  3. Minimal runtime artifact staging + single rsync (--link-dest for backend/full)
 *  4. Single SSH call under kernel flock(deploy.lock) running deploy-remote-apply.mjs
 */
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  buildReport,
  DEFAULT_ENV_FILE,
  loadDeployEnv,
  readRuntimeApps,
  REPO_ROOT,
} from './deploy-plan.mjs'
import { defaultWebRoots } from './deploy-remote-apply.mjs'
import { resolveReleaseMetadata, serializeReleaseMetadata } from '../release/resolve-release-metadata.mjs'

const OPS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REMOTE_OPS_FILES = [
  'deploy-remote-apply.mjs',
  'deploy-backup.mjs',
  'public-static-files.mjs',
  'install-nginx-config.sh',
  'verify-preserved-nginx-locations.mjs',
  'create-trada-maintenance-nginx.mjs',
  'trada-maintenance-page.mjs',
]

const SHARED_RUNTIME_WORKSPACES = [
  'trada/foundation/shared',
  'trada/foundation/contracts',
  'trada/foundation/backend-kit',
  'packages/formdesk-domain',
  'packages/logistics-pdf-renderer',
  'packages/document-text',
  'packages/feishu-identity',
  'packages/trada-core-db',
  'backend/integrations/feishu-ingress',
]

const shellQuote = value => `'${String(value).replaceAll("'", "'\"'\"'")}'`

export function listWorkspaceRelPaths(repoRoot = REPO_ROOT) {
  const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const workspaces = rootPkg.workspaces || []
  const result = []
  for (const pattern of workspaces) {
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2)
      const absParent = path.join(repoRoot, parent)
      if (!existsSync(absParent)) continue
      for (const entry of readdirSync(absParent, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) continue
        const rel = `${parent}/${entry.name}`
        if (existsSync(path.join(repoRoot, rel, 'package.json'))) result.push(rel)
      }
    } else if (existsSync(path.join(repoRoot, pattern, 'package.json'))) {
      result.push(pattern)
    }
  }
  return result.sort()
}

export function computeLockHash(repoRoot = REPO_ROOT, workspaceRelPaths = listWorkspaceRelPaths(repoRoot)) {
  const hash = createHash('sha256')
  for (const rel of ['package.json', 'package-lock.json', ...workspaceRelPaths.map(w => `${w}/package.json`)]) {
    const abs = path.join(repoRoot, rel)
    if (!existsSync(abs)) continue
    hash.update(`\0${rel}\0`)
    hash.update(readFileSync(abs))
  }
  return hash.digest('hex').slice(0, 16)
}

function makeReleaseId(commit) {
  const now = new Date()
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return `${commit.slice(0, 12)}-${stamp}-${process.pid}`
}

function runCommandAsync(cmd, args, { cwd = REPO_ROOT, env = process.env, label = '' } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', chunk => { out += chunk.toString() })
    child.stderr.on('data', chunk => { err += chunk.toString() })
    child.on('error', rejectPromise)
    child.on('close', code => {
      if (code === 0) resolvePromise({ out, err })
      else rejectPromise(new Error(`${label || cmd} failed (${code}):\n${(err || out).trim()}`))
    })
  })
}

async function runParallelPool(tasks, concurrency) {
  const queue = [...tasks]
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const task = queue.shift()
      await task()
    }
  })
  await Promise.all(workers)
}

async function prebuildLocal({ repoRoot, appsByKey, mode, frontendApps, backendApps, planReasons, releaseCommit }) {
  const concurrency = Math.max(2, Math.min(8, os.cpus().length))
  const needsSharedPackages = mode !== 'frontend'
    || backendApps.length > 0
    || planReasons.some(r => r.startsWith('shared-package:') || r === 'foundation-shared-changed')
    || !existsSync(path.join(repoRoot, 'trada/foundation/shared/dist'))

  if (needsSharedPackages) {
    await runCommandAsync('npm', ['run', 'build:packages'], { cwd: repoRoot, label: 'build:packages' })
  }

  const needsDesignSystem = frontendApps.length > 0 && (
    mode === 'full'
    || planReasons.includes('design-system-changed')
    || !existsSync(path.join(repoRoot, 'trada/design-system/dist'))
  )
  if (needsDesignSystem) {
    await runCommandAsync('npm', ['--workspace', './trada/design-system', 'run', 'build'], {
      cwd: repoRoot,
      label: 'build:design-system',
    })
  }

  const frontendBuildEnv = releaseCommit
    ? { ...process.env, TRADA_RELEASE_COMMIT: releaseCommit }
    : process.env
  const buildTasks = []
  for (const appKey of frontendApps) {
    const ws = appsByKey[appKey].frontend.workspace
    buildTasks.push(() => runCommandAsync('npm', ['--workspace', `./${ws}`, 'run', 'build:workspace'], {
      cwd: repoRoot,
      env: frontendBuildEnv,
      label: `build:web:${appKey}`,
    }))
  }
  for (const appKey of backendApps) {
    const ws = appsByKey[appKey].backend.workspace
    buildTasks.push(() => runCommandAsync('npm', ['--workspace', `./${ws}`, 'run', 'build:workspace'], {
      cwd: repoRoot,
      label: `build:api:${appKey}`,
    }))
  }

  if (buildTasks.length > 0) {
    await runParallelPool(buildTasks, concurrency)
  }
}

function copyOpsFiles(destDir) {
  mkdirSync(destDir, { recursive: true })
  for (const file of REMOTE_OPS_FILES) {
    cpSync(path.join(OPS_DIR, file), path.join(destDir, file))
  }
}

function stageFrontendArtifacts({ repoRoot, appsByKey, frontendApps, destDir }) {
  mkdirSync(destDir, { recursive: true })
  for (const appKey of frontendApps) {
    const distDir = path.join(repoRoot, appsByKey[appKey].frontend.workspace, 'dist')
    if (!existsSync(distDir)) throw new Error(`Missing built frontend dist for ${appKey}: ${distDir}`)
    cpSync(distDir, path.join(destDir, appKey), { recursive: true })
    if (appKey === 'passauth') {
      const selectorDist = path.join(repoRoot, 'frontend/apps/platform/dist-selector')
      if (existsSync(selectorDist)) {
        cpSync(selectorDist, path.join(destDir, 'selector'), { recursive: true })
      }
    }
  }
}

export function stageRuntimeRelease({
  repoRoot,
  appsByKey,
  workspaceRelPaths,
  releaseMetadata,
  frontendApps,
  backendApps,
  destDir,
}) {
  mkdirSync(destDir, { recursive: true })
  cpSync(path.join(repoRoot, 'package.json'), path.join(destDir, 'package.json'))
  cpSync(path.join(repoRoot, 'package-lock.json'), path.join(destDir, 'package-lock.json'))
  writeFileSync(path.join(destDir, '.trada-release.json'), serializeReleaseMetadata(releaseMetadata))

  // Copy all workspace package.json files (needed for npm ci --omit=dev cache)
  for (const rel of workspaceRelPaths) {
    const srcPkg = path.join(repoRoot, rel, 'package.json')
    if (!existsSync(srcPkg)) continue
    mkdirSync(path.join(destDir, rel), { recursive: true })
    cpSync(srcPkg, path.join(destDir, rel, 'package.json'))
  }

  // Copy compiled shared packages (dist + app-manifest.json + core-db scripts)
  for (const rel of SHARED_RUNTIME_WORKSPACES) {
    const distDir = path.join(repoRoot, rel, 'dist')
    if (existsSync(distDir)) {
      cpSync(distDir, path.join(destDir, rel, 'dist'), { recursive: true })
    }
    const scriptsDir = path.join(repoRoot, rel, 'scripts')
    if (existsSync(scriptsDir)) {
      cpSync(scriptsDir, path.join(destDir, rel, 'scripts'), { recursive: true })
    }
  }
  const appManifestSrc = path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json')
  if (existsSync(appManifestSrc)) {
    mkdirSync(path.join(destDir, 'trada/foundation/shared/src'), { recursive: true })
    cpSync(appManifestSrc, path.join(destDir, 'trada/foundation/shared/src/app-manifest.json'))
  }

  // Copy compiled backend dist-server + drizzle + scripts for runtime apps
  for (const app of Object.values(appsByKey)) {
    const ws = app.backend.workspace
    const distServer = path.join(repoRoot, ws, 'dist-server')
    if (backendApps.includes(app.key) && !existsSync(distServer)) {
      throw new Error(`Missing built backend dist-server for ${app.key}: ${distServer}`)
    }
    if (existsSync(distServer)) {
      cpSync(distServer, path.join(destDir, ws, 'dist-server'), { recursive: true })
    }
    const srcAssetsDir = path.join(repoRoot, ws, 'server/assets')
    if (backendApps.includes(app.key) && existsSync(srcAssetsDir)) {
      const destAssetsDir = path.join(destDir, ws, 'dist-server/server/assets')
      for (const entry of readdirSync(srcAssetsDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue
        const relPath = path.relative(srcAssetsDir, path.join(entry.parentPath, entry.name))
        const stagedAsset = path.join(destAssetsDir, relPath)
        if (!existsSync(stagedAsset)) {
          throw new Error(`Missing built backend server/assets for ${app.key}: ${stagedAsset}`)
        }
      }
    }
    for (const extra of ['drizzle', 'scripts']) {
      const extraSrc = path.join(repoRoot, ws, extra)
      if (existsSync(extraSrc)) {
        cpSync(extraSrc, path.join(destDir, ws, extra), { recursive: true })
      }
    }
  }

  if (frontendApps.length > 0) {
    stageFrontendArtifacts({
      repoRoot,
      appsByKey,
      frontendApps,
      destDir: path.join(destDir, '.frontend-stage'),
    })
  }
}

function sshArgs(env) {
  return [
    '-i', env.TRADA_DEPLOY_SSH_KEY,
    '-p', String(env.TRADA_DEPLOY_SSH_PORT || '22'),
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=15',
    '-o', 'LogLevel=ERROR',
  ]
}

function runRsync(env, localDir, remoteDir, { linkDest = null } = {}) {
  const sshCmd = `ssh ${sshArgs(env).map(shellQuote).join(' ')}`
  const args = ['-az', '--delete', '-e', sshCmd]
  if (linkDest) args.push(`--link-dest=${linkDest}`)
  args.push(`${localDir}/`, `${env.TRADA_DEPLOY_REMOTE}:${remoteDir}/`)
  const result = spawnSync('rsync', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.error) throw new Error(`rsync failed: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`rsync failed (${result.status}): ${String(result.stderr || result.stdout).trim()}`)
}

function runSsh(env, command, { timeout = 300000 } = {}) {
  const result = spawnSync('ssh', [...sshArgs(env), env.TRADA_DEPLOY_REMOTE, command], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw new Error(`ssh failed: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`ssh failed (${result.status}):\n${String(result.stderr || result.stdout).trim()}`)
  }
  return result.stdout
}

export function parseCliArgs(argv) {
  const opts = {
    confirmHead: null,
    full: false,
    frontendOnly: false,
    apps: [],
    confirmRiskyChange: false,
    dryRun: false,
    envFile: process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--confirm-production-head' && argv[i + 1]) opts.confirmHead = argv[++i]
    else if (arg === '--full') opts.full = true
    else if (arg === '--frontend-only') opts.frontendOnly = true
    else if (arg === '--app' && argv[i + 1]) {
      opts.apps.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    } else if (arg === '--confirm-risky-change') opts.confirmRiskyChange = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--env-file' && argv[i + 1]) opts.envFile = argv[++i]
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (opts.frontendOnly && opts.full) {
    throw new Error('--frontend-only cannot be combined with --full')
  }
  if (opts.frontendOnly && opts.apps.length === 0) {
    throw new Error('--frontend-only requires at least one --app <key>')
  }
  return opts
}

export async function runDeploy(opts) {
  const tTotal = Date.now()
  const timings = {}

  const tPlan = Date.now()
  const report = buildReport({ repoRoot: REPO_ROOT, envFile: opts.envFile, command: 'plan' })
  timings.planMs = Date.now() - tPlan

  if (report.dirty.length > 0) {
    throw new Error(`Refusing to deploy dirty working tree (${report.dirty.length} modified/untracked paths). Commit cleanly first.`)
  }
  if (opts.confirmHead && opts.confirmHead !== report.head) {
    throw new Error(`--confirm-production-head mismatch: expected ${report.head}, got ${opts.confirmHead}`)
  }
  if (report.metadataError) {
    throw new Error(`Release metadata error: ${report.metadataError}`)
  }
  if (!report.production.online) {
    throw new Error(`Cannot reach production server: ${report.production.reason}`)
  }

  const env = loadDeployEnv(opts.envFile)
  if (!env?.TRADA_DEPLOY_REMOTE || !env?.TRADA_DEPLOY_SSH_KEY) {
    throw new Error(`Deploy env file missing TRADA_DEPLOY_REMOTE or TRADA_DEPLOY_SSH_KEY: ${opts.envFile}`)
  }

  const runtimeApps = readRuntimeApps(REPO_ROOT, report.head)
  const appsByKey = Object.fromEntries(runtimeApps.map(a => [a.key, a]))
  const allAppKeys = runtimeApps.map(a => a.key)

  const plan = report.plan
  let mode = opts.full ? 'full' : plan.mode
  let frontendApps = mode === 'full' ? allAppKeys : [...plan.frontendApps]
  let backendApps = mode === 'full' ? allAppKeys : [...plan.backendApps]

  if (opts.frontendOnly) {
    for (const k of opts.apps) {
      if (!appsByKey[k]) throw new Error(`Unknown app key: ${k}`)
    }
    mode = 'frontend'
    frontendApps = [...new Set(opts.apps)]
    backendApps = []
  } else if (opts.apps.length > 0 && mode !== 'full') {
    for (const k of opts.apps) {
      if (!appsByKey[k]) throw new Error(`Unknown app key: ${k}`)
    }
    frontendApps = frontendApps.filter(k => opts.apps.includes(k))
    backendApps = backendApps.filter(k => opts.apps.includes(k))
    if (backendApps.length === 0 && frontendApps.length > 0) mode = 'frontend'
    else if (backendApps.length > 0) mode = 'app'
    else mode = 'noop'
  }

  if (mode === 'noop') {
    process.stdout.write('No application runtime changes to publish.\n')
    return { ok: true, mode: 'noop', timings }
  }

  // Evaluate risky paths and real DB migrations strictly for the actual target backendApps being deployed
  const scopedRiskySet = new Set()
  const byApp = plan.riskyPathsByApp || {}
  for (const appKey of backendApps) {
    for (const p of byApp[appKey] || []) scopedRiskySet.add(p)
  }
  const scopedRiskyPaths = [...scopedRiskySet].sort()
  if (scopedRiskyPaths.length > 0 && !opts.confirmRiskyChange) {
    throw new Error(
      `Blocked: risky schema/migration/seed/permission changes detected for target scope (${scopedRiskyPaths.join(', ')}). ` +
      'Verify impact and re-run with --confirm-risky-change.',
    )
  }

  const scopedMigrationSet = new Set()
  const migrationsByApp = plan.migrationPathsByApp || {}
  for (const appKey of backendApps) {
    for (const p of migrationsByApp[appKey] || []) scopedMigrationSet.add(p)
  }
  const requiresMigration = scopedMigrationSet.size > 0

  const workspaceRelPaths = listWorkspaceRelPaths(REPO_ROOT)
  const lockHash = computeLockHash(REPO_ROOT, workspaceRelPaths)
  const releaseId = makeReleaseId(report.head)
  const remoteRoot = env.TRADA_DEPLOY_REMOTE_ROOT || '/opt/trada'
  const deployRoot = path.join(remoteRoot, '.trada-deploy')
  const requiresMaintenance = mode === 'full' || requiresMigration

  process.stdout.write(
    `Trada deploy: mode=${mode} release=${releaseId} commit=${report.head.slice(0, 8)} ` +
    `frontend=[${frontendApps.join(',')}] backend=[${backendApps.join(',')}] ` +
    `maintenance=${requiresMaintenance} lockHash=${lockHash}\n`,
  )

  if (opts.dryRun) {
    return { ok: true, dryRun: true, mode, releaseId, frontendApps, backendApps, lockHash, requiresMaintenance, timings }
  }

  // 2. Local M3 Max parallel prebuild
  const tBuild = Date.now()
  const releaseMetadata = resolveReleaseMetadata({ repoRoot: REPO_ROOT, revision: 'HEAD', includeWorkingTree: false })
  await prebuildLocal({
    repoRoot: REPO_ROOT,
    appsByKey,
    mode,
    frontendApps,
    backendApps,
    planReasons: plan.reasons || [],
    releaseCommit: report.head,
  })
  timings.buildMs = Date.now() - tBuild

  // 3. Stage minimal runtime artifacts & upload via single rsync
  const tUpload = Date.now()
  const localStage = mkdtempSync(path.join(os.tmpdir(), `trada-deploy-${releaseId}-`))
  const remoteStageDir = mode === 'frontend'
    ? path.join(deployRoot, `.frontend-stage-${releaseId}`)
    : path.join(deployRoot, 'releases', releaseId)

  try {
    const opsStage = path.join(localStage, '_ops')
    copyOpsFiles(opsStage)

    let nginxCandidateRemote = null
    let nginxHash = null
    const nginxLocalPath = env.TRADA_DEPLOY_NGINX_CONFIG || path.join(REPO_ROOT, 'docs/ops/nginx-trada-dual-app.conf')
    if ((mode === 'full' || plan.nginxChanged) && existsSync(nginxLocalPath)) {
      const nginxBytes = readFileSync(nginxLocalPath)
      nginxHash = `sha256:${createHash('sha256').update(nginxBytes).digest('hex')}`
      if (plan.nginxChanged) {
        cpSync(nginxLocalPath, path.join(opsStage, 'nginx-candidate.conf'))
        nginxCandidateRemote = path.join(remoteStageDir, '_ops', 'nginx-candidate.conf')
      }
    }

    if (mode === 'frontend') {
      stageFrontendArtifacts({ repoRoot: REPO_ROOT, appsByKey, frontendApps, destDir: localStage })
    } else {
      stageRuntimeRelease({
        repoRoot: REPO_ROOT,
        appsByKey,
        workspaceRelPaths,
        releaseMetadata,
        frontendApps,
        backendApps,
        destDir: localStage,
      })
    }

    const remoteConfig = {
      mode,
      releaseId,
      commit: report.head,
      deployRoot,
      releaseDir: mode === 'frontend' ? null : remoteStageDir,
      frontendStageRoot: mode === 'frontend' ? remoteStageDir : path.join(remoteStageDir, '.frontend-stage'),
      frontendApps,
      backendApps,
      lockHash,
      workspaceRelPaths,
      requiresMaintenance,
      requiresMigration,
      expectedState: {
        stateSource: report.production.stateSource,
        currentRelease: report.production.currentRelease,
        fullBaselineCommit: report.production.releaseCommit,
        apps: report.production.apps || {},
      },
      nginxCandidatePath: nginxCandidateRemote,
      nginxLiveSite: env.TRADA_NGINX_SITE || '/etc/nginx/sites-available/formdesk',
      nginxHash,
      publicOrigin:
        env.TRADA_PUBLIC_ORIGIN ||
        (env.TRADA_DEPLOY_REMOTE && env.TRADA_DEPLOY_REMOTE.includes('@')
          ? `https://${env.TRADA_DEPLOY_REMOTE.split('@').at(-1)}`
          : 'https://127.0.0.1'),
      webRoots: defaultWebRoots(env),
      opsDir: path.join(remoteStageDir, '_ops'),
    }
    writeFileSync(path.join(opsStage, 'config.json'), `${JSON.stringify(remoteConfig, null, 2)}\n`)

    // Ensure remote target parent directory exists
    runSsh(env, `mkdir -p ${shellQuote(remoteStageDir)}`)
    runRsync(env, localStage, remoteStageDir, {
      linkDest: mode === 'frontend' ? null : path.join(deployRoot, 'current'),
    })
    timings.uploadMs = Date.now() - tUpload

    // 4. Remote apply under kernel flock(deploy.lock)
    const tRemote = Date.now()
    const lockFile = path.join(deployRoot, 'deploy.lock')
    const remoteScript = path.join(remoteStageDir, '_ops', 'deploy-remote-apply.mjs')
    const remoteConfigPath = path.join(remoteStageDir, '_ops', 'config.json')
    const rawResult = runSsh(
      env,
      `sudo flock -n ${shellQuote(lockFile)} node ${shellQuote(remoteScript)} --config ${shellQuote(remoteConfigPath)}`,
    )
    timings.remoteMs = Date.now() - tRemote

    if (mode === 'frontend') {
      try { runSsh(env, `sudo rm -rf ${shellQuote(remoteStageDir)}`) } catch { /* best-effort */ }
    }

    timings.totalMs = Date.now() - tTotal
    const remoteResult = JSON.parse(String(rawResult).trim().split(/\r?\n/).at(-1))
    const fmt = ms => `${(ms / 1000).toFixed(1)}s`
    process.stdout.write(
      `Deploy succeeded in ${fmt(timings.totalMs)} ` +
      `(plan ${fmt(timings.planMs)}, build ${fmt(timings.buildMs)}, upload ${fmt(timings.uploadMs)}, remote ${fmt(timings.remoteMs)})\n`,
    )
    return { ...remoteResult, timings }
  } finally {
    rmSync(localStage, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDeploy(parseCliArgs(process.argv.slice(2)))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
