#!/usr/bin/env node
/**
 * Slim Trada deployment status & incremental planner.
 * Reads the ~2 KB remote state.json (with legacy fallback) and computes exact
 * frontend/backend/full scope + risky DDL/migration/permission confirmation locally via Git.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  APP_OWNED_PACKAGES,
  FRONTEND_PRODUCT_INTEGRATIONS,
  isSharedMigrationOrSchemaPath,
  matchAppOwnedPackage,
  matchFrontendIntegration,
} from '../path-ownership.mjs'
import { resolveReleaseMetadata } from '../release/resolve-release-metadata.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const SERVER_INFO_DIR = process.env.TRADA_SERVER_INFO_DIR || '/Users/junyu/DevProjects/SC Server Info/tencent cloud 1'
export const DEFAULT_ENV_FILE = join(SERVER_INFO_DIR, 'trada/trada-deploy.env')
const MANIFEST_PATH = 'trada/foundation/shared/src/app-manifest.json'
const NGINX_REPO_PATH = 'docs/ops/nginx-trada-dual-app.conf'

const INERT_PATH = /(?:^|\/)(?:\.github\/|docs\/(?:prototypes|previews)\/|trada\/tooling\/|trada\/design-system\/(?:catalog\.json|llms\.txt)$)|^\.ai-memory\/|(?:\.(?:md|mdx)$)|(?:^|\/)(?:test|tests|__tests__|__mocks__|__snapshots__)(?:\/|$)|(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:^|\/)(?:vitest|playwright|eslint)\.config\./i
const DEPLOY_IGNORED_DIRTY_PREFIX = '.ai-memory/'
const MIGRATION_OR_SEED_PATH = /(?:^|\/)(?:drizzle|migrations?|seeds?)(?:\/|$)|(?:migrat|seed)[^/]*\.[cm]?[jt]s$|\.sql$/i
const PERMISSION_PATH = /(?:^|\/)(?:permissions?|rbac|capabilit(?:y|ies)|auth-?polic(?:y|ies)|grants?)(?:\/|\.|$)/i
const DDL_PATTERN = /\b(?:create\s+(?:table|index|view|trigger)|alter\s+table|drop\s+(?:table|index|view|trigger)|truncate\s+table)\b/i
const DESTRUCTIVE_DDL_PATTERN = /\b(?:drop\s+(?:table|column)|truncate(?:\s+table)?)\b/i

const shellQuote = value => `'${String(value).replaceAll("'", "'\"'\"'")}'`

export function parseEnvFile(contents) {
  const env = {}
  for (const line of String(contents || '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    env[match[1]] = value
  }
  return env
}

export function loadDeployEnv(envFile = process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE) {
  if (!existsSync(envFile)) return null
  return parseEnvFile(readFileSync(envFile, 'utf8'))
}

function git(repoRoot, args, options = {}) {
  return spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  })
}

function gitRawText(repoRoot, args) {
  const result = git(repoRoot, args)
  if (result.error) throw new Error(`git ${args.join(' ')} failed: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr || result.stdout).trim()}`)
  return String(result.stdout || '')
}

function gitText(repoRoot, args) {
  return gitRawText(repoRoot, args).trim()
}

export function isIgnoredDirtyPath(filePath) {
  const normalized = String(filePath || '').replaceAll('\\', '/').replace(/^\.\//, '')
  return normalized === '.ai-memory' || normalized.startsWith(DEPLOY_IGNORED_DIRTY_PREFIX)
}

export function parseBlockingDirtyEntries(porcelainZOutput) {
  const tokens = String(porcelainZOutput || '').split('\0')
  const dirty = []
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (!entry) continue
    const status = entry.slice(0, 2)
    const primaryPath = entry.slice(3)
    const isRenameOrCopy = status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C'
    const secondaryPath = isRenameOrCopy ? (tokens[++i] || '') : null
    const paths = secondaryPath ? [secondaryPath, primaryPath] : [primaryPath]
    if (paths.every(isIgnoredDirtyPath)) continue
    dirty.push(secondaryPath ? `${status} ${secondaryPath} -> ${primaryPath}` : `${status} ${primaryPath}`)
  }
  return dirty
}

export function readRuntimeApps(repoRoot = REPO_ROOT, revision = 'HEAD') {
  const raw = revision === 'WORKTREE'
    ? readFileSync(join(repoRoot, MANIFEST_PATH), 'utf8')
    : gitText(repoRoot, ['show', `${revision}:${MANIFEST_PATH}`])
  const manifest = JSON.parse(raw)
  const apps = (manifest.apps || []).filter(entry => entry.runtimeEnabled === true)
  if (!apps.length) throw new Error('App manifest has no runtime-enabled apps')
  return apps
}

export function remoteStateScript(env) {
  const deployRoot = join(env.TRADA_DEPLOY_REMOTE_ROOT || '/opt/trada', '.trada-deploy')
  return [
    'set -euo pipefail',
    `deploy_root=${shellQuote(deployRoot)}`,
    'maintenance="$(sudo grep -rl TRADA_MAINTENANCE_GATE /etc/nginx/sites-enabled 2>/dev/null | wc -l | tr -d " " || true)"',
    'lock_users="$(sudo fuser "$deploy_root/deploy.lock" 2>/dev/null | wc -w | tr -d " " || true)"',
    'if sudo test -f "$deploy_root/state.json"; then',
    '  state_b64="$(sudo base64 -w0 "$deploy_root/state.json")"',
    '  printf "state_v1\\t%s\\t%s\\t%s\\n" "$maintenance" "$lock_users" "$state_b64"',
    '  exit 0',
    'fi',
    'release_path="$(readlink -f "$deploy_root/current")"',
    'release_commit="$(sudo node -e \'console.log(require(process.argv[1]).source.commit)\' "$release_path/.trada-release.json")"',
    'legacy_apps_b64=""',
    'if sudo test -f "$deploy_root/frontend-source.json"; then',
    '  legacy_apps_b64="$(sudo node -e \'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const out={frontends:{},backends:{}};for(const [k,v] of Object.entries(d.frontends||{}))if(v&&v.commit)out.frontends[k]=v.commit;for(const [k,v] of Object.entries(d.backends||{}))if(v&&v.commit)out.backends[k]=v.commit;process.stdout.write(Buffer.from(JSON.stringify(out)).toString("base64"))\' "$deploy_root/frontend-source.json" 2>/dev/null || true)"',
    'fi',
    'printf "legacy\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$maintenance" "$lock_users" "$release_commit" "$(basename "$release_path")" "$legacy_apps_b64"',
  ].join('\n')
}

export function parseRemoteState(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1)
  if (!line) throw new Error('production state returned no data')
  const parts = line.split('\t')
  const kind = parts[0]
  if (kind === 'state_v1') {
    const [, maintenanceGates, deployLockUsers, stateB64] = parts
    const state = JSON.parse(Buffer.from(stateB64, 'base64').toString('utf8'))
    if (state?.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(state.fullBaselineCommit || '')) {
      throw new Error('production state.json is invalid')
    }
    return {
      stateSource: 'state.json',
      releaseCommit: state.fullBaselineCommit,
      currentRelease: state.currentRelease || null,
      previousRelease: state.previousRelease || null,
      nginxHash: state.nginxHash || null,
      apps: state.apps || {},
      maintenanceGates: Number(maintenanceGates || 0),
      deployLockUsers: Number(deployLockUsers || 0),
    }
  }
  if (kind === 'legacy') {
    const [, maintenanceGates, deployLockUsers, releaseCommit, currentRelease, legacyAppsB64] = parts
    if (!/^[a-f0-9]{40}$/.test(releaseCommit || '')) {
      throw new Error('production legacy state returned an invalid release commit')
    }
    const apps = {}
    if (legacyAppsB64) {
      try {
        const parsed = JSON.parse(Buffer.from(legacyAppsB64, 'base64').toString('utf8'))
        for (const [k, commit] of Object.entries(parsed.frontends || {})) {
          apps[k] = { ...(apps[k] || {}), frontendCommit: commit }
        }
        for (const [k, commit] of Object.entries(parsed.backends || {})) {
          apps[k] = { ...(apps[k] || {}), backendCommit: commit }
        }
      } catch {
        // Ignore unreadable legacy overlay; fullBaselineCommit still governs.
      }
    }
    return {
      stateSource: 'legacy',
      releaseCommit,
      currentRelease: currentRelease || null,
      previousRelease: null,
      nginxHash: null,
      apps,
      maintenanceGates: Number(maintenanceGates || 0),
      deployLockUsers: Number(deployLockUsers || 0),
    }
  }
  throw new Error(`unexpected production state payload: ${kind}`)
}

export function sshRemoteState(env) {
  const key = env.TRADA_DEPLOY_SSH_KEY
  const remote = env.TRADA_DEPLOY_REMOTE
  if (!key || !remote) throw new Error('deploy env file is missing TRADA_DEPLOY_REMOTE or TRADA_DEPLOY_SSH_KEY')
  const result = spawnSync(
    'ssh',
    [
      '-i', key,
      '-p', String(env.TRADA_DEPLOY_SSH_PORT || '22'),
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=10',
      '-o', 'LogLevel=ERROR',
      remote,
      'sudo bash -s',
    ],
    { input: remoteStateScript(env), encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
  )
  if (result.error) throw new Error(`production state failed: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`production state failed (${result.status}): ${String(result.stderr || result.stdout).trim()}`)
  }
  return parseRemoteState(result.stdout)
}

export function readProductionState({ offline = false, envFile = process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE } = {}) {
  if (offline) return { online: false, reason: 'offline' }
  const env = loadDeployEnv(envFile)
  if (!env) return { online: false, reason: 'env-file-missing' }
  try {
    return { online: true, ...sshRemoteState(env) }
  } catch (error) {
    return { online: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

export function isInertPath(filePath) {
  return INERT_PATH.test(filePath)
}

export function isMigrationPath(filePath, diffText = '') {
  if (isInertPath(filePath)) return false
  if (isSharedMigrationOrSchemaPath(filePath)) return true
  if (filePath.startsWith('backend/apps/') || filePath.startsWith('packages/') || filePath.startsWith('trada/foundation/')) {
    if (MIGRATION_OR_SEED_PATH.test(filePath)) return true
    if (diffText && /\.[cm]?[jt]s$/i.test(filePath)) {
      const addedOrChangedLines = diffText
        .split(/\r?\n/)
        .filter(line => line.startsWith('+') && !line.startsWith('+++'))
        .join('\n')
      if (DDL_PATTERN.test(addedOrChangedLines)) return true
    }
  }
  return false
}

export function isDestructiveDdlPath(filePath, diffText = '') {
  if (isInertPath(filePath) || !diffText) return false
  if (!/\.sql$/i.test(filePath) && !/\.[cm]?[jt]s$/i.test(filePath)) return false
  if (!(filePath.startsWith('backend/apps/') || filePath.startsWith('packages/') || filePath.startsWith('trada/foundation/'))) {
    return false
  }
  const addedOrChangedLines = diffText
    .split(/\r?\n/)
    .filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .join('\n')
  return DESTRUCTIVE_DDL_PATTERN.test(addedOrChangedLines)
}

export function isRiskyPath(filePath, diffText = '') {
  if (isInertPath(filePath)) return false
  if (isMigrationPath(filePath, diffText)) return true
  if (isDestructiveDdlPath(filePath, diffText)) return true
  if (filePath.startsWith('backend/apps/') || filePath.startsWith('packages/') || filePath.startsWith('trada/foundation/')) {
    if (PERMISSION_PATH.test(filePath)) return true
  }
  return false
}

/**
 * Pure planner: classifies changed paths against the runtime app manifest.
 * Supports either a single changedPaths array or per-app changed path maps.
 */
export function classifyChanges({
  apps,
  globalChangedPaths = [],
  perAppFrontendPaths = null,
  perAppBackendPaths = null,
  riskyPathDetector = (filePath) => isRiskyPath(filePath),
  migrationPathDetector = (filePath) => isMigrationPath(filePath),
  destructiveDdlDetector = (filePath) => isDestructiveDdlPath(filePath),
  nginxConfigChanged = false,
  needsInitialConvergence = false,
}) {
  const allAppKeys = apps.map(a => a.key)
  const frontendSet = new Set()
  const backendSet = new Set()
  const reasons = new Set()
  const riskyPathsByApp = new Map()
  const migrationPathsByApp = new Map()
  const destructiveDdlPathsByApp = new Map()
  let nginxChanged = Boolean(nginxConfigChanged)
  let lockfileChanged = false

  const recordRiskForApps = (filePath, matchedBackendApps) => {
    if (!matchedBackendApps.length) return
    for (const appKey of matchedBackendApps) {
      if (riskyPathDetector(filePath, appKey)) {
        if (!riskyPathsByApp.has(appKey)) riskyPathsByApp.set(appKey, new Set())
        riskyPathsByApp.get(appKey).add(filePath)
      }
      if (migrationPathDetector(filePath, appKey)) {
        if (!migrationPathsByApp.has(appKey)) migrationPathsByApp.set(appKey, new Set())
        migrationPathsByApp.get(appKey).add(filePath)
      }
      if (destructiveDdlDetector(filePath, appKey)) {
        if (!destructiveDdlPathsByApp.has(appKey)) destructiveDdlPathsByApp.set(appKey, new Set())
        destructiveDdlPathsByApp.get(appKey).add(filePath)
        if (!riskyPathsByApp.has(appKey)) riskyPathsByApp.set(appKey, new Set())
        riskyPathsByApp.get(appKey).add(filePath)
      }
    }
  }

  const classifySinglePath = (filePath, { targetFrontendApp = null, targetBackendApp = null } = {}) => {
    if (!filePath || isInertPath(filePath)) return

    if (filePath === NGINX_REPO_PATH) {
      nginxChanged = true
      reasons.add('nginx-config-changed')
      return
    }
    if (filePath === 'package-lock.json' || filePath === 'package.json') {
      lockfileChanged = true
      reasons.add('root-dependencies-changed')
      return
    }

    // Foundation shared workspaces
    if (filePath.startsWith('trada/design-system/')) {
      for (const k of allAppKeys) if (!targetFrontendApp || targetFrontendApp === k) frontendSet.add(k)
      reasons.add('design-system-changed')
      return
    }
    if (filePath.startsWith('trada/foundation/shared/') || filePath.startsWith('trada/foundation/contracts/')) {
      const matchedBackends = []
      for (const k of allAppKeys) {
        if (!targetFrontendApp || targetFrontendApp === k) frontendSet.add(k)
        if (!targetBackendApp || targetBackendApp === k) {
          backendSet.add(k)
          matchedBackends.push(k)
        }
      }
      recordRiskForApps(filePath, matchedBackends)
      reasons.add('foundation-shared-changed')
      return
    }
    if (filePath.startsWith('trada/foundation/backend-kit/')) {
      const matchedBackends = []
      for (const k of allAppKeys) {
        if (!targetBackendApp || targetBackendApp === k) {
          backendSet.add(k)
          matchedBackends.push(k)
        }
      }
      recordRiskForApps(filePath, matchedBackends)
      reasons.add('backend-kit-changed')
      return
    }

    // App-owned shared packages
    const ownedPkg = matchAppOwnedPackage(filePath)
    if (ownedPkg) {
      const matchedBackends = []
      for (const k of ownedPkg.frontendApps) if (!targetFrontendApp || targetFrontendApp === k) frontendSet.add(k)
      for (const k of ownedPkg.backendApps) {
        if (!targetBackendApp || targetBackendApp === k) {
          backendSet.add(k)
          matchedBackends.push(k)
        }
      }
      recordRiskForApps(filePath, matchedBackends)
      reasons.add(`shared-package:${ownedPkg.packageName}`)
      return
    }

    // Frontend product integrations
    const feIntegration = matchFrontendIntegration(filePath)
    if (feIntegration) {
      const targets = feIntegration.scope === 'all-frontends' ? allAppKeys : feIntegration.frontendApps
      for (const k of targets) if (!targetFrontendApp || targetFrontendApp === k) frontendSet.add(k)
      reasons.add(`frontend-integration:${feIntegration.path}`)
      return
    }

    // Direct app frontend/backend workspaces
    for (const app of apps) {
      if (filePath.startsWith(`${app.frontend.workspace}/`)) {
        if (!targetFrontendApp || targetFrontendApp === app.key) frontendSet.add(app.key)
        return
      }
      if (filePath.startsWith(`${app.backend.workspace}/`)) {
        if (!targetBackendApp || targetBackendApp === app.key) {
          backendSet.add(app.key)
          recordRiskForApps(filePath, [app.key])
        }
        return
      }
    }
  }

  for (const filePath of globalChangedPaths) {
    classifySinglePath(filePath)
  }
  if (perAppFrontendPaths) {
    for (const [appKey, paths] of Object.entries(perAppFrontendPaths)) {
      for (const filePath of paths) classifySinglePath(filePath, { targetFrontendApp: appKey, targetBackendApp: '__none__' })
    }
  }
  if (perAppBackendPaths) {
    for (const [appKey, paths] of Object.entries(perAppBackendPaths)) {
      for (const filePath of paths) classifySinglePath(filePath, { targetFrontendApp: '__none__', targetBackendApp: appKey })
    }
  }

  const frontendApps = allAppKeys.filter(k => frontendSet.has(k))
  const backendApps = allAppKeys.filter(k => backendSet.has(k))
  const affectedApps = allAppKeys.filter(k => frontendSet.has(k) || backendSet.has(k))
  const riskyPaths = new Set()
  const riskyPathsByAppObj = {}
  const migrationPaths = new Set()
  const migrationPathsByAppObj = {}
  const destructiveDdlPaths = new Set()
  for (const appKey of backendApps) {
    const appRisks = riskyPathsByApp.get(appKey)
    if (appRisks && appRisks.size > 0) {
      riskyPathsByAppObj[appKey] = [...appRisks].sort()
      for (const p of appRisks) riskyPaths.add(p)
    }
    const appMigrations = migrationPathsByApp.get(appKey)
    if (appMigrations && appMigrations.size > 0) {
      migrationPathsByAppObj[appKey] = [...appMigrations].sort()
      for (const p of appMigrations) migrationPaths.add(p)
    }
    const appDestructive = destructiveDdlPathsByApp.get(appKey)
    if (appDestructive && appDestructive.size > 0) {
      for (const p of appDestructive) destructiveDdlPaths.add(p)
    }
  }
  const requiresConfirmation = riskyPaths.size > 0
  const requiresMigration = migrationPaths.size > 0
  const destructiveDdlRequiresConfirmation = destructiveDdlPaths.size > 0

  let mode = 'noop'
  if (needsInitialConvergence) {
    mode = 'full'
    reasons.add('initial-state-convergence')
  } else if (nginxChanged || backendApps.length === allAppKeys.length || (lockfileChanged && backendApps.length === 0 && frontendApps.length === 0)) {
    mode = 'full'
  } else if (backendApps.length > 0) {
    mode = 'app'
  } else if (frontendApps.length > 0) {
    mode = 'frontend'
  }

  const requiresMaintenance = mode === 'full' || requiresMigration

  return {
    mode,
    apps: mode === 'full' ? allAppKeys : affectedApps,
    frontendApps: mode === 'full' ? allAppKeys : frontendApps,
    backendApps: mode === 'full' ? allAppKeys : backendApps,
    nginxChanged,
    lockfileChanged,
    requiresConfirmation,
    requiresMigration,
    destructiveDdlRequiresConfirmation,
    requiresMaintenance,
    riskyPaths: [...riskyPaths].sort(),
    riskyPathsByApp: riskyPathsByAppObj,
    migrationPaths: [...migrationPaths].sort(),
    migrationPathsByApp: migrationPathsByAppObj,
    destructiveDdlPaths: [...destructiveDdlPaths].sort(),
    reasons: [...reasons].sort(),
  }
}

export function suggestDeployCommand({ plan, metadataError, dirty }) {
  if (dirty) return { ready: false, blockers: ['工作区不干净：先提交或切换到干净 worktree'], maintenance: false }
  if (metadataError) return { ready: false, blockers: [metadataError], hint: '核对构建版本身份与目标提交', maintenance: false }
  if (!plan) return { ready: false, blockers: ['无法计算发布范围（缺少生产基线）'], maintenance: false }

  const confirmFlag = plan.requiresConfirmation ? '--confirm-risky-change' : ''

  if (plan.mode === 'noop') {
    return { ready: true, command: null, message: '无运行代码变化，无需生产发布。', maintenance: false }
  }
  if (plan.mode === 'frontend') {
    return {
      ready: true,
      command: 'npm run deploy:production',
      message: `纯前端增量热更新（${plan.frontendApps.length} 个应用），零停机、不碰 Nginx 与数据库。`,
      maintenance: false,
    }
  }
  if (plan.mode === 'app') {
    const scopeArg = plan.apps.length === 1 ? `--app ${plan.apps[0]}` : ''
    const extraArgs = [scopeArg, confirmFlag].filter(Boolean).join(' ')
    const command = extraArgs ? `npm run deploy:production -- ${extraArgs}` : 'npm run deploy:production'
    let message = `无迁移后端增量更新（${plan.backendApps.join(', ')}）：直接秒级重启服务，不挂 503 维护页。`
    if (plan.destructiveDdlRequiresConfirmation) {
      message = `[高危破坏性 DDL] 检测到 DROP TABLE / DROP COLUMN / TRUNCATE（${(plan.destructiveDdlPaths || []).join(', ')}）：必须先获主理人一次确认并带 --confirm-risky-change 执行，期间开启 503 维护门。`
    } else if (plan.requiresMigration) {
      message = `检测到数据库迁移/Schema/Seed变更（${plan.migrationPaths.join(', ')}）：需确认后带 --confirm-risky-change 执行，将短暂开启 503 维护门。`
    } else if (plan.requiresConfirmation) {
      message = `检测到权限相关变更（${plan.riskyPaths.join(', ')}）：需确认后带 --confirm-risky-change 执行，直接秒级重启服务，不挂 503 维护页。`
    }
    return {
      ready: true,
      command,
      message,
      maintenance: plan.requiresMaintenance,
    }
  }
  if (plan.mode === 'full') {
    const extraArgs = ['--full', confirmFlag].filter(Boolean).join(' ')
    let message = '全量协调发布（本机并行预构建 + 缓存复用 + 单次快照备份），期间短暂开启 503 维护门。'
    if (plan.destructiveDdlRequiresConfirmation) {
      message = `[高危破坏性 DDL] 检测到 DROP TABLE / DROP COLUMN / TRUNCATE（${(plan.destructiveDdlPaths || []).join(', ')}）：必须先获主理人一次确认并带 --confirm-risky-change 执行，期间开启 503 维护门。`
    } else if (plan.requiresMigration) {
      message = `全量发布且含数据库迁移/Schema/Seed变更（${plan.migrationPaths.join(', ')}）：确认后执行，期间开启 503 维护门。`
    } else if (plan.requiresConfirmation) {
      message = `全量发布且含权限相关变更（${plan.riskyPaths.join(', ')}）：确认后执行，期间开启 503 维护门。`
    }
    return {
      ready: true,
      command: `npm run deploy:production -- ${extraArgs}`,
      message,
      maintenance: true,
    }
  }
  return { ready: false, blockers: plan.reasons, maintenance: false }
}

export function buildReport({
  repoRoot = REPO_ROOT,
  offline = false,
  envFile = process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE,
  baseline = null,
  command = 'plan',
} = {}) {
  const head = gitText(repoRoot, ['rev-parse', 'HEAD'])
  const branch = gitText(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const dirty = parseBlockingDirtyEntries(gitRawText(repoRoot, ['status', '--porcelain=v1', '-z']))
  const production = readProductionState({ offline, envFile })
  const baselineCommit = baseline || (production.online ? production.releaseCommit : null)

  let plan = null
  let metadataError = null
  let changed = []

  if (baselineCommit && command === 'plan') {
    if (!/^[a-f0-9]{40}$/.test(baselineCommit)) throw new Error('baseline must be a full 40-character SHA')
    gitText(repoRoot, ['cat-file', '-e', `${baselineCommit}^{commit}`])
    const apps = readRuntimeApps(repoRoot, head)

    const diffCache = new Map()
    const changedSince = (commit) => {
      if (diffCache.has(commit)) return diffCache.get(commit)
      const list = gitText(repoRoot, ['diff', '--name-only', commit, head]).split(/\r?\n/).filter(Boolean)
      diffCache.set(commit, list)
      return list
    }

    const perAppBackendCommit = {}
    const perAppFrontendPaths = {}
    const perAppBackendPaths = {}
    if (!baseline && production.online && production.apps) {
      for (const app of apps) {
        const stateApp = production.apps[app.key] || {}
        const feCommit = stateApp.frontendCommit && /^[a-f0-9]{40}$/.test(stateApp.frontendCommit)
          ? stateApp.frontendCommit
          : baselineCommit
        const beCommit = stateApp.backendCommit && /^[a-f0-9]{40}$/.test(stateApp.backendCommit)
          ? stateApp.backendCommit
          : baselineCommit
        perAppBackendCommit[app.key] = beCommit
        perAppFrontendPaths[app.key] = changedSince(feCommit)
        perAppBackendPaths[app.key] = changedSince(beCommit)
      }
    }

    const fileDiffCache = new Map()
    const readFileDiff = (filePath, appKey = null) => {
      if (!((filePath.startsWith('backend/apps/') || filePath.startsWith('packages/')) && /(?:\.[cm]?[jt]s|\.sql)$/i.test(filePath))) {
        return ''
      }
      const compareCommit = (appKey && perAppBackendCommit[appKey]) || baselineCommit
      const key = `${compareCommit}:${filePath}`
      if (!fileDiffCache.has(key)) {
        fileDiffCache.set(key, gitText(repoRoot, ['diff', '-U0', compareCommit, head, '--', filePath]))
      }
      return fileDiffCache.get(key)
    }
    const riskyPathDetector = (filePath, appKey = null) => (
      isRiskyPath(filePath) || isRiskyPath(filePath, readFileDiff(filePath, appKey))
    )
    const migrationPathDetector = (filePath, appKey = null) => (
      isMigrationPath(filePath) || isMigrationPath(filePath, readFileDiff(filePath, appKey))
    )
    const destructiveDdlDetector = (filePath, appKey = null) => (
      isDestructiveDdlPath(filePath, readFileDiff(filePath, appKey))
    )

    const globalChangedPaths = changedSince(baselineCommit)
    changed = globalChangedPaths

    let nginxConfigChanged = false
    const deployEnv = !offline ? loadDeployEnv(envFile) : null
    const nginxPath = deployEnv?.TRADA_DEPLOY_NGINX_CONFIG || join(repoRoot, NGINX_REPO_PATH)
    if (production.online && production.nginxHash && existsSync(nginxPath)) {
      const candidateHash = `sha256:${createHash('sha256').update(readFileSync(nginxPath)).digest('hex')}`
      if (candidateHash !== production.nginxHash) nginxConfigChanged = true
    }

    const hasPerAppState = Object.keys(perAppFrontendPaths).length > 0
    plan = classifyChanges({
      apps,
      globalChangedPaths: hasPerAppState
        ? globalChangedPaths.filter(p => p === NGINX_REPO_PATH || p === 'package-lock.json' || p === 'package.json')
        : globalChangedPaths,
      perAppFrontendPaths: hasPerAppState ? perAppFrontendPaths : null,
      perAppBackendPaths: hasPerAppState ? perAppBackendPaths : null,
      riskyPathDetector,
      migrationPathDetector,
      destructiveDdlDetector,
      nginxConfigChanged,
      needsInitialConvergence: !baseline && production.online && production.stateSource === 'legacy',
    })
  }

  try {
    resolveReleaseMetadata({ repoRoot, revision: 'HEAD', includeWorkingTree: false })
  } catch (error) {
    metadataError = error instanceof Error ? error.message : String(error)
  }

  const suggestion = suggestDeployCommand({ plan, metadataError, dirty: dirty.length > 0, head })
  return { head, branch, dirty, production, baseline: baselineCommit, plan, changed, metadataError, suggestion }
}

export function formatStatus(report) {
  const lines = [
    'Trada deploy status',
    `repository: ${report.branch} @ ${report.head.slice(0, 8)} (${report.dirty.length ? `${report.dirty.length} dirty paths` : 'clean'})`,
    `production: ${report.production.online
      ? `${report.production.releaseCommit.slice(0, 8)} (${report.production.stateSource})  maintenanceGates=${report.production.maintenanceGates}  deployLockUsers=${report.production.deployLockUsers}`
      : `unavailable (${report.production.reason})`}`,
    'next: npm run deploy:plan',
  ]
  return lines.join('\n')
}

export function formatReport(report) {
  const lines = [
    'Trada deploy plan',
    `repository: ${report.branch} @ ${report.head.slice(0, 8)} (${report.dirty.length ? `${report.dirty.length} dirty paths` : 'clean'})`,
    `production: ${report.production.online
      ? `${report.production.releaseCommit.slice(0, 8)} (${report.production.stateSource})  maintenanceGates=${report.production.maintenanceGates}  deployLockUsers=${report.production.deployLockUsers}`
      : `unavailable (${report.production.reason})`}`,
    `baseline: ${report.baseline ? report.baseline.slice(0, 8) : 'unknown'}`,
  ]
  if (report.plan) {
    lines.push(`scope: ${report.plan.mode}${report.plan.apps.length ? ` [${report.plan.apps.join(', ')}]` : ''}`)
    if (report.plan.frontendApps.length) lines.push(`frontend: ${report.plan.frontendApps.join(', ')}`)
    if (report.plan.backendApps.length) lines.push(`backend: ${report.plan.backendApps.join(', ')}`)
    if (report.plan.riskyPaths.length) lines.push(`risky changes: ${report.plan.riskyPaths.join(', ')}`)
    if (report.plan.reasons.length) lines.push(`reasons: ${report.plan.reasons.join(', ')}`)
  }
  lines.push(`release identity: ${report.metadataError ? `blocked - ${report.metadataError}` : 'ok'}`)
  const s = report.suggestion
  if (s.command) lines.push(`next: ${s.command}`)
  if (s.message) lines.push(`note: ${s.message}`)
  if (s.maintenance) lines.push('maintenance: required (all Trada apps briefly return 503)')
  if (s.blockers?.length) lines.push(`blockers: ${s.blockers.join('; ')}`)
  if (s.hint) lines.push(`hint: ${s.hint}`)
  return lines.join('\n')
}

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = { command, offline: false, json: false, baseline: null, envFile: process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE }
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === '--offline') options.offline = true
    else if (arg === '--json') options.json = true
    else if (arg === '--baseline' && rest[i + 1]) options.baseline = rest[++i]
    else if (arg === '--env-file' && rest[i + 1]) options.envFile = rest[++i]
    else throw new Error(`unknown argument ${arg}`)
  }
  return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.command !== 'status' && options.command !== 'plan') {
      process.stderr.write('usage: deploy-plan.mjs <status|plan> [--baseline <sha>] [--offline] [--json] [--env-file <path>]\n')
      process.exitCode = 2
    } else {
      const report = buildReport(options)
      process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : `${options.command === 'status' ? formatStatus(report) : formatReport(report)}\n`)
      if (options.command === 'plan' && !report.suggestion.ready) process.exitCode = 1
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
